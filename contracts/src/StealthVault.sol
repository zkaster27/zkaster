// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {StealthTree} from "./StealthTree.sol";
import {PoseidonHash} from "./PoseidonHash.sol";

interface IStealthProofVerifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[9] calldata signals
    ) external view returns (bool);
}

interface IStealthAsset {
    function balanceOf(address owner) external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

interface IStealthExitCollector {
    function exitCollector() external view returns (address);
    function collectExitFee() external payable;
    function exitBudget() external view returns (uint256);
    function residualDue() external view returns (uint256);
}

/// @notice Single-asset vault. The user approves a direct wallet or relay
/// in signal 6. A relay cannot change the asset, recipient, amount or encrypted outputs.
/// @dev Only the bound fee contract can adjust the rate. No privileged withdrawal.
/// Only use a deployment independently matched to a reviewed verifier and release manifest.
contract StealthVault is StealthTree {
    error UnsupportedChain();
    error InvalidConfiguration();
    error DevelopmentVerifier();
    error CodeMismatch();
    error InvalidFlow();
    error InvalidContext();
    error UnknownRoot();
    error InvalidProof();
    error PayoutFailed();
    error TransferMismatch();
    error Reentrancy();
    error NoFees();
    error InsufficientReserve();

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event ExitRateChanged(uint16 oldBps, uint16 newBps);
    event ExitPaid(uint256 gross, uint256 fee, uint256 net);
    event FeesForwarded(address indexed collector, uint256 amount);

    // Deployment identity is fixed. Pricing is bound into each BNB exit proof.
    address public verifier;
    bytes32 public verifierHash;
    address public asset;
    bytes32 public assetHash;
    address public feeCollector;
    bytes32 public collectorHash;
    uint16 public initialExitBps;
    uint16 public exitBps;
    uint256 public deploymentChainId;
    uint256 public deployedBlock;

    uint256 public reserve;
    uint256 public pendingFees;
    bool private entered;

    constructor(
        address verifier_,
        bytes32 verifierHash_,
        address asset_,
        bytes32 assetHash_,
        address feeCollector_,
        bytes32 collectorHash_,
        uint16 exitBps_,
        uint256 expectedChainId_
    ) {
        if (block.chainid != expectedChainId_ || (expectedChainId_ != 31337 && expectedChainId_ != 56)) {
            revert UnsupportedChain();
        }
        _requireCode(verifier_, verifierHash_);
        if (expectedChainId_ == 56) _rejectDevelopmentVerifier(verifier_, verifierHash_);
        // A preflight sanity check, independent of the required off-chain verifier review.
        uint256[2] memory point;
        uint256[2][2] memory pair;
        uint256[9] memory signals;
        if (IStealthProofVerifier(verifier_).verifyProof(point, pair, point, signals)) revert InvalidConfiguration();
        if (asset_ == address(0)) {
            if (assetHash_ != bytes32(0)) revert InvalidConfiguration();
        } else {
            if (asset_ == verifier_ || exitBps_ != 0) revert InvalidConfiguration();
            _requireCode(asset_, assetHash_);
            IStealthAsset(asset_).balanceOf(address(this));
        }
        if (exitBps_ == 0) {
            if (feeCollector_ != address(0) || collectorHash_ != bytes32(0)) revert InvalidConfiguration();
        } else {
            if (exitBps_ >= 10_000 || feeCollector_ == verifier_) revert InvalidConfiguration();
            _requireCode(feeCollector_, collectorHash_);
            if (IStealthExitCollector(feeCollector_).exitCollector() != address(this)) revert InvalidConfiguration();
        }
        verifier = verifier_;
        verifierHash = verifierHash_;
        asset = asset_;
        assetHash = assetHash_;
        feeCollector = feeCollector_;
        collectorHash = collectorHash_;
        initialExitBps = exitBps_;
        exitBps = exitBps_;
        deploymentChainId = expectedChainId_;
        deployedBlock = block.number;
    }

    function _requireCode(address target, bytes32 expected) private view {
        if (target.code.length == 0 || expected == bytes32(0) || target.codehash != expected) revert CodeMismatch();
    }

    function _rejectDevelopmentVerifier(address target, bytes32 runtimeHash) private view {
        if (
            runtimeHash == 0xe521f8370a2dbeccd235f83da7500f69c89bc1d2329edce3c62741e3b590be47
                || runtimeHash == 0xe8a738d3aa7881a1a1a6a52b757d3c1c2539aecb8c9d862005b5b71c8617ce6d
                || runtimeHash == 0x6c78659083534f090b0663ed34ed5bcff9d7aa8510c5519d621ef9dfdda47b84
        ) revert DevelopmentVerifier();
        // Also exclude the V3 development key after ordinary recompiles or metadata changes.
        // This check cannot certify a ceremony. Deployment requires an independently reviewed pin.
        bytes memory code = target.code;
        for (uint256 i; i + 32 <= code.length; ++i) {
            bytes32 word;
            assembly ("memory-safe") { word := mload(add(add(code, 32), i)) }
            if (
                word == 0x08dd4b70a880dbbaf673d7a21c4cf3ea9f2ded7480d868c65f0dee4075abf43a
                    || word == 0x01bc6aeb02c96c79da7c1357250d71c8643f72d9733a1083450a5fd0dcbc711b
            ) revert DevelopmentVerifier();
        }
    }

    modifier guarded() {
        if (entered) revert Reentrancy();
        if (block.chainid != deploymentChainId) revert UnsupportedChain();
        entered = true;
        _;
        entered = false;
    }

    function contextFor(address submitter, bytes calldata changeData, bytes calldata recipientData)
        public
        view
        returns (uint256)
    {
        return uint256(keccak256(abi.encode(block.chainid, address(this), submitter, changeData, recipientData)))
            % PoseidonHash.FIELD;
    }

    function setExitBps(uint16 rate) external guarded {
        if (msg.sender != feeCollector || feeCollector == address(0) || rate >= 10_000) revert InvalidConfiguration();
        _requireCode(feeCollector, collectorHash);
        emit ExitRateChanged(exitBps, rate);
        exitBps = rate;
    }

    function previewExit(uint256 gross) public view returns (uint256 fee, uint256 net) {
        if (gross > type(uint128).max) revert InvalidFlow();
        fee = gross * exitBps / 10_000;
        net = gross - fee;
    }

    /// @notice The same entry point handles direct and sponsored transactions.
    /// Signal 6 binds msg.sender. Deposits always draw the full amount from that sender.
    function transact(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[9] calldata signals,
        bytes calldata changeData,
        bytes calldata recipientData
    ) external payable guarded {
        _validate(signals, changeData, recipientData);
        _requireCode(verifier, verifierHash);
        if (asset != address(0)) _requireCode(asset, assetHash);
        if (!IStealthProofVerifier(verifier).verifyProof(a, b, c, signals)) revert InvalidProof();

        if (signals[7] != 0) {
            if (asset != address(0)) _move(msg.sender, address(this), signals[7]);
            reserve += signals[7];
            emit Deposited(msg.sender, signals[7]);
        } else {
            _consume(signals[1]);
            if (signals[8] != 0) _consume(signals[8]);
        }
        _append(signals[2], changeData);
        _append(signals[3], recipientData);
        if (signals[4] != 0) _exit(address(uint160(signals[5])), signals[4]);
        _checkReserve();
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
                if (s[4] > reserve) revert InsufficientReserve();
                address to = address(uint160(s[5]));
                if (to == address(this) || to == asset || to == verifier || to == feeCollector) revert InvalidFlow();
            } else if (s[3] == 0 || s[5] != 0) {
                revert InvalidFlow();
            }
        }
        _checkOutput(s[2], changeData);
        // Withdrawals have no recipient note. Its data slot commits to the reviewed rate.
        if (s[4] != 0 && feeCollector != address(0)) {
            if (recipientData.length != 2 || uint16(bytes2(recipientData)) != exitBps) revert InvalidContext();
        } else {
            _checkOutput(s[3], recipientData);
        }
        if (s[2] != 0 && s[2] == s[3]) revert DuplicateCommitment();
        if (nextIndex + (s[2] == 0 ? 0 : 1) + (s[3] == 0 ? 0 : 1) > CAPACITY) revert TreeFull();
        for (uint256 i; i < 9; ++i) {
            if (s[i] >= PoseidonHash.FIELD) revert InvalidFlow();
        }
        if (s[6] == 0 || s[6] != contextFor(msg.sender, changeData, recipientData)) revert InvalidContext();
    }

    function _exit(address to, uint256 gross) private {
        (uint256 fee, uint256 net) = previewExit(gross);
        reserve -= gross;
        pendingFees += fee;
        if (asset == address(0)) {
            (bool ok,) = payable(to).call{value: net}("");
            if (!ok) revert PayoutFailed();
        } else {
            _move(address(this), to, net);
        }
        emit Withdrawn(to, gross);
        emit ExitPaid(gross, fee, net);
    }

    /// @dev Support only reviewed, non-rebasing, exact-transfer assets. Reject anomalous
    /// debits, credits, return data and changes to the pinned token code.
    function _move(address from, address to, uint256 amount) private {
        IStealthAsset token = IStealthAsset(asset);
        uint256 beforeFrom = token.balanceOf(from);
        uint256 beforeTo = token.balanceOf(to);
        bytes memory data = from == address(this)
            ? abi.encodeCall(token.transfer, (to, amount))
            : abi.encodeCall(token.transferFrom, (from, to, amount));
        (bool success, bytes memory result) = asset.call(data);
        if (!success || (result.length != 0 && (result.length != 32 || !abi.decode(result, (bool))))) {
            revert TransferMismatch();
        }
        _requireCode(asset, assetHash);
        if (
            beforeFrom < amount || token.balanceOf(from) != beforeFrom - amount
                || token.balanceOf(to) != beforeTo + amount
        ) {
            revert TransferMismatch();
        }
    }

    function _checkReserve() private view {
        uint256 held = asset == address(0) ? address(this).balance : IStealthAsset(asset).balanceOf(address(this));
        if (held < reserve + pendingFees) revert InsufficientReserve();
    }

    /// @notice Permissionless settlement of already assessed exit fees to the pinned
    /// FeeBurner. A failed collector, market or treasury cannot prevent withdrawals.
    function forwardFees() external guarded {
        uint256 amount = pendingFees;
        if (amount == 0) revert NoFees();
        _requireCode(feeCollector, collectorHash);
        IStealthExitCollector sink = IStealthExitCollector(feeCollector);
        if (sink.exitCollector() != address(this)) revert InvalidConfiguration();
        uint256 oldAllocation = sink.exitBudget() + sink.residualDue();
        pendingFees = 0;
        sink.collectExitFee{value: amount}();
        if (sink.exitBudget() + sink.residualDue() != oldAllocation + amount) revert TransferMismatch();
        _checkReserve();
        emit FeesForwarded(feeCollector, amount);
    }
}
