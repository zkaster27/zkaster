// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {FeeBurner, ILaunchRouter, ILaunchToken} from "./FeeBurner.sol";
import {SandboxUSDC} from "./SandboxUSDC.sol";

/// Local mock conversion, pool and burnable token. All prices and fills are fixtures.
/// Conversion liquidity comes from the deployer. No user deposits are accessible here.
contract SandboxRevenueMarket is ILaunchRouter, ILaunchToken {
    error InvalidSetup();
    error Unauthorized();
    error InvalidBatch();
    error InvalidQuote();
    error TransferMismatch();

    event BuilderConverted(bytes32 indexed claim, bytes32 indexed manifest, uint256 microUSDC, uint256 bnbWei);

    uint256 public constant INITIAL_SUPPLY = 1_000_000 ether;
    uint256 public totalSupply = INITIAL_SUPPLY;
    mapping(address => uint256) public balanceOf;
    mapping(bytes32 => bool) public credited;
    uint256 public totalMicroUSDC;
    uint256 public totalConverted;
    uint256 public fillCount;

    address private immutable vault;
    address public immutable operator;
    SandboxUSDC public immutable usdc;
    FeeBurner public burner;

    constructor(SandboxUSDC usdc_, address operator_) payable {
        if (
            block.chainid != 31337 || operator_ == address(0)
                || address(usdc_).codehash != keccak256(type(SandboxUSDC).runtimeCode)
        ) {
            revert InvalidSetup();
        }
        operator = operator_;
        vault = msg.sender;
        usdc = usdc_;
        balanceOf[address(this)] = INITIAL_SUPPLY;
    }

    function bind(FeeBurner burner_) external {
        if (
            msg.sender != vault || address(burner) != address(0) || burner_.builderSettler() != address(this)
                || address(burner_.token()) != address(this)
        ) revert InvalidSetup();
        burner = burner_;
    }

    /// Simulates a reconciled testnet builder claim. The operator attests each ID and fee.
    /// A failed conversion rolls back the claim, fill IDs and USDC transfer together.
    function convertBuilder(
        bytes32 claim,
        bytes32[] calldata fillIds,
        uint64[] calldata fees,
        uint256 minBnb,
        uint256 deadline
    ) external {
        if (msg.sender != operator) revert Unauthorized();
        if (
            claim == bytes32(0) || burner.settled(claim) || fillIds.length == 0 || fillIds.length > 64
                || fillIds.length != fees.length
        ) {
            revert InvalidBatch();
        }
        uint256 amount;
        for (uint256 i; i < fillIds.length; ++i) {
            bytes32 id = fillIds[i];
            if (id == bytes32(0) || fees[i] == 0 || credited[id]) revert InvalidBatch();
            credited[id] = true;
            amount += fees[i];
        }
        // One local BNB costs 50 mock USDC, each USDC has six decimal places.
        uint256 bnb = amount * 1e12 / 50;
        if (
            minBnb == 0 || bnb < minBnb || bnb > address(this).balance || deadline < block.timestamp
                || deadline > block.timestamp + 5 minutes
        ) revert InvalidQuote();

        uint256 before = usdc.balanceOf(address(this));
        uint256 paid = usdc.balanceOf(operator);
        if (
            !usdc.transferFrom(operator, address(this), amount) || usdc.balanceOf(address(this)) != before + amount
                || usdc.balanceOf(operator) + amount != paid
        ) revert TransferMismatch();
        totalMicroUSDC += amount;
        totalConverted += bnb;
        fillCount += fillIds.length;
        burner.settleBuilder{value: bnb}(claim);
        emit BuilderConverted(claim, keccak256(abi.encode(fillIds, fees)), amount, bnb);
    }

    function poolKey() public view returns (PoolKey memory) {
        return PoolKey(address(0), address(this), 0x800000, 60, address(this));
    }

    function poolId() public view returns (bytes32) {
        return keccak256(abi.encode(poolKey()));
    }

    function hook() external view returns (address) {
        return address(this);
    }

    function swapExactIn(SwapExactIn calldata swap) external payable returns (uint256 out) {
        if (msg.sender != address(burner) || swap.recipient != msg.sender) revert Unauthorized();
        // One local BNB buys five mock STEALTH. No external routing or real liquidity.
        out = msg.value * 5;
        if (
            msg.value != swap.amountIn || !swap.zeroForOne || swap.deadline < block.timestamp || swap.minAmountOut == 0
                || out < swap.minAmountOut || keccak256(abi.encode(swap.key)) != poolId()
        ) {
            revert InvalidQuote();
        }
        balanceOf[address(this)] -= out;
        balanceOf[msg.sender] += out;
    }

    function burn(uint256 amount) external {
        if (msg.sender != address(burner)) revert Unauthorized();
        balanceOf[msg.sender] -= amount;
        totalSupply -= amount;
    }
}
