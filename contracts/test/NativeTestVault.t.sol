// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {NativeTestVault} from "../src/NativeTestVault.sol";

interface IVaultVm {
    function chainId(uint256 id) external;
    function expectRevert(bytes4 selector) external;
}

contract NativeTestVaultTest {
    IVaultVm private constant VM = IVaultVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function testRefusesMainnet() public {
        VM.chainId(56);
        VM.expectRevert(NativeTestVault.UnsupportedChain.selector);
        new NativeTestVault();
    }

    function testTestnetConstructorInLocalVm() public {
        VM.chainId(97);
        NativeTestVault vault = new NativeTestVault();
        require(address(vault.verifier()).code.length > 0 && vault.nextIndex() == 0);
    }

    function testCannotSetSyntheticRootOrDepositWithoutProof() public {
        NativeTestVault vault = new NativeTestVault();
        uint256[2] memory a;
        uint256[2][2] memory b;
        uint256[8] memory signals;
        signals[0] = 123;
        signals[1] = 987;
        signals[3] = 333;
        VM.expectRevert(NativeTestVault.UnknownRoot.selector);
        vault.transact(a, b, a, signals, "", hex"01");
        signals[0] = 0;
        signals[1] = 0;
        signals[7] = 1;
        VM.expectRevert(NativeTestVault.InvalidFlow.selector);
        vault.transact(a, b, a, signals, "", hex"01");
        VM.expectRevert(NativeTestVault.InvalidContext.selector);
        vault.transact{value: 1}(a, b, a, signals, "", hex"01");
        uint256 domain = uint256(keccak256(abi.encode(block.chainid, address(vault), bytes(""), bytes(hex"01"))));
        signals[6] = domain % 21888242871839275222246405745257275088548364400416034343698204186575808495617;
        VM.expectRevert(NativeTestVault.InvalidProof.selector);
        vault.transact{value: 1}(a, b, a, signals, "", hex"01");
        require(address(vault).balance == 0 && vault.nextIndex() == 0 && !vault.spent(987));
    }
}
