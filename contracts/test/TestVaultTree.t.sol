// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {TestVaultTree} from "../src/TestVaultTree.sol";

interface ITreeVm {
    function expectRevert(bytes4 selector) external;
}

contract TreeHarness is TestVaultTree {
    function append(uint256 commitment, bytes calldata encrypted) external {
        _append(commitment, encrypted);
    }
}

contract TestVaultTreeTest {
    ITreeVm private constant VM = ITreeVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    TreeHarness private tree;

    function setUp() public {
        tree = new TreeHarness();
    }

    function testAppendMatchesBrowserPoseidon() public {
        // Poseidon-lite roots over [1,2,3,4] truncated to i leaves then padded with zeroes.
        uint256[5] memory roots = [
            uint256(21551820661461729022865262380882070649935529853313286572328683688269863701601),
            12015610736679149751610729554272167567178907669183311307742364405428088132180,
            9470250028893344256204779577279962743500888109151447849049261836342353328761,
            19702640550814716714423597272730522447650737396168694272950821080276860189381,
            15461770568364331894700726815713668054663575857730961752651753923411853102442
        ];
        require(tree.root() == roots[0] && !tree.knownRoot(roots[0]));
        for (uint256 i = 1; i < roots.length; ++i) {
            tree.append(i, abi.encode(i));
            require(tree.root() == roots[i]);
        }
        for (uint256 i = 1; i < roots.length; ++i) {
            require(tree.knownRoot(roots[i]));
        }
        (uint256[] memory commitments, bytes[] memory encrypted) = tree.readNotes(2, 32);
        require(commitments.length == 2 && commitments[0] == 3 && commitments[1] == 4);
        require(abi.decode(encrypted[0], (uint256)) == 3 && abi.decode(encrypted[1], (uint256)) == 4);
        (commitments, encrypted) = tree.readNotes(type(uint32).max, 32);
        require(commitments.length == 0 && encrypted.length == 0);
    }

    function testEnforcesCiphertextsAndCommitmentUniqueness() public {
        tree.append(0, "");
        require(tree.nextIndex() == 0);
        VM.expectRevert(TestVaultTree.InvalidOutput.selector);
        tree.append(1, "");
        VM.expectRevert(TestVaultTree.InvalidOutput.selector);
        tree.append(0, hex"01");
        VM.expectRevert(TestVaultTree.InvalidOutput.selector);
        tree.append(type(uint256).max, hex"01");
        VM.expectRevert(TestVaultTree.InvalidOutput.selector);
        tree.append(1, new bytes(257));
        tree.append(1, new bytes(136));
        VM.expectRevert(TestVaultTree.DuplicateCommitment.selector);
        tree.append(1, new bytes(136));
        require(tree.nextIndex() == 1);
    }

    function testCannotAppendPastCapacity() public {
        for (uint256 i = 1; i <= 256; ++i) {
            tree.append(i, hex"01");
        }
        VM.expectRevert(TestVaultTree.TreeFull.selector);
        tree.append(257, hex"01");
        tree.append(0, "");
        require(tree.nextIndex() == 256);
    }
}
