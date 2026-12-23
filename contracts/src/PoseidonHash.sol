// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {PoseidonConstants as C} from "./generated/PoseidonConstants.sol";

/// @dev Circomlib Poseidon with two inputs. 4 full rounds, 57 partial rounds, 4 full rounds.
library PoseidonHash {
    uint256 internal constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    function pow5(uint256 n) private pure returns (uint256) {
        uint256 square = mulmod(n, n, FIELD);
        return mulmod(mulmod(square, square, FIELD), n, FIELD);
    }

    function hash(uint256 x, uint256 y) internal pure returns (uint256 z) {
        bytes memory rounds = C.ROUNDS;
        for (uint256 i; i < 65; ++i) {
            // The 195 constants are three 32-byte big-endian field elements per round.
            assembly ("memory-safe") {
                let ptr := add(add(rounds, 32), mul(i, 96))
                z := addmod(z, mload(ptr), FIELD)
                x := addmod(x, mload(add(ptr, 32)), FIELD)
                y := addmod(y, mload(add(ptr, 64)), FIELD)
            }
            z = pow5(z);
            if (i < 4 || i >= 61) {
                x = pow5(x);
                y = pow5(y);
            }
            (z, x, y) =
            (mix(z, x, y, C.M00, C.M01, C.M02), mix(z, x, y, C.M10, C.M11, C.M12), mix(z, x, y, C.M20, C.M21, C.M22));
        }
    }

    function mix(uint256 z, uint256 x, uint256 y, uint256 a, uint256 b, uint256 c) private pure returns (uint256) {
        return addmod(addmod(mulmod(z, a, FIELD), mulmod(x, b, FIELD), FIELD), mulmod(y, c, FIELD), FIELD);
    }
}
