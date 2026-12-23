// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

/// @dev Fixed-supply, six-decimal browser test asset. Local Anvil only.
contract StealthFixtureAsset {
    string public constant name = "Stealth Local Test Dollar";
    string public constant symbol = "TESTUSD";
    uint8 public constant decimals = 6;
    uint256 public constant totalSupply = 1_000_000 * 10 ** decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 amount);
    event Approval(address indexed owner, address indexed spender, uint256 amount);

    constructor() {
        require(block.chainid == 31337, "Local fixture only");
        balanceOf[msg.sender] = totalSupply;
        emit Transfer(address(0), msg.sender, totalSupply);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        require(spender != address(0));
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address recipient, uint256 amount) external returns (bool) {
        _move(msg.sender, recipient, amount);
        return true;
    }

    function transferFrom(address from, address recipient, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _move(from, recipient, amount);
        return true;
    }

    function _move(address from, address recipient, uint256 amount) private {
        require(from != address(0) && recipient != address(0));
        balanceOf[from] -= amount;
        balanceOf[recipient] += amount;
        emit Transfer(from, recipient, amount);
    }
}
