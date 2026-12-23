// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {SandboxRevenueMarket} from "../src/SandboxRevenueMarket.sol";
import {SandboxFeeVault} from "../src/SandboxFeeVault.sol";
import {SandboxUSDC} from "../src/SandboxUSDC.sol";
import {FeeBurner} from "../src/FeeBurner.sol";

interface RevenueVm {
    function getCode(string calldata artifactPath) external view returns (bytes memory creationCode);
    function chainId(uint256 id) external;
    function deal(address who, uint256 value) external;
    function expectRevert(bytes4 selector) external;
    function prank(address who) external;
}

contract SandboxRevenueTest {
    RevenueVm private constant vm = RevenueVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    SandboxUSDC private token;
    SandboxFeeVault private vault;
    SandboxRevenueMarket private market;
    FeeBurner private burner;
    bytes32 private constant CLAIM = keccak256("claim");
    bytes32 private constant FILL = keccak256("fill");

    function _deploy(address usdc) private returns (address result) {
        bytes memory code = abi.encodePacked(vm.getCode("SandboxFeeVault.sol:SandboxFeeVault"), abi.encode(usdc));
        assembly ("memory-safe") {
            result := create(1000000000000000000, add(code, 32), mload(code))
        }
    }

    function setUp() public {
        vm.deal(address(this), 5 ether);
        token = new SandboxUSDC();
        vault = SandboxFeeVault(_deploy(address(token)));
        require(address(vault) != address(0));
        market = vault.market();
        burner = vault.burner();
        token.approve(address(market), 1_000_000);
    }

    function _convert(bytes32 claim, bytes32 fill, uint64 fee, uint256 floor, uint256 until) private {
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = fill;
        uint64[] memory amounts = new uint64[](1);
        amounts[0] = fee;
        market.convertBuilder(claim, ids, amounts, floor, until);
    }

    function testOnlyLocalAndExactMock() public {
        require(_deploy(address(this)) == address(0));
        vm.chainId(97);
        require(_deploy(address(token)) == address(0));
        vm.chainId(56);
        require(_deploy(address(token)) == address(0));
    }

    function testFuzzClaimConversionAndFullBurn(uint32 raw) public {
        uint64 amount = raw % 1_000_000 + 1;
        uint128 converted = uint128(amount) * 1e12 / 50;
        _convert(CLAIM, FILL, amount, converted, block.timestamp);
        require(token.balanceOf(address(market)) == amount);
        require(burner.builderBudget() == converted && burner.residualDue() == 0 && burner.exitBudget() == 0);
        require(address(vault).balance == 0 && address(market).balance == 1 ether - converted);
        require(market.credited(FILL) && burner.settled(CLAIM));
        burner.buyAndBurn(0, converted, converted * 5, block.timestamp);
        SandboxFeeVault.Report memory r = vault.report();
        require(r.supply + r.burned == r.initialSupply && r.burned == 5 * converted);
        require(r.builderBudget == 0 && r.converted == converted && r.microUSDC == amount && r.fills == 1);
    }

    function testOnlyOperatorCanConvert() public {
        vm.prank(address(0xCAFE));
        vm.expectRevert(SandboxRevenueMarket.Unauthorized.selector);
        _convert(CLAIM, FILL, 100, 1, block.timestamp);
        vm.expectRevert(SandboxRevenueMarket.InvalidSetup.selector);
        market.bind(burner);
    }

    function testDisallowDuplicateClaimAndDuplicateFillAcrossClaims() public {
        _convert(CLAIM, FILL, 1000, 1, block.timestamp);
        vm.expectRevert(SandboxRevenueMarket.InvalidBatch.selector);
        _convert(CLAIM, keccak256("new fill"), 1000, 1, block.timestamp);
        vm.expectRevert(SandboxRevenueMarket.InvalidBatch.selector);
        _convert(keccak256("new claim"), FILL, 1000, 1, block.timestamp);
        require(market.fillCount() == 1 && token.balanceOf(address(market)) == 1000);
    }

    function testInvalidAndDuplicateManifestRollback() public {
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = FILL;
        ids[1] = FILL;
        uint64[] memory amounts = new uint64[](2);
        amounts[0] = 1000;
        amounts[1] = 500;
        vm.expectRevert(SandboxRevenueMarket.InvalidBatch.selector);
        market.convertBuilder(CLAIM, ids, amounts, 1, block.timestamp);
        vm.expectRevert(SandboxRevenueMarket.InvalidBatch.selector);
        market.convertBuilder(CLAIM, ids, new uint64[](1), 1, block.timestamp);
        vm.expectRevert(SandboxRevenueMarket.InvalidBatch.selector);
        _convert(CLAIM, FILL, 0, 1, block.timestamp);
        require(!market.credited(FILL) && !burner.settled(CLAIM) && token.balanceOf(address(market)) == 0);
    }

    function testLowQuoteAndEmptyMarketRollback() public {
        vm.expectRevert(SandboxRevenueMarket.InvalidQuote.selector);
        _convert(CLAIM, FILL, 1_000_000, 0.02 ether + 1, block.timestamp);
        vm.expectRevert(SandboxRevenueMarket.InvalidQuote.selector);
        _convert(CLAIM, FILL, 1_000_000, 1, block.timestamp + 301);
        vm.deal(address(market), 0);
        vm.expectRevert(SandboxRevenueMarket.InvalidQuote.selector);
        _convert(CLAIM, FILL, 1_000_000, 1, block.timestamp);
        require(!market.credited(FILL) && !burner.settled(CLAIM));
        require(token.allowance(address(this), address(market)) == 1_000_000);
    }

    function testApprovalAndBurnRollback() public {
        token.approve(address(market), 0);
        vm.expectRevert(SandboxUSDC.InsufficientAllowance.selector);
        _convert(CLAIM, FILL, 1_000_000, 1, block.timestamp);
        require(!market.credited(FILL));
        token.approve(address(market), 1_000_000);
        _convert(CLAIM, FILL, 1_000_000, 1, block.timestamp);
        vm.expectRevert(SandboxRevenueMarket.InvalidQuote.selector);
        burner.buyAndBurn(0, 0.02 ether, 0.1 ether + 1, block.timestamp);
        require(burner.builderBudget() == 0.02 ether && market.totalSupply() == market.INITIAL_SUPPLY());
    }

    function testForcedValueCannotBecomeFees() public {
        vm.deal(address(vault), 4 ether);
        vm.expectRevert(SandboxFeeVault.NoFees.selector);
        vault.forwardFees();
        require(address(vault).balance == 4 ether && address(burner).balance == 0);
    }
}
