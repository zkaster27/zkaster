// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {ILaunchRouter} from "../src/FeeBurner.sol";

/// @dev Distinct local contracts let the real accounting replay pin each address.
contract FeeFixtureIdentity {
    constructor() {
        require(block.chainid == 31337);
    }
}

contract FeeFixtureToken is FeeFixtureIdentity {
    event Transfer(address indexed from, address indexed to, uint256 value);

    address public immutable factory;
    address public immutable hook;
    address public immutable router;
    bytes32 public immutable poolId;
    mapping(address => uint256) public balanceOf;
    uint256 public totalSupply = 1_000_000 ether;

    constructor(address factory_, address hook_, address router_) {
        factory = factory_;
        hook = hook_;
        router = router_;
        poolId = keccak256(abi.encode(address(0), address(this), uint24(0x800000), int24(60), hook_));
        balanceOf[router_] = totalSupply;
        emit Transfer(address(0), router_, totalSupply);
    }

    function transfer(address to, uint256 value) external {
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
    }

    function burn(uint256 value) external {
        balanceOf[msg.sender] -= value;
        totalSupply -= value;
        emit Transfer(msg.sender, address(0), value);
    }
}

contract FeeFixtureRouter is FeeFixtureIdentity, ILaunchRouter {
    function swapExactIn(SwapExactIn calldata swap) external payable returns (uint256) {
        FeeFixtureToken token = FeeFixtureToken(swap.key.currency1);
        require(swap.zeroForOne && swap.recipient == msg.sender && swap.deadline >= block.timestamp);
        require(msg.value == swap.amountIn && token.poolId() == keccak256(abi.encode(swap.key)));
        uint256 out = msg.value * 7;
        require(out >= swap.minAmountOut);
        token.transfer(msg.sender, out);
        return out;
    }
}
