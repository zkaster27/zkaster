// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {TestVaultTree} from "./TestVaultTree.sol";
import {PoseidonHash} from "./PoseidonHash.sol";
import {Groth16Verifier as VaultVerifier} from "./generated/VaultVerifier.sol";

/// @notice Native test BNB only. No owner, root setter, upgrades or fee collection.
/// @dev Experimental V2 circuit with a single-party setup. Never use with real value.
contract NativeTestVault is TestVaultTree {
    error UnsupportedChain();
    error InvalidFlow();
    error InvalidContext();
    error UnknownRoot();
    error InvalidProof();
    error PayoutFailed();
    error Reentrancy();

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);

    VaultVerifier public verifier;
    uint256 public deployedBlock;
    bool private locked;

    constructor() {
        if (block.chainid != 31337 && block.chainid != 97) revert UnsupportedChain();
        verifier = new VaultVerifier();
        deployedBlock = block.number;
    }

    /// @param signals Root, nullifier, change, recipient commitment, public output, withdrawal
    /// address, context and public input. Commitment zero means that output is absent.
    function transact(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[8] calldata signals,
        bytes calldata changeData,
        bytes calldata recipientData
    ) external payable {
        if (locked) revert Reentrancy();
        locked = true;
        _validate(signals, changeData, recipientData);
        if (!verifier.verifyProof(a, b, c, signals)) revert InvalidProof();

        if (msg.value == 0) _consume(signals[1]);
        else emit Deposited(msg.sender, msg.value);

        _append(signals[2], changeData);
        _append(signals[3], recipientData);
        if (signals[4] > 0) {
            address recipient = address(uint160(signals[5]));
            emit Withdrawn(recipient, signals[4]);
            (bool ok,) = payable(recipient).call{value: signals[4]}("");
            if (!ok) revert PayoutFailed();
        }
        locked = false;
    }

    function _validate(uint256[8] calldata s, bytes calldata changeData, bytes calldata recipientData) private view {
        if (s[7] != msg.value || msg.value > type(uint128).max) revert InvalidFlow();
        if (msg.value > 0) {
            if (s[0] != 0 || s[1] != 0 || s[2] != 0 || s[3] == 0 || s[4] != 0 || s[5] != 0) revert InvalidFlow();
        } else {
            if (!knownRoot[s[0]]) revert UnknownRoot();
            if (s[1] == 0) revert InvalidFlow();
            if (spent[s[1]]) revert AlreadySpent();
            if (s[4] > 0) {
                if (s[3] != 0 || s[5] == 0 || s[5] > type(uint160).max) revert InvalidFlow();
            } else if (s[3] == 0 || s[5] != 0) {
                revert InvalidFlow();
            }
        }

        uint256 context = uint256(keccak256(abi.encode(block.chainid, address(this), changeData, recipientData)));
        if (s[6] != context % PoseidonHash.FIELD) revert InvalidContext();
    }
}
