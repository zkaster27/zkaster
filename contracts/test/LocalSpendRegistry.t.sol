// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {LocalSpendRegistry} from "../src/LocalSpendRegistry.sol";

interface IFixtureVm {
    function chainId(uint256 id) external;
    function prank(address who) external;
    function expectRevert(bytes4 selector) external;
    function readFile(string calldata path) external view returns (string memory);
    function parseJsonUint(string calldata json, string calldata key) external pure returns (uint256);
}

contract LocalSpendRegistryTest {
    IFixtureVm internal constant VM = IFixtureVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    LocalSpendRegistry internal registry;

    struct Proof {
        uint256[2] a;
        uint256[2][2] b;
        uint256[2] c;
        uint256[4] signals;
    }

    function setUp() public {
        registry = new LocalSpendRegistry();
    }

    function _proof(string memory which) private view returns (Proof memory proof) {
        string memory json = VM.readFile("test/fixtures/spend.json");
        string memory path = string.concat(which, ".proof.");
        proof.a = [
            VM.parseJsonUint(json, string.concat(path, "pi_a[0]")),
            VM.parseJsonUint(json, string.concat(path, "pi_a[1]"))
        ];
        // EIP-197 uses the imaginary component first, as in snarkjs exportSolidityCallData.
        proof.b[0] = [
            VM.parseJsonUint(json, string.concat(path, "pi_b[0][1]")),
            VM.parseJsonUint(json, string.concat(path, "pi_b[0][0]"))
        ];
        proof.b[1] = [
            VM.parseJsonUint(json, string.concat(path, "pi_b[1][1]")),
            VM.parseJsonUint(json, string.concat(path, "pi_b[1][0]"))
        ];
        proof.c = [
            VM.parseJsonUint(json, string.concat(path, "pi_c[0]")),
            VM.parseJsonUint(json, string.concat(path, "pi_c[1]"))
        ];
        proof.signals = [
            VM.parseJsonUint(json, string.concat(which, ".root")),
            VM.parseJsonUint(json, string.concat(which, ".nullifier")),
            VM.parseJsonUint(json, string.concat(which, ".changeCommitment")),
            VM.parseJsonUint(json, string.concat(which, ".paymentCommitment"))
        ];
    }

    function _submit(Proof memory proof) private {
        registry.settle(proof.a, proof.b, proof.c, proof.signals);
    }

    function testRequiresPreregisteredRootAndAcceptsRelayedProofOnce() public {
        Proof memory p = _proof(".first");
        _requireValid(p);
        VM.expectRevert(LocalSpendRegistry.UnknownRoot.selector);
        _submit(p);
        require(!registry.spent(p.signals[1]));
        registry.registerRoot(p.signals[0]);
        VM.prank(address(0xA11CE));
        _submit(p);
        require(registry.spent(p.signals[1]));
        require(registry.isSettled(p.signals));
        VM.expectRevert(LocalSpendRegistry.AlreadySpent.selector);
        _submit(p);
    }

    function _requireValid(Proof memory p) private view {
        require(registry.verifier().verifyProof(p.a, p.b, p.c, p.signals));
    }

    function testTwoGenuineProofsForSameNoteCannotBothSettle() public {
        Proof memory first = _proof(".first");
        Proof memory second = _proof(".second");
        require(first.signals[1] == second.signals[1] && first.signals[3] != second.signals[3]);
        _requireValid(second);
        registry.registerRoot(first.signals[0]);
        _submit(first);
        VM.expectRevert(LocalSpendRegistry.AlreadySpent.selector);
        _submit(second);
        require(!registry.isSettled(second.signals));
    }

    function testEachPublicSignalBoundEvenWithBothRootsRegistered() public {
        Proof memory p = _proof(".first");
        registry.registerRoot(p.signals[0]);
        registry.registerRoot(p.signals[0] + 1);
        for (uint256 i; i < 4; ++i) {
            ++p.signals[i];
            VM.expectRevert(LocalSpendRegistry.InvalidProof.selector);
            _submit(p);
            require(!registry.isSettled(p.signals));
            --p.signals[i];
        }
        _submit(p);
        require(registry.isSettled(p.signals));
    }

    function testMismatchedProofPointCannotConsumeNote() public {
        Proof memory p = _proof(".first");
        registry.registerRoot(p.signals[0]);
        p.a = _proof(".second").a;
        VM.expectRevert(LocalSpendRegistry.InvalidProof.selector);
        _submit(p);
        require(!registry.spent(p.signals[1]));
    }

    function testFixtureAuthorityAndInvalidRoots() public {
        VM.prank(address(0xA11CE));
        VM.expectRevert(LocalSpendRegistry.Unauthorized.selector);
        registry.registerRoot(1);
        VM.expectRevert(LocalSpendRegistry.InvalidRoot.selector);
        registry.registerRoot(0);
        VM.expectRevert(LocalSpendRegistry.InvalidRoot.selector);
        registry.registerRoot(type(uint256).max);
        registry.registerRoot(1);
        VM.expectRevert(LocalSpendRegistry.InvalidRoot.selector);
        registry.registerRoot(1);
    }

    function testRefusesConstructionOffLocalNetwork() public {
        VM.chainId(97);
        VM.expectRevert(LocalSpendRegistry.LocalOnly.selector);
        new LocalSpendRegistry();
    }
}
