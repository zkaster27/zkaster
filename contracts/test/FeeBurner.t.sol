// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {FeeBurner, ILaunchRouter, ILaunchToken} from "../src/FeeBurner.sol";

interface Vm {
    function deal(address who, uint256 value) external;
    function prank(address who) external;
    function expectRevert(bytes4 selector) external;
    function warp(uint256 timestamp) external;
}

// Test-only token and exchange. No fork, external addresses or RPC calls.
contract TestLaunchToken is ILaunchToken {
    address public immutable hook;
    bytes32 public poolId;
    uint256 public totalSupply = 1_000_000 ether;
    mapping(address => uint256) public balanceOf;
    bool public fakeBurn;

    constructor(address market) {
        require(market != address(0));
        hook = market;
        balanceOf[market] = totalSupply;
    }

    function configure(bytes32 id) external {
        poolId = id;
    }

    function disableSupplyChange() external {
        fakeBurn = true;
    }

    function transfer(address recipient, uint256 value) external {
        balanceOf[msg.sender] -= value;
        balanceOf[recipient] += value;
    }

    function burn(uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        if (!fakeBurn) totalSupply -= amount;
    }
}

contract TestLaunchRouter is ILaunchRouter {
    bool public misreport;
    bool public nestedPayout;

    function changeBehavior(bool badReport, bool nested) external {
        misreport = badReport;
        nestedPayout = nested;
    }

    function swapExactIn(SwapExactIn calldata s) external payable returns (uint256 amountOut) {
        require(s.key.currency0 == address(0) && s.zeroForOne && s.recipient == msg.sender);
        require(s.deadline >= block.timestamp && s.amountIn == msg.value && s.minAmountOut > 0);
        if (nestedPayout) FeeBurner(msg.sender).payResidual();

        // Fixed test price. Deliberately omit slippage enforcement to test the burner's floor.
        amountOut = msg.value * 5;
        TestLaunchToken(s.key.currency1).transfer(s.recipient, amountOut);
        if (misreport) ++amountOut;
    }
}

contract FeeBurnerTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address internal constant COLLECTOR = address(0x1A);
    address internal constant SETTLER = address(0x2B);
    address internal constant KEEPER = address(0x3C);
    address payable internal constant RECIPIENT = payable(address(0x4D));
    bytes32 internal constant BATCH = keccak256("builder-claim-1");

    FeeBurner internal burner;
    TestLaunchToken internal token;
    TestLaunchRouter internal router;
    ILaunchRouter.PoolKey internal key;

    function setUp() public {
        vm.warp(1_000);
        vm.deal(COLLECTOR, type(uint192).max);
        vm.deal(SETTLER, type(uint192).max);
        router = new TestLaunchRouter();
        token = new TestLaunchToken(address(router));
        key = ILaunchRouter.PoolKey(address(0), address(token), 0x800000, 60, address(router));
        token.configure(keccak256(abi.encode(key)));
        burner = new FeeBurner(COLLECTOR, SETTLER, KEEPER, RECIPIENT, router, key);
    }

    function _exit(uint256 value) private {
        vm.prank(COLLECTOR);
        burner.collectExitFee{value: value}();
    }

    function _builder(uint256 value) private {
        vm.prank(SETTLER);
        burner.settleBuilder{value: value}(BATCH);
    }

    function _buy(uint128 exitWei, uint128 builderWei, uint128 minOut) private {
        vm.prank(KEEPER);
        burner.buyAndBurn(exitWei, builderWei, minOut, block.timestamp + 60);
    }

    function _checkBalance() private view {
        require(address(burner).balance == burner.exitBudget() + burner.builderBudget() + burner.residualDue());
    }

    function testFuzzSplit(uint96 first, uint96 second, uint96 builder) public {
        if (first != 0) _exit(first);
        if (second != 0) _exit(second);
        if (builder != 0) _builder(builder);
        uint256 exits = uint256(first) + second;
        require(burner.exitBudget() == (exits + 1) / 2);
        require(burner.residualDue() == exits / 2);
        require(burner.builderBudget() == builder);
        _checkBalance();
    }

    function testMixedRevenuePartialBuybackThenPayout() public {
        _exit(10 ether);
        _builder(2 ether);
        vm.prank(address(router));
        token.transfer(address(burner), 17);
        uint256 initialSupply = token.totalSupply();

        _buy(4 ether, 1 ether, 24 ether);
        require(burner.exitBudget() == 1 ether && burner.builderBudget() == 1 ether);
        require(burner.residualDue() == 5 ether);
        require(burner.totalBurned() == 25 ether);
        require(address(router).balance == 5 ether);
        _checkBalance();

        burner.payResidual();
        require(RECIPIENT.balance == 5 ether);
        require(burner.residualDue() == 0);
        _buy(1 ether, 1 ether, 10 ether);
        require(token.totalSupply() == initialSupply - 35 ether);
        require(burner.totalBurned() == 35 ether && address(burner).balance == 0);
        require(token.balanceOf(address(burner)) == 17);
        _checkBalance();
    }

    function testCarrySurvivesPayout() public {
        _exit(3);
        burner.payResidual();
        _buy(2, 0, 10);
        _exit(1);
        require(burner.exitBudget() == 0 && burner.residualDue() == 1);
        _checkBalance();
    }

    function testBuilderRevenueCannotBePaidAsResidual() public {
        _builder(10 ether);
        vm.expectRevert(FeeBurner.InvalidAmount.selector);
        burner.payResidual();
        vm.expectRevert(FeeBurner.InsufficientBudget.selector);
        _buy(1, 0, 1);
        _buy(0, 10 ether, 50 ether);
        require(burner.totalBurned() == 50 ether && RECIPIENT.balance == 0);
        _checkBalance();
    }

    function testRejectsDuplicateAndEmptyBuilderBatches() public {
        vm.expectRevert(FeeBurner.InvalidBatch.selector);
        vm.prank(SETTLER);
        burner.settleBuilder{value: 1}(bytes32(0));
        _builder(3);
        vm.expectRevert(FeeBurner.InvalidBatch.selector);
        _builder(4);
        require(burner.builderBudget() == 3 && burner.settled(BATCH));
        _checkBalance();
    }

    function testOnlyConfiguredRolesCanCreditAndSpend() public {
        vm.expectRevert(FeeBurner.Unauthorized.selector);
        burner.collectExitFee{value: 1}();
        vm.expectRevert(FeeBurner.Unauthorized.selector);
        burner.settleBuilder{value: 1}(BATCH);
        _exit(20);
        vm.expectRevert(FeeBurner.Unauthorized.selector);
        burner.buyAndBurn(1, 0, 1, block.timestamp);
        (bool ok,) = address(burner).call{value: 1}("");
        require(!ok);
        _checkBalance();
    }

    function testNoDrawFromResidualOrUntrackedValue() public {
        _exit(20);
        vm.deal(address(burner), 200);
        vm.expectRevert(FeeBurner.InsufficientBudget.selector);
        _buy(11, 0, 1);
        burner.payResidual();
        _buy(10, 0, 50);
        require(address(burner).balance == 180 && RECIPIENT.balance == 10);
    }

    function testEmptyAmountsAndQuoteLifetime() public {
        vm.expectRevert(FeeBurner.InvalidAmount.selector);
        _exit(0);
        vm.expectRevert(FeeBurner.InvalidAmount.selector);
        _builder(0);
        _exit(10);
        vm.expectRevert(FeeBurner.InvalidAmount.selector);
        _buy(0, 0, 1);
        vm.expectRevert(FeeBurner.InvalidAmount.selector);
        _buy(1, 0, 0);
        vm.expectRevert(FeeBurner.InvalidAmount.selector);
        _buy(type(uint128).max, 1, 1);
        vm.expectRevert(FeeBurner.InvalidDeadline.selector);
        vm.prank(KEEPER);
        burner.buyAndBurn(1, 0, 1, block.timestamp - 1);
        vm.expectRevert(FeeBurner.InvalidDeadline.selector);
        vm.prank(KEEPER);
        burner.buyAndBurn(1, 0, 1, block.timestamp + 301);
        _checkBalance();
    }

    function testSwapAndBurnFailuresRollBackBudgets() public {
        _exit(10);
        _builder(2);
        uint256 supply = token.totalSupply();
        vm.expectRevert(FeeBurner.UnexpectedOutput.selector);
        _buy(5, 2, 36);
        router.changeBehavior(true, false);
        vm.expectRevert(FeeBurner.UnexpectedOutput.selector);
        _buy(5, 2, 35);
        router.changeBehavior(false, true);
        vm.expectRevert(FeeBurner.Reentrancy.selector);
        _buy(5, 2, 35);
        router.changeBehavior(false, false);
        token.disableSupplyChange();
        vm.expectRevert(FeeBurner.InvalidBurn.selector);
        _buy(5, 2, 35);
        require(burner.exitBudget() == 5 && burner.builderBudget() == 2 && burner.residualDue() == 5);
        require(token.totalSupply() == supply && token.balanceOf(address(burner)) == 0);
        require(address(router).balance == 0 && burner.totalBurned() == 0);
        _checkBalance();
    }

    function testRejectedPayoutDoesNotBlockBuyback() public {
        burner = new FeeBurner(COLLECTOR, SETTLER, KEEPER, payable(address(this)), router, key);
        _exit(20);
        vm.expectRevert(FeeBurner.PaymentFailed.selector);
        burner.payResidual();
        _buy(10, 0, 50);
        require(burner.residualDue() == 10);
        _checkBalance();
    }

    function testRejectsUnrelatedOrNonNativePool() public {
        key.tickSpacing++;
        vm.expectRevert(FeeBurner.InvalidConfiguration.selector);
        new FeeBurner(COLLECTOR, SETTLER, KEEPER, RECIPIENT, router, key);
        key.currency0 = COLLECTOR;
        token.configure(keccak256(abi.encode(key)));
        vm.expectRevert(FeeBurner.InvalidConfiguration.selector);
        new FeeBurner(COLLECTOR, SETTLER, KEEPER, RECIPIENT, router, key);
    }

    function testPrelaunchAccountingAndPermanentActivation() public {
        ILaunchRouter.PoolKey memory empty;
        burner = new FeeBurner(COLLECTOR, SETTLER, KEEPER, RECIPIENT, ILaunchRouter(address(0)), empty);
        _exit(100);
        _builder(30);
        require(burner.exitBudget() == 50 && burner.residualDue() == 50 && burner.builderBudget() == 30);
        vm.expectRevert(FeeBurner.InvalidConfiguration.selector);
        _buy(50, 30, 400);
        burner.payResidual();
        require(RECIPIENT.balance == 50 && address(burner).balance == 80);
        vm.prank(RECIPIENT);
        vm.expectRevert(FeeBurner.Unauthorized.selector);
        burner.activateMarket(router, key);
        key.fee++;
        vm.prank(KEEPER);
        vm.expectRevert(FeeBurner.InvalidConfiguration.selector);
        burner.activateMarket(router, key);
        key.fee--;
        vm.prank(KEEPER);
        burner.activateMarket(router, key);
        require(address(burner.token()) == address(token) && address(burner.router()) == address(router));
        vm.prank(KEEPER);
        vm.expectRevert(FeeBurner.InvalidConfiguration.selector);
        burner.activateMarket(router, key);
        _buy(50, 30, 400);
        require(burner.totalBurned() == 400);
        _checkBalance();
    }
}
