// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {PoseidonHash} from "./PoseidonHash.sol";

/// @notice Immutable-depth note commitment tree. Every root follows an actual append.
/// @dev Private outputs are appended change first, then recipient, as in the nine-signal circuit.
abstract contract StealthTree {
    error InvalidOutput();
    error DuplicateCommitment();
    error TreeFull();
    error AlreadySpent();

    event NoteAdded(uint32 indexed index, uint256 indexed commitment, bytes encryptedNote);
    event NullifierSpent(uint256 indexed nullifier);

    uint32 public constant DEPTH = 16;
    uint32 public constant CAPACITY = uint32(1) << DEPTH;
    uint32 public constant PAGE_SIZE = 256;
    uint32 public constant CIPHERTEXT_SIZE = 136;

    uint32 public nextIndex;
    uint256 public root;
    mapping(uint256 => bool) public knownRoot;
    mapping(uint256 => bool) public spent;
    mapping(uint256 => bool) public seenCommitment;

    uint256[DEPTH] private empty;
    uint256[DEPTH] private frontier;
    uint256[] private commitments;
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

    function remainingCapacity() external view returns (uint32) {
        return CAPACITY - nextIndex;
    }

    function nullifierCount() public view returns (uint32) {
        return uint32(nullifiers.length);
    }

    function _length(uint32 offset, uint32 count, uint32 total) private pure returns (uint256) {
        if (offset >= total) return 0;
        uint32 available = total - offset;
        if (available > PAGE_SIZE) available = PAGE_SIZE;
        return count < available ? count : available;
    }

    /// @notice Zero-based snapshot pages. Use the same block for every page, counts and root.
    function readNotes(uint32 offset, uint32 count)
        external
        view
        returns (uint256[] memory leaves, bytes[] memory encrypted)
    {
        uint256 length = _length(offset, count, nextIndex);
        leaves = new uint256[](length);
        encrypted = new bytes[](length);
        for (uint256 i; i < length; ++i) {
            leaves[i] = commitments[offset + i];
            encrypted[i] = ciphertexts[offset + i];
        }
    }

    function readNullifiers(uint32 offset, uint32 count) external view returns (uint256[] memory page) {
        uint256 length = _length(offset, count, nullifierCount());
        page = new uint256[](length);
        for (uint256 i; i < length; ++i) {
            page[i] = nullifiers[offset + i];
        }
    }

    function _consume(uint256 nullifier) internal {
        if (nullifier == 0 || spent[nullifier] || nullifiers.length >= nextIndex) revert AlreadySpent();
        spent[nullifier] = true;
        nullifiers.push(nullifier);
        emit NullifierSpent(nullifier);
    }

    function _checkOutput(uint256 commitment, bytes calldata encrypted) internal view {
        if (commitment == 0) {
            if (encrypted.length != 0) revert InvalidOutput();
        } else {
            if (commitment >= PoseidonHash.FIELD || encrypted.length != CIPHERTEXT_SIZE) revert InvalidOutput();
            if (seenCommitment[commitment]) revert DuplicateCommitment();
        }
    }

    /// @dev Called only after both outputs, duplicates and available slots are checked.
    function _append(uint256 commitment, bytes calldata encrypted) internal {
        if (commitment == 0) return;
        uint32 index = nextIndex++;
        seenCommitment[commitment] = true;
        commitments.push(commitment);
        ciphertexts.push(encrypted);
        uint256 node = commitment;
        uint32 cursor = index;
        for (uint256 level; level < DEPTH; ++level) {
            if (cursor & 1 == 0) {
                frontier[level] = node;
                node = PoseidonHash.hash(node, empty[level]);
            } else {
                node = PoseidonHash.hash(frontier[level], node);
            }
            cursor >>= 1;
        }
        root = node;
        knownRoot[node] = true;
        emit NoteAdded(index, commitment, encrypted);
    }
}
