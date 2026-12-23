// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {TestVaultV3} from "../src/TestVaultV3.sol";
import {SandboxUSDC} from "../src/SandboxUSDC.sol";
import {PoseidonHash} from "../src/PoseidonHash.sol";

interface IVaultV3Vm {
    function chainId(uint256 id) external;
    function expectRevert(bytes4 selector) external;
    function prank(address who) external;
}

contract TestVaultV3Test {
    IVaultV3Vm private constant VM = IVaultV3Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function testRefusesProductionDeployments() public {
        VM.chainId(56);
        VM.expectRevert(TestVaultV3.UnsupportedChain.selector);
        new TestVaultV3(address(0));
        VM.expectRevert(SandboxUSDC.LocalOnly.selector);
        new SandboxUSDC();
    }

    function testTestnetOnlyAllowsNative() public {
        SandboxUSDC token = new SandboxUSDC();
        VM.chainId(97);
        VM.expectRevert(TestVaultV3.UnsupportedAsset.selector);
        new TestVaultV3(address(token));
        VM.expectRevert(SandboxUSDC.LocalOnly.selector);
        new SandboxUSDC();
        TestVaultV3 deployed = new TestVaultV3(address(0));
        require(deployed.asset() == address(0) && address(deployed.verifier()).code.length > 0);
    }

    function testLocalTokenIsPinnedToCompiledRuntime() public {
        VM.expectRevert(TestVaultV3.UnsupportedAsset.selector);
        new TestVaultV3(address(this));
        VM.expectRevert(TestVaultV3.UnsupportedAsset.selector);
        new TestVaultV3(address(1));
        SandboxUSDC token = new SandboxUSDC();
        TestVaultV3 deployed = new TestVaultV3(address(token));
        require(deployed.asset() == address(token) && token.decimals() == 6);
        require(token.totalSupply() == 1_000_000e6 && token.balanceOf(address(this)) == token.totalSupply());
    }

    function testNoUnapprovedOrExcessTransfers() public {
        SandboxUSDC token = new SandboxUSDC();
        address spender = address(0x123);
        token.approve(spender, 5e6);
        VM.expectRevert(SandboxUSDC.InsufficientAllowance.selector);
        VM.prank(spender);
        token.transferFrom(address(this), spender, 5e6 + 1);
        VM.prank(spender);
        token.transferFrom(address(this), spender, 4e6);
        require(token.balanceOf(spender) == 4e6);
        require(token.allowance(address(this), spender) == 1e6);
        token.approve(spender, 0);
        VM.expectRevert(SandboxUSDC.InsufficientAllowance.selector);
        VM.prank(spender);
        token.transferFrom(address(this), spender, 1);
        VM.expectRevert(SandboxUSDC.InvalidAddress.selector);
        token.transfer(address(token), 1);
        VM.expectRevert(SandboxUSDC.InvalidAddress.selector);
        token.transfer(address(0), 1);
    }

    function testInvalidDepositShapeAndValue() public {
        TestVaultV3 vault = new TestVaultV3(address(0));
        uint256[2] memory a;
        uint256[2][2] memory b;
        uint256[9] memory s;
        bytes memory data = new bytes(136);
        s[3] = 123;
        s[7] = 2;
        s[6] = uint256(keccak256(abi.encode(block.chainid, address(vault), bytes(""), data))) % PoseidonHash.FIELD;
        VM.expectRevert(TestVaultV3.InvalidFlow.selector);
        vault.transact{value: 1}(a, b, a, s, "", data);
        s[8] = 42;
        VM.expectRevert(TestVaultV3.InvalidFlow.selector);
        vault.transact{value: 2}(a, b, a, s, "", data);
        s[8] = 0;
        VM.expectRevert(TestVaultV3.InvalidProof.selector);
        vault.transact{value: 2}(a, b, a, s, "", data);
        s[7] = 0;
        s[1] = 12;
        s[0] = 99;
        VM.expectRevert(TestVaultV3.UnknownRoot.selector);
        vault.transact(a, b, a, s, "", data);
        require(address(vault).balance == 0 && vault.nextIndex() == 0 && vault.nullifierCount() == 0);
    }

    function testTokenVaultNoNativeDebitOrMovementWithoutProof() public {
        SandboxUSDC token = new SandboxUSDC();
        TestVaultV3 vault = new TestVaultV3(address(token));
        uint256[2] memory a;
        uint256[2][2] memory b;
        uint256[9] memory s;
        bytes memory data = new bytes(136);
        token.approve(address(vault), 50e6);
        s[3] = 99;
        s[7] = 50e6;
        s[6] = uint256(keccak256(abi.encode(block.chainid, address(vault), bytes(""), data))) % PoseidonHash.FIELD;
        VM.expectRevert(TestVaultV3.InvalidFlow.selector);
        vault.transact{value: 1}(a, b, a, s, "", data);
        VM.expectRevert(TestVaultV3.InvalidProof.selector);
        vault.transact(a, b, a, s, "", data);
        require(token.allowance(address(this), address(vault)) == 50e6);
        require(token.balanceOf(address(vault)) == 0 && address(vault).balance == 0);
    }
}
