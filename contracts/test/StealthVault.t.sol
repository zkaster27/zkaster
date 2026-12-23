// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {StealthVault} from "../src/StealthVault.sol";
import {StealthTree} from "../src/StealthTree.sol";
import {PoseidonHash} from "../src/PoseidonHash.sol";
import {FeeBurner, ILaunchRouter} from "../src/FeeBurner.sol";
import {Groth16Verifier as DevelopmentVerifier} from "../src/generated/Vault3Verifier.sol";

interface StealthVm {
    function expectRevert(bytes4 selector) external;
    function deal(address who, uint256 amount) external;
    function chainId(uint256 id) external;
    function prank(address sender) external;
    function etch(address target, bytes calldata code) external;
    function getCode(string calldata artifact) external view returns (bytes memory);
    function store(address target, bytes32 slot, bytes32 value) external;
    function getNonce(address owner) external view returns (uint64);
}

/// @dev This stub isolates accounting and binds each supplied vector to the test.
/// The local proof rehearsal exercises the actual Groth16 verifier separately.
contract AccountingProof {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata,
        uint256[2] calldata,
        uint256[9] calldata signals
    ) external pure returns (bool) {
        return a[0] == uint256(keccak256(abi.encode(signals)));
    }
}

contract InvalidVerifier {
    function verifyProof(uint256[2] calldata, uint256[2][2] calldata, uint256[2] calldata, uint256[9] calldata)
        external
        pure
        returns (bool)
    {
        return true;
    }
}

contract PinnedAsset {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint8 public mode;

    constructor(address alice) {
        balanceOf[alice] = 1_000_000;
    }

    function approve(address spender, uint256 amount) external {
        allowance[msg.sender][spender] = amount;
    }

    function setMode(uint8 next) external {
        mode = next;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        return _transfer(from, to, amount);
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        return _transfer(msg.sender, to, amount);
    }

    function _transfer(address from, address to, uint256 amount) private returns (bool) {
        if (mode == 1) return false;
        balanceOf[from] -= amount;
        balanceOf[to] += mode == 2 ? amount - 1 : amount;
        if (mode == 3) {
            assembly ("memory-safe") { return(0, 0) }
        }
        return true;
    }
}

contract RevenueAsset {
    address public hook;
    bytes32 public poolId;

    function configure(ILaunchRouter.PoolKey memory pool) external {
        hook = pool.hooks;
        poolId = keccak256(abi.encode(pool));
    }
}

contract RejectPayment {
    receive() external payable {
        revert();
    }
}

contract ReentryProbe {
    bool public blocked;

    receive() external payable {
        (bool ok, bytes memory data) = msg.sender.call(abi.encodeWithSignature("forwardFees()"));
        blocked = !ok && bytes4(data) == StealthVault.Reentrancy.selector;
    }
}

contract StealthVaultTest {
    StealthVm private constant vm = StealthVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant ALICE = address(0x12345678);
    address private constant RELAY = address(0x23456789);
    address private constant BOB = address(0x34567890);
    StealthVault private vault;
    address private verifier;
    bytes private note;
    uint256[2] private c;
    uint256[2][2] private b;

    function setUp() external {
        vm.chainId(31337);
        vm.deal(ALICE, 10 ether);
        vm.deal(RELAY, 1 ether);
        note = new bytes(136);
        note[0] = 0x01;
        verifier = address(new AccountingProof());
        vault = this.deploy(verifier, verifier.codehash, address(0), 0, address(0), 0, 0, 31337);
    }

    function deploy(
        address v,
        bytes32 vh,
        address token,
        bytes32 th,
        address sink,
        bytes32 sh,
        uint16 rate,
        uint256 chain
    ) external returns (StealthVault instance) {
        bytes memory creation = abi.encodePacked(
            vm.getCode("StealthVault.sol:StealthVault"), abi.encode(v, vh, token, th, sink, sh, rate, chain)
        );
        assembly ("memory-safe") {
            instance := create(0, add(creation, 32), mload(creation))
            if iszero(instance) {
                let out := mload(0x40)
                returndatacopy(out, 0, returndatasize())
                revert(out, returndatasize())
            }
        }
    }

    function context(StealthVault target, address sender, bytes memory change, bytes memory recipient)
        private
        view
        returns (uint256)
    {
        return uint256(keccak256(abi.encode(block.chainid, address(target), sender, change, recipient)))
            % PoseidonHash.FIELD;
    }

    function shield(StealthVault target, uint256 amount, uint256 commitment)
        private
        view
        returns (uint256[9] memory s)
    {
        s[3] = commitment;
        s[7] = amount;
        s[6] = context(target, ALICE, "", note);
    }

    function withdraw(StealthVault target, uint256 n, uint256 amount, address to)
        private
        view
        returns (uint256[9] memory s)
    {
        s[0] = target.root();
        s[1] = n;
        s[4] = amount;
        s[5] = uint160(to);
        s[6] = context(
            target, RELAY, "", target.feeCollector() == address(0) ? bytes("") : abi.encodePacked(target.exitBps())
        );
    }

    function submit(
        StealthVault target,
        uint256[9] memory s,
        address sender,
        uint256 value,
        bytes memory change,
        bytes memory recipient
    ) private {
        uint256[2] memory a;
        a[0] = uint256(keccak256(abi.encode(s)));
        vm.prank(sender);
        target.transact{value: value}(a, b, c, s, change, recipient);
    }

    function fund(StealthVault target, uint256 amount, uint256 commitment) private {
        submit(target, shield(target, amount, commitment), ALICE, amount, "", note);
    }

    function testBscDeploymentRecordsLocalBlockAndRejectsUnsupportedChain() external {
        vm.chainId(1);
        vm.expectRevert(StealthVault.UnsupportedChain.selector);
        this.deploy(verifier, verifier.codehash, address(0), 0, address(0), 0, 0, 1);
        vm.chainId(56);
        StealthVault bsc = this.deploy(verifier, verifier.codehash, address(0), 0, address(0), 0, 0, 56);
        require(bsc.deploymentChainId() == 56 && bsc.deployedBlock() == block.number);
        fund(bsc, 1 ether, 11);
        require(bsc.reserve() == 1 ether);
    }

    function testChainPolicyAndNoDevelopmentVerifierOnBsc() external {
        vm.chainId(97);
        vm.expectRevert(StealthVault.UnsupportedChain.selector);
        this.deploy(verifier, verifier.codehash, address(0), 0, address(0), 0, 0, 97);
        vm.chainId(56);
        vm.expectRevert(StealthVault.UnsupportedChain.selector);
        this.deploy(verifier, verifier.codehash, address(0), 0, address(0), 0, 0, 31337);
        address old = address(new DevelopmentVerifier());
        vm.expectRevert(StealthVault.DevelopmentVerifier.selector);
        this.deploy(old, old.codehash, address(0), 0, address(0), 0, 0, 56);
        vm.etch(old, abi.encodePacked(old.code, hex"00"));
        vm.expectRevert(StealthVault.DevelopmentVerifier.selector);
        this.deploy(old, old.codehash, address(0), 0, address(0), 0, 0, 56);
        vm.expectRevert(StealthVault.UnsupportedChain.selector);
        vault.forwardFees();
    }

    function testBadVerifierAssetAndCollectorPins() external {
        address bad = address(new InvalidVerifier());
        vm.expectRevert(StealthVault.InvalidConfiguration.selector);
        this.deploy(bad, bad.codehash, address(0), 0, address(0), 0, 0, 31337);
        vm.expectRevert(StealthVault.CodeMismatch.selector);
        this.deploy(verifier, bytes32(uint256(1)), address(0), 0, address(0), 0, 0, 31337);
        vm.expectRevert(StealthVault.CodeMismatch.selector);
        this.deploy(verifier, verifier.codehash, ALICE, ALICE.codehash, address(0), 0, 0, 31337);
        vm.expectRevert(StealthVault.InvalidConfiguration.selector);
        this.deploy(verifier, verifier.codehash, address(0), 0, address(0), 0, 10_000, 31337);
        vm.expectRevert(StealthVault.InvalidConfiguration.selector);
        this.deploy(verifier, verifier.codehash, address(0), 0, bad, bad.codehash, 0, 31337);
        vm.expectRevert(StealthVault.CodeMismatch.selector);
        this.deploy(verifier, verifier.codehash, address(0), 0, address(0), 0, 100, 31337);
    }

    function testWrongPayerCiphertextAndDomainCannotReplay() external {
        uint256[9] memory s = shield(vault, 100, 1);
        vm.expectRevert(StealthVault.InvalidContext.selector);
        submit(vault, s, RELAY, 100, "", note);
        bytes memory different = new bytes(136);
        different[32] = 0x11;
        vm.expectRevert(StealthVault.InvalidContext.selector);
        submit(vault, s, ALICE, 100, "", different);
        StealthVault other = this.deploy(verifier, verifier.codehash, address(0), 0, address(0), 0, 0, 31337);
        vm.expectRevert(StealthVault.InvalidContext.selector);
        submit(other, s, ALICE, 100, "", note);
        vm.expectRevert(StealthVault.InvalidFlow.selector);
        submit(vault, s, ALICE, 99, "", note);
        vm.expectRevert(StealthTree.InvalidOutput.selector);
        submit(vault, s, ALICE, 100, "", new bytes(135));
        vm.expectRevert(StealthTree.InvalidOutput.selector);
        submit(vault, s, ALICE, 100, "", new bytes(137));
        vm.expectRevert(StealthVault.InvalidProof.selector);
        vm.prank(ALICE);
        vault.transact{value: 100}(c, b, c, s, "", note);
        submit(vault, s, ALICE, 100, "", note);
        vm.expectRevert(StealthTree.DuplicateCommitment.selector);
        submit(vault, s, ALICE, 100, "", note);
        require(vault.nextIndex() == 1 && vault.reserve() == 100 && address(vault).balance == 100);
        s = withdraw(vault, 2, 100, BOB);
        vm.expectRevert(StealthVault.InvalidContext.selector);
        submit(vault, s, ALICE, 0, "", "");
        vm.etch(verifier, hex"6000");
        vm.expectRevert(StealthVault.CodeMismatch.selector);
        submit(vault, s, RELAY, 0, "", "");
        require(!vault.spent(2) && vault.reserve() == 100);
    }

    function testExitAndSendSignalBoundaries() external {
        fund(vault, 20, 1);
        uint256[9] memory s = withdraw(vault, 2, 21, BOB);
        vm.expectRevert(StealthVault.InsufficientReserve.selector);
        submit(vault, s, RELAY, 0, "", "");
        s[4] = 20;
        s[0] = 0;
        vm.expectRevert(StealthVault.UnknownRoot.selector);
        submit(vault, s, RELAY, 0, "", "");
        s[0] = vault.root();
        s[8] = s[1];
        vm.expectRevert(StealthVault.InvalidFlow.selector);
        submit(vault, s, RELAY, 0, "", "");
        s[8] = 0;
        s[5] = uint256(type(uint160).max) + 1;
        vm.expectRevert(StealthVault.InvalidFlow.selector);
        submit(vault, s, RELAY, 0, "", "");
        s[5] = uint160(address(vault));
        vm.expectRevert(StealthVault.InvalidFlow.selector);
        submit(vault, s, RELAY, 0, "", "");
        s[5] = uint160(verifier);
        vm.expectRevert(StealthVault.InvalidFlow.selector);
        submit(vault, s, RELAY, 0, "", "");
        s[5] = 0;
        vm.expectRevert(StealthVault.InvalidFlow.selector);
        submit(vault, s, RELAY, 0, "", "");
        s[4] = 0;
        s[3] = PoseidonHash.FIELD;
        vm.expectRevert(StealthTree.InvalidOutput.selector);
        submit(vault, s, RELAY, 0, "", note);
        s[2] = 3;
        s[3] = 3;
        vm.expectRevert(StealthTree.DuplicateCommitment.selector);
        submit(vault, s, RELAY, 0, note, note);
        require(vault.reserve() == 20 && vault.nextIndex() == 1 && vault.nullifierCount() == 0);
    }

    function testSendAndTwoInputAtomicSpendWithHistoricalRoot() external {
        fund(vault, 80, 1);
        uint256 first = vault.root();
        require(first == 16211261537006706331557500769845541584780950636316907182067421710925347020533);
        fund(vault, 20, 2);
        uint256[9] memory s;
        s[0] = first;
        s[1] = 11;
        s[2] = 3;
        s[3] = 4;
        s[6] = context(vault, RELAY, note, note);
        require(vault.contextFor(RELAY, note, note) == s[6]);
        submit(vault, s, RELAY, 0, note, note);
        require(vault.root() == 18496551037557465682898945074812006000832102001260414002921500691073495414089);
        require(vault.knownRoot(first) && vault.spent(11) && vault.reserve() == 100);
        vm.expectRevert(StealthTree.AlreadySpent.selector);
        submit(vault, s, RELAY, 0, note, note);
        s = withdraw(vault, 12, 40, BOB);
        s[8] = 11;
        vm.expectRevert(StealthTree.AlreadySpent.selector);
        submit(vault, s, RELAY, 0, "", "");
        require(!vault.spent(12));
        s[8] = 13;
        submit(vault, s, RELAY, 0, "", "");
        require(vault.spent(12) && vault.spent(13) && vault.reserve() == 60 && BOB.balance == 40);
        (uint256[] memory notes, bytes[] memory data) = vault.readNotes(1, type(uint32).max);
        require(notes.length == 3 && notes[0] == 2 && notes[2] == 4 && keccak256(data[0]) == keccak256(note));
        uint256[] memory page = vault.readNullifiers(1, 10);
        require(page.length == 2 && page[0] == 12 && page[1] == 13);
        require(vault.readNullifiers(type(uint32).max, 2).length == 0);
    }

    function testFullTreeExitsAndTwoOutputBoundary() external {
        fund(vault, 10, 1);
        // The first storage field is nextIndex. Exercise the boundary without
        // spending 65,535 sequential transactions populating unrelated leaves.
        vm.store(address(vault), 0, bytes32(uint256(65535)));
        require(vault.remainingCapacity() == 1);
        uint256[9] memory s;
        s[0] = vault.root();
        s[1] = 2;
        s[2] = 3;
        s[3] = 4;
        s[6] = context(vault, RELAY, note, note);
        vm.expectRevert(StealthTree.TreeFull.selector);
        submit(vault, s, RELAY, 0, note, note);
        require(!vault.spent(2));
        vm.store(address(vault), 0, bytes32(uint256(65536)));
        require(vault.remainingCapacity() == 0);
        uint256[9] memory deposit = shield(vault, 1, 8);
        vm.expectRevert(StealthTree.TreeFull.selector);
        submit(vault, deposit, ALICE, 1, "", note);
        submit(vault, withdraw(vault, 2, 10, BOB), RELAY, 0, "", "");
        require(vault.reserve() == 0 && BOB.balance == 10);
    }

    function testPayoutFailureRestoresReserveRootAndBothNullifiers() external {
        fund(vault, 10, 1);
        fund(vault, 20, 2);
        uint256 original = vault.root();
        uint256[9] memory s = withdraw(vault, 3, 25, address(new RejectPayment()));
        s[8] = 4;
        s[2] = 6;
        s[6] = context(vault, RELAY, note, "");
        vm.expectRevert(StealthVault.PayoutFailed.selector);
        submit(vault, s, RELAY, 0, note, "");
        require(vault.reserve() == 30 && !vault.spent(3) && !vault.spent(4));
        require(vault.nextIndex() == 2 && vault.root() == original && !vault.seenCommitment(6));
        ReentryProbe probe = new ReentryProbe();
        s[5] = uint160(address(probe));
        submit(vault, s, RELAY, 0, note, "");
        require(probe.blocked() && address(probe).balance == 25 && vault.reserve() == 5);
    }

    function testPinnedTokenExactSettlementAndIsolation() external {
        PinnedAsset token = new PinnedAsset(ALICE);
        address asset = address(token);
        StealthVault t = this.deploy(verifier, verifier.codehash, asset, asset.codehash, address(0), 0, 0, 31337);
        require(address(t).codehash == address(vault).codehash);
        vm.expectRevert(StealthVault.InvalidConfiguration.selector);
        this.deploy(verifier, verifier.codehash, asset, asset.codehash, address(0), 0, 1, 31337);
        vm.prank(ALICE);
        token.approve(address(t), 400);
        uint256[9] memory s = shield(t, 400, 1);
        vm.expectRevert(StealthVault.InvalidFlow.selector);
        submit(t, s, ALICE, 1, "", note);
        token.setMode(1);
        vm.expectRevert(StealthVault.TransferMismatch.selector);
        submit(t, s, ALICE, 0, "", note);
        token.setMode(2);
        vm.expectRevert(StealthVault.TransferMismatch.selector);
        submit(t, s, ALICE, 0, "", note);
        require(token.allowance(ALICE, address(t)) == 400 && t.nextIndex() == 0);
        token.setMode(0);
        submit(t, s, ALICE, 0, "", note);
        require(t.reserve() == 400 && vault.reserve() == 0 && token.balanceOf(address(t)) == 400);
        s = withdraw(t, 2, 400, BOB);
        token.setMode(2);
        vm.expectRevert(StealthVault.TransferMismatch.selector);
        submit(t, s, RELAY, 0, "", "");
        require(t.reserve() == 400 && !t.spent(2));
        token.setMode(3);
        submit(t, s, RELAY, 0, "", "");
        require(token.balanceOf(BOB) == 400 && token.balanceOf(address(t)) == 0 && t.reserve() == 0);
        vm.etch(asset, hex"6000");
        s = shield(t, 1, 5);
        vm.expectRevert(StealthVault.CodeMismatch.selector);
        submit(t, s, ALICE, 0, "", note);
    }

    function feeVault() private returns (StealthVault f, FeeBurner burner) {
        RevenueAsset token = new RevenueAsset();
        ILaunchRouter.PoolKey memory pool = ILaunchRouter.PoolKey(address(0), address(token), 0x800000, 60, verifier);
        token.configure(pool);
        // Resolve both artifacts before taking the nonce. With dynamic linking
        // enabled, Foundry can reserve addresses while it loads the artifacts.
        bytes memory feeCode = vm.getCode("FeeBurner.sol:FeeBurner");
        bytes memory vaultCode = vm.getCode("StealthVault.sol:StealthVault");
        uint64 nonce = vm.getNonce(address(this)) + 1;
        require(nonce < 128);
        address predicted =
            address(uint160(uint256(keccak256(abi.encodePacked(hex"d694", address(this), bytes1(uint8(nonce)))))));
        feeCode = abi.encodePacked(feeCode, abi.encode(predicted, RELAY, ALICE, BOB, verifier, pool));
        assembly ("memory-safe") {
            burner := create(0, add(feeCode, 32), mload(feeCode))
        }
        require(address(burner) != address(0));
        vaultCode = abi.encodePacked(
            vaultCode,
            abi.encode(
                verifier, verifier.codehash, address(0), 0, address(burner), address(burner).codehash, 100, 31337
            )
        );
        assembly ("memory-safe") {
            f := create(0, add(vaultCode, 32), mload(vaultCode))
        }
        require(predicted == address(f));
    }

    function testNativeExitFeeIndependentOfCollectorAndNoSpendCharge() external {
        (StealthVault f, FeeBurner burner) = feeVault();
        fund(f, 150, 1);
        uint256[9] memory s;
        s[0] = f.root();
        s[1] = 5;
        s[3] = 2;
        s[6] = context(f, RELAY, "", note);
        submit(f, s, RELAY, 0, "", note);
        require(f.pendingFees() == 0 && f.reserve() == 150);
        (uint256 fee, uint256 net) = f.previewExit(150);
        require(fee == 1 && net == 149);
        vm.etch(address(burner), hex"6000");
        submit(f, withdraw(f, 6, 150, BOB), RELAY, 0, "", abi.encodePacked(f.exitBps()));
        require(BOB.balance == 149 && f.reserve() == 0 && f.pendingFees() == 1);
        vm.expectRevert(StealthVault.CodeMismatch.selector);
        f.forwardFees();
        require(f.pendingFees() == 1 && address(f).balance == 1);
    }

    function testConfigurationAndRateBinding() external {
        (StealthVault f, FeeBurner burner) = feeVault();
        fund(f, 10000, 1);
        uint256[9] memory old = withdraw(f, 7, 10000, BOB);
        vm.expectRevert(StealthVault.InvalidConfiguration.selector);
        f.setExitBps(25);
        vm.expectRevert(FeeBurner.Unauthorized.selector);
        burner.configure(0, 25, payable(BOB), ALICE, RELAY, ALICE);
        vm.prank(BOB);
        burner.configure(0, 25, payable(BOB), ALICE, RELAY, ALICE);
        require(f.initialExitBps() == 100 && f.exitBps() == 25 && burner.admin() == ALICE);
        vm.expectRevert(StealthVault.InvalidContext.selector);
        submit(f, old, RELAY, 0, "", abi.encodePacked(uint16(100)));
        vm.expectRevert(StealthVault.InvalidContext.selector);
        submit(f, old, RELAY, 0, "", abi.encodePacked(uint16(25)));
        submit(f, withdraw(f, 7, 10000, BOB), RELAY, 0, "", abi.encodePacked(uint16(25)));
        require(BOB.balance == 9975 && f.pendingFees() == 25);
        vm.prank(ALICE);
        vm.expectRevert(FeeBurner.InvalidConfiguration.selector);
        burner.configure(0, 0, payable(BOB), ALICE, RELAY, ALICE);
        vm.prank(ALICE);
        burner.configure(1, 0, payable(RELAY), BOB, ALICE, ALICE);
        require(
            f.exitBps() == 0 && burner.keeper() == BOB && burner.residualRecipient() == RELAY
                && burner.builderSettler() == ALICE
        );
        f.forwardFees();
        uint256 beforeBalance = RELAY.balance;
        burner.payResidual();
        require(RELAY.balance == beforeBalance + 12 && burner.exitBudget() == 13);
    }

    function testExactFeeBurnerSplitCarriesOddWei() external {
        (StealthVault f, FeeBurner burner) = feeVault();
        (uint256 tinyFee, uint256 tinyNet) = f.previewExit(1);
        require(tinyFee == 0 && tinyNet == 1);
        (uint256 maxFee, uint256 maxNet) = f.previewExit(type(uint128).max);
        require(maxFee == uint256(type(uint128).max) / 100 && maxFee + maxNet == type(uint128).max);
        vm.expectRevert(StealthVault.InvalidFlow.selector);
        f.previewExit(uint256(type(uint128).max) + 1);
        for (uint256 i = 1; i <= 2; ++i) {
            fund(f, 300, i);
            submit(f, withdraw(f, 10 + i, 300, BOB), RELAY, 0, "", abi.encodePacked(f.exitBps()));
            require(f.reserve() == 0 && f.pendingFees() == 3);
            vm.prank(ALICE);
            f.forwardFees();
            require(f.pendingFees() == 0 && address(f).balance == 0);
        }
        require(burner.exitBudget() == 3 && burner.residualDue() == 3 && BOB.balance == 594);
        vm.expectRevert(StealthVault.NoFees.selector);
        f.forwardFees();
    }
}
