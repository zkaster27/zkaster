// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {TestTokenVaultV3} from "../src/TestTokenVaultV3.sol";
import {TestVaultV3} from "../src/TestVaultV3.sol";
import {TestDollar} from "../src/TestDollar.sol";

interface ITokenVaultVm {
    function chainId(uint256 id) external;
    function expectRevert(bytes4 selector) external;
    function prank(address who) external;
}

contract TestTokenVaultV3Test {
    ITokenVaultVm private constant VM = ITokenVaultVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function testBscTestnetOnly() public {
        VM.expectRevert(TestVaultV3.UnsupportedChain.selector);
        new TestTokenVaultV3(address(0), bytes32(0));
        VM.chainId(56);
        VM.expectRevert(TestVaultV3.UnsupportedChain.selector);
        new TestTokenVaultV3(address(0), bytes32(0));
        VM.expectRevert(TestDollar.TestnetOnly.selector);
        new TestDollar();
    }

    function testContractPinsRuntimeAndToken() public {
        VM.chainId(97);
        TestDollar token = new TestDollar();
        bytes32 pin = address(token).codehash;
        VM.expectRevert(TestVaultV3.UnsupportedAsset.selector);
        new TestTokenVaultV3(address(0), pin);
        VM.expectRevert(TestVaultV3.UnsupportedAsset.selector);
        new TestTokenVaultV3(address(token), bytes32(0));
        VM.expectRevert(TestVaultV3.UnsupportedAsset.selector);
        new TestTokenVaultV3(address(1234), bytes32(0));
        TestTokenVaultV3 vault = new TestTokenVaultV3(address(token), pin);
        require(vault.asset() == address(token));
        require(address(vault.verifier()).code.length != 0);
        require(vault.nextIndex() == 0 && vault.nullifierCount() == 0);
    }

    function testFaucetCreatesDistinctReserves() public {
        VM.chainId(97);
        TestTokenVaultV3 a = new TestTokenVaultV3(address(0), bytes32(0));
        TestTokenVaultV3 b = new TestTokenVaultV3(address(0), bytes32(0));
        require(a.asset() != b.asset() && address(a.verifier()) != address(b.verifier()));
        require(a.asset().codehash == keccak256(type(TestDollar).runtimeCode));
        TestDollar token = TestDollar(a.asset());
        token.claim();
        require(token.totalSupply() == 1_000e6 && token.balanceOf(address(this)) == 1_000e6);
        require(TestDollar(b.asset()).totalSupply() == 0);
        VM.expectRevert(TestDollar.AlreadyClaimed.selector);
        token.claim();
        address bob = address(0xB0B);
        VM.prank(bob);
        token.claim();
        require(token.totalSupply() == 2_000e6 && token.balanceOf(bob) == 1_000e6);
    }

    function testAllowanceAndBadRecipient() public {
        VM.chainId(97);
        TestDollar token = new TestDollar();
        address spender = address(1234);
        token.claim();
        token.approve(spender, 1e6);
        VM.expectRevert(TestDollar.InsufficientAllowance.selector);
        VM.prank(spender);
        token.transferFrom(address(this), spender, 1e6 + 1);
        VM.prank(spender);
        token.transferFrom(address(this), spender, 1e6);
        require(token.balanceOf(spender) == 1e6 && token.allowance(address(this), spender) == 0);
        VM.expectRevert(TestDollar.InvalidAddress.selector);
        token.transfer(address(0), 1);
        VM.expectRevert(TestDollar.InvalidAddress.selector);
        token.transfer(address(token), 1);
    }
}
