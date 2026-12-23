// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {Groth16Verifier} from "./generated/Groth16Verifier.sol";

/// @notice Local proof acceptance exercise. No funds, token approvals, note issuance or custody.
/// @dev The fixture operator stands in for a vault's on-chain commitment tree.
contract LocalSpendRegistry {
    error LocalOnly();
    error Unauthorized();
    error InvalidRoot();
    error UnknownRoot();
    error AlreadySpent();
    error InvalidProof();

    event RootRegistered(uint256 indexed root);
    event SpendRecorded(
        uint256 indexed root, uint256 indexed nullifier, uint256 changeCommitment, uint256 indexed paymentCommitment
    );

    uint256 private constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    address public immutable fixtureOperator;
    Groth16Verifier public immutable verifier;
    mapping(uint256 => bool) public knownRoot;
    mapping(uint256 => bool) public spent;
    mapping(bytes32 => bool) private receipts;

    constructor() {
        if (block.chainid != 31337) revert LocalOnly();
        fixtureOperator = msg.sender;
        verifier = new Groth16Verifier();
    }

    function registerRoot(uint256 root) external {
        if (msg.sender != fixtureOperator) revert Unauthorized();
        if (root == 0 || root >= FIELD || knownRoot[root]) revert InvalidRoot();
        knownRoot[root] = true;
        emit RootRegistered(root);
    }

    /// @param signals Ordered as in spend.circom — root, nullifier, change and payment commitments.
    function settle(uint256[2] calldata a, uint256[2][2] calldata b, uint256[2] calldata c, uint256[4] calldata signals)
        external
    {
        if (!knownRoot[signals[0]]) revert UnknownRoot();
        if (spent[signals[1]]) revert AlreadySpent();
        if (!verifier.verifyProof(a, b, c, signals)) revert InvalidProof();
        spent[signals[1]] = true;
        receipts[keccak256(abi.encode(signals))] = true;
        emit SpendRecorded(signals[0], signals[1], signals[2], signals[3]);
    }

    /// @notice Check the exact four outputs. A nullifier alone cannot distinguish competing spends.
    function isSettled(uint256[4] calldata signals) external view returns (bool) {
        return receipts[keccak256(abi.encode(signals))];
    }
}
