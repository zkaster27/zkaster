// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {TestVaultTreeV3} from "../src/TestVaultTreeV3.sol";

interface ITreeV3Vm {
    function expectRevert(bytes4 selector) external;
}

contract TreeV3Harness is TestVaultTreeV3 {
    function append(uint256 commitment, bytes calldata data) external {
        _append(commitment, data);
    }

    function consume(uint256 n) external {
        _consume(n);
    }

    function markFull() external {
        nextIndex = CAPACITY;
    }
}

contract TestVaultTreeV3Test {
    ITreeV3Vm private constant VM = ITreeV3Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    TreeV3Harness private tree;

    function setUp() public {
        tree = new TreeV3Harness();
    }

    function testAppendPreservesBrowserRootAndPages() public {
        // Poseidon-lite roots for the first i nonzero leaves, padded to depth 16.
        uint256[5] memory roots = [
            uint256(19217088683336594659449020493828377907203207941212636669271704950158751593251),
            16211261537006706331557500769845541584780950636316907182067421710925347020533,
            6896789356946890526546262115012286698945257133765616025551459912430298465612,
            11397113127042759377329521018964827364778122266531915391172612913853570517131,
            18496551037557465682898945074812006000832102001260414002921500691073495414089
        ];
        require(tree.CAPACITY() == 65536 && tree.root() == roots[0] && !tree.knownRoot(roots[0]));
        bytes memory data = new bytes(136);
        for (uint256 i = 1; i < roots.length; i++) {
            data[135] = bytes1(uint8(i));
            tree.append(i, data);
            require(tree.root() == roots[i]);
        }
        require(tree.knownRoot(roots[1]));
        (uint256[] memory commitments, bytes[] memory encrypted) = tree.readNotes(1, 2);
        require(commitments.length == 2 && commitments[0] == 2 && commitments[1] == 3);
        require(encrypted.length == 2 && encrypted[0][135] == hex"02" && encrypted[1][135] == hex"03");
        (commitments, encrypted) = tree.readNotes(type(uint32).max, type(uint32).max);
        require(commitments.length == 0 && encrypted.length == 0);
    }

    function testBoundedSpentPagesAndDuplicateRejection() public {
        for (uint256 i = 1; i <= 60; ++i) {
            tree.consume(i);
        }
        require(tree.nullifierCount() == 60);
        uint256[] memory page = tree.readNullifiers(31, 2);
        require(page.length == 2 && page[0] == 32 && page[1] == 33);
        page = tree.readNullifiers(58, type(uint32).max);
        require(page.length == 2 && page[0] == 59 && page[1] == 60);
        require(tree.readNullifiers(type(uint32).max, 32).length == 0);
        require(tree.readNullifiers(0, 0).length == 0);
        VM.expectRevert(TestVaultTreeV3.AlreadySpent.selector);
        tree.consume(31);
        require(tree.nullifierCount() == 60);
    }

    function testPayloadShapeAndUniqueness() public {
        tree.append(0, "");
        VM.expectRevert(TestVaultTreeV3.InvalidOutput.selector);
        tree.append(0, hex"ff");
        VM.expectRevert(TestVaultTreeV3.InvalidOutput.selector);
        tree.append(1, new bytes(135));
        VM.expectRevert(TestVaultTreeV3.InvalidOutput.selector);
        tree.append(1, new bytes(137));
        tree.append(1, new bytes(136));
        VM.expectRevert(TestVaultTreeV3.DuplicateCommitment.selector);
        tree.append(1, new bytes(136));
        require(tree.nextIndex() == 1);
    }

    function testCrossesV2CapacityAndSupportsExactExitAtLimit() public {
        bytes memory data = new bytes(136);
        for (uint256 i = 1; i <= 257; ++i) {
            tree.append(i, data);
        }
        require(tree.nextIndex() == 257);
        tree.markFull();
        VM.expectRevert(TestVaultTreeV3.TreeFull.selector);
        tree.append(258, data);
        tree.append(0, "");
        require(tree.nextIndex() == 65536);
    }
}
