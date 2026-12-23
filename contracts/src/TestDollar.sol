// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

/// @notice BNB Smart Chain testnet faucet token. No value, backing, admin or redemption.
contract TestDollar {
    error TestnetOnly();
    error AlreadyClaimed();
    error InvalidAddress();
    error InsufficientBalance();
    error InsufficientAllowance();

    string public constant name = "Stealth Test Dollar";
    string public constant symbol = "tUSD";
    uint8 public constant decimals = 6;
    uint256 public constant CLAIM_AMOUNT = 1_000e6;
    uint256 public totalSupply;

    mapping(address => bool) public claimed;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor() {
        if (block.chainid != 97) revert TestnetOnly();
    }

    function claim() external {
        if (claimed[msg.sender]) revert AlreadyClaimed();
        claimed[msg.sender] = true;
        totalSupply += CLAIM_AMOUNT;
        balanceOf[msg.sender] += CLAIM_AMOUNT;
        emit Transfer(address(0), msg.sender, CLAIM_AMOUNT);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        if (spender == address(0)) revert InvalidAddress();
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 limit = allowance[from][msg.sender];
        if (amount > limit) revert InsufficientAllowance();
        allowance[from][msg.sender] = limit - amount;
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) private {
        if (from == address(0) || to == address(0) || to == address(this)) revert InvalidAddress();
        if (amount > balanceOf[from]) revert InsufficientBalance();
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
