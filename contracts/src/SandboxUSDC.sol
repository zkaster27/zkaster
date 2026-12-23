// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

/// @notice A fixed-supply, six-decimal ERC-20 fixture. Never a real stablecoin.
/// @dev No owner, hooks, fees, administrative powers or mint function.
contract SandboxUSDC {
    error LocalOnly();
    error InvalidAddress();
    error InsufficientBalance();
    error InsufficientAllowance();

    string public constant name = "Sandbox USDC";
    string public constant symbol = "USDC";
    uint8 public constant decimals = 6;
    uint256 public constant totalSupply = 1_000_000 * 10 ** uint256(decimals);

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor() {
        if (block.chainid != 31337) revert LocalOnly();
        balanceOf[msg.sender] = totalSupply;
        emit Transfer(address(0), msg.sender, totalSupply);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        if (spender == address(0)) revert InvalidAddress();
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 limit = allowance[from][msg.sender];
        if (amount > limit) revert InsufficientAllowance();
        if (limit != type(uint256).max) allowance[from][msg.sender] = limit - amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        if (from == address(0) || to == address(0) || to == address(this)) revert InvalidAddress();
        if (amount > balanceOf[from]) revert InsufficientBalance();
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
