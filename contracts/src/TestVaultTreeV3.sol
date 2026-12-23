// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {PoseidonHash} from "./PoseidonHash.sol";

/// @dev Per-vault append-only tree for native and mock test assets. Empty leaves are zero.
/// No external root registration. A root is eligible only after an output has been appended.
abstract contract TestVaultTreeV3 {
    error InvalidOutput();
    error DuplicateCommitment();
    error TreeFull();
    error AlreadySpent();

    event NoteAdded(uint32 indexed index, uint256 indexed commitment, bytes encryptedNote);
    event NullifierSpent(uint256 indexed nullifier);

    uint32 internal constant DEPTH = 16;
    uint32 public constant CAPACITY = uint32(1) << DEPTH;

    uint256 public root;
    uint32 public nextIndex;
    mapping(uint256 => bool) public knownRoot;
    mapping(uint256 => bool) public spent;
    mapping(uint256 => bool) public seenCommitment;

    uint256[DEPTH] private empty;
    uint256[DEPTH] private left;
    uint256[] private leaves;
    bytes[] private ciphertexts;
    uint256[] private nullifiers;

    constructor() {
        uint256 zero;
        for (uint256 level; level < DEPTH; ++level) {
            empty[level] = zero;
            zero = PoseidonHash.hash(zero, zero);
        }
        root = zero;
    }

    /// @notice Snapshot reads avoid depending on a remote provider's block log limits.
    function readNotes(uint32 offset, uint32 count)
        external
        view
        returns (uint256[] memory commitments, bytes[] memory encrypted)
    {
        uint256 available = offset >= nextIndex ? 0 : nextIndex - offset;
        uint256 length = count < available ? count : available;
        commitments = new uint256[](length);
        encrypted = new bytes[](length);
        for (uint256 i; i < length; ++i) {
            commitments[i] = leaves[offset + i];
            encrypted[i] = ciphertexts[offset + i];
        }
    }

    function nullifierCount() external view returns (uint32) {
        return uint32(nullifiers.length);
    }

    function readNullifiers(uint32 offset, uint32 count) external view returns (uint256[] memory page) {
        uint256 available = offset >= nullifiers.length ? 0 : nullifiers.length - offset;
        uint256 length = count < available ? count : available;
        page = new uint256[](length);
        for (uint256 i; i < length; ++i) {
            page[i] = nullifiers[offset + i];
        }
    }

    function _consume(uint256 nullifier) internal {
        if (spent[nullifier]) revert AlreadySpent();
        spent[nullifier] = true;
        nullifiers.push(nullifier);
        emit NullifierSpent(nullifier);
    }

    function _append(uint256 commitment, bytes calldata encrypted) internal {
        if (commitment == 0) {
            if (encrypted.length != 0) revert InvalidOutput();
            return;
        }
        if (commitment >= PoseidonHash.FIELD || encrypted.length != 136) {
            revert InvalidOutput();
        }
        if (seenCommitment[commitment]) revert DuplicateCommitment();
        if (nextIndex >= CAPACITY) revert TreeFull();

        uint32 index = nextIndex++;
        seenCommitment[commitment] = true;
        leaves.push(commitment);
        ciphertexts.push(encrypted);

        uint256 node = commitment;
        uint32 position = index;
        for (uint256 level; level < DEPTH; ++level) {
            if ((position & 1) == 0) {
                left[level] = node;
                node = PoseidonHash.hash(node, empty[level]);
            } else {
                node = PoseidonHash.hash(left[level], node);
            }
            position >>= 1;
        }
        root = node;
        knownRoot[node] = true;
        emit NoteAdded(index, commitment, encrypted);
    }
}
