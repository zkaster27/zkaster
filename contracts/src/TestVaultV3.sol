// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {TestVaultTreeV3} from "./TestVaultTreeV3.sol";
import {PoseidonHash} from "./PoseidonHash.sol";
import {SandboxUSDC} from "./SandboxUSDC.sol";
import {Groth16Verifier as VaultVerifier} from "./generated/Vault3Verifier.sol";

/// @notice Experimental V3 vault. One dedicated reserve per deployment, no owner or asset setter.
/// @dev Local test assets and testnet BNB only. The proving setup is unaudited.
contract TestVaultV3 is TestVaultTreeV3 {
    error UnsupportedChain();
    error UnsupportedAsset();
    error InvalidFlow();
    error InvalidContext();
    error UnknownRoot();
    error InvalidProof();
    error PayoutFailed();
    error TransferMismatch();
    error Reentrancy();

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);

    VaultVerifier public verifier;
    uint256 public deployedBlock;
    address public asset;
    bool private locked;

    constructor(address asset_) {
        if (block.chainid != 31337 && block.chainid != 97) revert UnsupportedChain();
        if (asset_ != address(0)) {
            if (block.chainid != 31337 || asset_.codehash != keccak256(type(SandboxUSDC).runtimeCode)) {
                revert UnsupportedAsset();
            }
            asset = asset_;
        }
        verifier = new VaultVerifier();
        deployedBlock = block.number;
    }

    /// @param signals Root, first nullifier, change, recipient commitment, public output,
    /// payout address, chain/vault/payload binding, public input and optional second nullifier.
    function transact(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[9] calldata signals,
        bytes calldata changeData,
        bytes calldata recipientData
    ) external payable {
        if (locked) revert Reentrancy();
        locked = true;
        _validate(signals, changeData, recipientData);
        if (!verifier.verifyProof(a, b, c, signals)) revert InvalidProof();

        if (signals[7] != 0) {
            if (asset != address(0)) _moveToken(msg.sender, address(this), signals[7]);
            emit Deposited(msg.sender, signals[7]);
        } else {
            _consume(signals[1]);
            if (signals[8] != 0) _consume(signals[8]);
        }
        _append(signals[2], changeData);
        _append(signals[3], recipientData);
        if (signals[4] != 0) {
            address recipient = address(uint160(signals[5]));
            if (asset == address(0)) {
                (bool ok,) = payable(recipient).call{value: signals[4]}("");
                if (!ok) revert PayoutFailed();
            } else {
                _moveToken(address(this), recipient, signals[4]);
            }
            emit Withdrawn(recipient, signals[4]);
        }
        locked = false;
    }

    function _moveToken(address from, address to, uint256 amount) private {
        SandboxUSDC token = SandboxUSDC(asset);
        uint256 beforeFrom = token.balanceOf(from);
        uint256 beforeTo = token.balanceOf(to);
        bool ok = from == address(this) ? token.transfer(to, amount) : token.transferFrom(from, to, amount);
        if (!ok || token.balanceOf(from) + amount != beforeFrom || token.balanceOf(to) != beforeTo + amount) {
            revert TransferMismatch();
        }
    }

    function _validate(uint256[9] calldata s, bytes calldata changeData, bytes calldata recipientData) private view {
        if (msg.value != (asset == address(0) ? s[7] : 0) || s[7] > type(uint128).max) revert InvalidFlow();
        if (s[7] != 0) {
            if (s[0] != 0 || s[1] != 0 || s[2] != 0 || s[3] == 0 || s[4] != 0 || s[5] != 0 || s[8] != 0) {
                revert InvalidFlow();
            }
        } else {
            if (!knownRoot[s[0]]) revert UnknownRoot();
            if (s[1] == 0 || s[1] == s[8]) revert InvalidFlow();
            if (spent[s[1]] || (s[8] != 0 && spent[s[8]])) revert AlreadySpent();
            if (s[4] != 0) {
                if (s[3] != 0 || s[5] == 0 || s[5] > type(uint160).max || s[4] > type(uint128).max) {
                    revert InvalidFlow();
                }
                address recipient = address(uint160(s[5]));
                if (recipient == address(this) || recipient == asset || recipient == address(verifier)) {
                    revert InvalidFlow();
                }
            } else if (s[3] == 0 || s[5] != 0) {
                revert InvalidFlow();
            }
        }
        uint256 context = uint256(keccak256(abi.encode(block.chainid, address(this), changeData, recipientData)));
        if (s[6] != context % PoseidonHash.FIELD) revert InvalidContext();
    }
}
