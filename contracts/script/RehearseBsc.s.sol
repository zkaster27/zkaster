// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

interface RehearsalVault {
    error AlreadySpent();

    function verifier() external view returns (address);
    function root() external view returns (uint256);
    function readNotes(uint32, uint32) external view returns (uint256[] memory, bytes[] memory);
    function readNullifiers(uint32, uint32) external view returns (uint256[] memory);
}

/// @dev Constructor-only eth_call harness. The caller simulates its own balance.
/// Never broadcast this bytecode. The constructor returns ABI data instead of executable code.
contract RehearseBsc {
    constructor(bytes memory initCode, bytes[5] memory actions, address payee, address change) payable {
        require(block.chainid == 97 && msg.value == 0.0008 ether, "Wrong rehearsal settings");
        address target;
        assembly ("memory-safe") {
            target := create(0, add(initCode, 32), mload(initCode))
        }
        require(target != address(0), "Vault creation failed");
        uint256 beforePayee = payee.balance;
        uint256 beforeChange = change.balance;
        _execute(target, actions[0], 0.0004 ether);
        _execute(target, actions[1], 0.0004 ether);
        require(target.balance == msg.value, "Deposit mismatch");
        _execute(target, actions[2], 0);
        require(target.balance == msg.value, "Unexpected payment outflow");
        (bool success, bytes memory reason) = target.call(actions[2]);
        require(!success && bytes4(reason) == RehearsalVault.AlreadySpent.selector, "Replay check failed");
        _execute(target, actions[3], 0);
        require(payee.balance == beforePayee + 0.0006 ether, "Payee payout mismatch");
        _execute(target, actions[4], 0);
        require(change.balance == beforeChange + 0.0002 ether && target.balance == 0, "Reserve mismatch");
        _report(RehearsalVault(target));
    }

    function _execute(address target, bytes memory action, uint256 value) private {
        (bool success, bytes memory reason) = target.call{value: value}(action);
        if (!success) {
            assembly ("memory-safe") {
                revert(add(reason, 32), mload(reason))
            }
        }
    }

    function _report(RehearsalVault vault) private view {
        (uint256[] memory commitments, bytes[] memory notes) = vault.readNotes(0, 5);
        bytes memory result = abi.encode(
            address(vault),
            address(vault).codehash,
            vault.verifier().codehash,
            vault.root(),
            commitments,
            notes,
            vault.readNullifiers(0, 5)
        );
        assembly ("memory-safe") {
            return(add(result, 32), mload(result))
        }
    }
}
