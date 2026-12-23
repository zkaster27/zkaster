// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {TestVaultV3} from "./TestVaultV3.sol";
import {TestDollar} from "./TestDollar.sol";

/// @notice Dedicated BNB Smart Chain testnet ERC-20 reserve using the existing V3 proof and settlement paths.
/// @dev A zero pair creates a new faucet. Otherwise the deployer pins one token and its runtime.
/// The app independently requires the exact reviewed chain, deployment, token and runtime pair.
/// An arbitrary third-party deployment does not establish a listing.
contract TestTokenVaultV3 is TestVaultV3 {
    constructor(address token, bytes32 runtimeHash) TestVaultV3(address(0)) {
        if (block.chainid != 97) revert UnsupportedChain();
        if (token == address(0)) {
            if (runtimeHash != bytes32(0)) revert UnsupportedAsset();
            // TestVaultV3 creates the verifier first. The faucet is always CREATE nonce 2.
            asset = address(new TestDollar());
        } else {
            if (token.code.length == 0 || token.codehash != runtimeHash) revert UnsupportedAsset();
            // Listing requires a direct, fixed-balance ERC-20 that returns bool on transfers.
            if (TestDollar(token).decimals() > 18 || TestDollar(token).balanceOf(address(this)) != 0) {
                revert UnsupportedAsset();
            }
            asset = token;
        }
    }
}
