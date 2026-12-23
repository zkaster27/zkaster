// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {TestVaultTreeV3} from "./TestVaultTreeV3.sol";
import {PoseidonHash} from "./PoseidonHash.sol";
import {Groth16Verifier as VaultVerifier} from "./generated/Vault3Verifier.sol";
import {SandboxUSDC} from "./SandboxUSDC.sol";
import {FeeBurner} from "./FeeBurner.sol";
import {SandboxRevenueMarket} from "./SandboxRevenueMarket.sol";

/// Opt-in native V3 experiment. The proof binds the gross withdrawal and destination.
/// A fixed local 1% test fee is deducted before paying the recipient. Never on public chains.
contract SandboxFeeVault is TestVaultTreeV3 {
    error LocalOnly();
    error InvalidFlow();
    error InvalidProof();
    error PayoutFailed();
    error Reentrancy();
    error NoFees();

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event ExitPaid(uint256 gross, uint256 fee, uint256 net);

    uint256 public constant EXIT_BPS = 100;
    address public constant asset = address(0);
    VaultVerifier public verifier;
    uint256 public deployedBlock;
    FeeBurner public burner;
    SandboxRevenueMarket public market;
    uint256 public grossExits;
    uint256 public assessed;
    uint256 public pending;
    bool private locked;

    constructor(SandboxUSDC usdc) payable {
        if (block.chainid != 31337) revert LocalOnly();
        deployedBlock = block.number;
        verifier = new VaultVerifier();
        // Only the launcher's liquidity funds the mock conversion market.
        market = new SandboxRevenueMarket{value: msg.value}(usdc, msg.sender);
        burner =
            new FeeBurner(address(this), address(market), msg.sender, payable(msg.sender), market, market.poolKey());
        market.bind(burner);
    }

    modifier nonReentrant() {
        if (locked) revert Reentrancy();
        locked = true;
        _;
        locked = false;
    }

    /// The configured collector is the only fee destination. Settlement is independent
    /// of withdrawal, so a broken market, keeper or treasury never blocks a user exit.
    function forwardFees() external nonReentrant {
        uint256 value = pending;
        if (value == 0) revert NoFees();
        pending = 0;
        burner.collectExitFee{value: value}();
    }

    function transact(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[9] calldata s,
        bytes calldata changeData,
        bytes calldata recipientData
    ) external payable nonReentrant {
        _validate(s, changeData, recipientData);
        if (!verifier.verifyProof(a, b, c, s)) revert InvalidProof();
        if (s[7] != 0) {
            emit Deposited(msg.sender, s[7]);
        } else {
            _consume(s[1]);
            if (s[8] != 0) _consume(s[8]);
        }
        _append(s[2], changeData);
        _append(s[3], recipientData);
        if (s[4] != 0) {
            address payable recipient = payable(address(uint160(s[5])));
            uint256 fee = s[4] * EXIT_BPS / 10_000;
            uint256 net = s[4] - fee;
            grossExits += s[4];
            assessed += fee;
            pending += fee;
            (bool ok,) = recipient.call{value: net}("");
            if (!ok) revert PayoutFailed();
            emit Withdrawn(recipient, s[4]);
            emit ExitPaid(s[4], fee, net);
        }
    }

    function _validate(uint256[9] calldata s, bytes calldata changeData, bytes calldata recipientData) private view {
        if (msg.value != s[7] || s[7] > type(uint128).max) revert InvalidFlow();
        if (s[7] != 0) {
            if (s[0] != 0 || s[1] != 0 || s[2] != 0 || s[3] == 0 || s[4] != 0 || s[5] != 0 || s[8] != 0) {
                revert InvalidFlow();
            }
        } else {
            if (!knownRoot[s[0]] || s[1] == 0 || s[1] == s[8]) revert InvalidFlow();
            if (spent[s[1]] || (s[8] != 0 && spent[s[8]])) revert AlreadySpent();
            if (s[4] != 0) {
                if (s[3] != 0 || s[5] == 0 || s[5] > type(uint160).max || s[4] > type(uint128).max) {
                    revert InvalidFlow();
                }
                address recipient = address(uint160(s[5]));
                if (
                    recipient == address(this) || recipient == address(verifier) || recipient == address(burner)
                        || recipient == address(market)
                ) revert InvalidFlow();
            } else if (s[3] == 0 || s[5] != 0) {
                revert InvalidFlow();
            }
        }
        if (
            s[6]
                != uint256(keccak256(abi.encode(block.chainid, address(this), changeData, recipientData)))
                    % PoseidonHash.FIELD
        ) {
            revert InvalidFlow();
        }
    }

    struct Report {
        uint256 exits;
        uint256 fees;
        uint256 unforwarded;
        uint256 exitBudget;
        uint256 builderBudget;
        uint256 due;
        uint256 microUSDC;
        uint256 converted;
        uint256 fills;
        uint256 burned;
        uint256 supply;
        uint256 initialSupply;
    }

    function report() external view returns (Report memory r) {
        r.exits = grossExits;
        r.fees = assessed;
        r.unforwarded = pending;
        r.exitBudget = burner.exitBudget();
        r.builderBudget = burner.builderBudget();
        r.due = burner.residualDue();
        r.microUSDC = market.totalMicroUSDC();
        r.converted = market.totalConverted();
        r.fills = market.fillCount();
        r.burned = burner.totalBurned();
        r.supply = market.totalSupply();
        r.initialSupply = market.INITIAL_SUPPLY();
    }
}
