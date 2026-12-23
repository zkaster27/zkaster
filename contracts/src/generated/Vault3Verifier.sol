// SPDX-License-Identifier: GPL-3.0
/*
    Copyright 2021 0KIMS association.

    This file is generated with [snarkJS](https://github.com/iden3/snarkjs).

    snarkJS is a free software: you can redistribute it and/or modify it
    under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    snarkJS is distributed in the hope that it will be useful, but WITHOUT
    ANY WARRANTY; without even the implied warranty of MERCHANTABILITY
    or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public
    License for more details.

    You should have received a copy of the GNU General Public License
    along with snarkJS. If not, see <https://www.gnu.org/licenses/>.
*/

pragma solidity >=0.7.0 <0.9.0;

contract Groth16Verifier {
    // Scalar field size
    uint256 constant r    = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    // Base field size
    uint256 constant q   = 21888242871839275222246405745257275088696311157297823662689037894645226208583;

    // Verification Key data
    uint256 constant alphax  = 4009496658217664296147716036496259972885745549571666885595256493884473865274;
    uint256 constant alphay  = 18434675167446363766673496621194300576222501764001437304318140586148251090782;
    uint256 constant betax1  = 19754999986601396028957753874787203519230481250661445224334359721778346980009;
    uint256 constant betax2  = 8656000140608983795808656150587363041575785206698989372175965494472047042770;
    uint256 constant betay1  = 19443609730005225574932710708917477184197831564454988267466232130187280788459;
    uint256 constant betay2  = 17855169736176554811975094369926011569447805540545644794404295643997699078269;
    uint256 constant gammax1 = 11559732032986387107991004021392285783925812861821192530917403151452391805634;
    uint256 constant gammax2 = 10857046999023057135944570762232829481370756359578518086990519993285655852781;
    uint256 constant gammay1 = 4082367875863433681332203403145435568316851327593401208105741076214120093531;
    uint256 constant gammay2 = 8495653923123431417604973247489272438418190587263600148770280649306958101930;
    uint256 constant deltax1 = 785218017755314724034627374040126730158550277595422080840091097167629676827;
    uint256 constant deltax2 = 8209198926549980995043319019763675265359916487995970414632397868339150019252;
    uint256 constant deltay1 = 21121952380801469949549799404140845117976217091770539187178446098528048024692;
    uint256 constant deltay2 = 18350299035241441403568881559673800928228130353792590694851654483103792471085;

    
    uint256 constant IC0x = 10490590513163205459196582284636384221878443551435018908233730028919802210299;
    uint256 constant IC0y = 17671414990635464812334226998587421770606115986361693456696106982678295772444;
    
    uint256 constant IC1x = 16563722947234203121970144903668909851669506285257240389710177520277502376458;
    uint256 constant IC1y = 1743569628794679114619613379001314296723658138428996409947345266281464875127;
    
    uint256 constant IC2x = 17999023882517019433820457118538761503471905199464677756814429054249421103758;
    uint256 constant IC2y = 3403598799251162453653157706768545166667353267649963230121343095525048846574;
    
    uint256 constant IC3x = 9562538069356741905416907624481837814443706165461114453573218978511290888825;
    uint256 constant IC3y = 18605009937893572910667230865548721637768460114947184015044477524725381338851;
    
    uint256 constant IC4x = 8588583233681370971653585921656707357753778505342914690587709970037376693199;
    uint256 constant IC4y = 16081825510751700596402285802701481690137494026609952504663547892537302999067;
    
    uint256 constant IC5x = 21187090446036866770697064941076888493563142597773707625550256100343402777646;
    uint256 constant IC5y = 9567416005519853387755823200712597582721630284533845807238636108070364361414;
    
    uint256 constant IC6x = 4962961152764672147848815442201275991451712484583649542411645540262868892624;
    uint256 constant IC6y = 15562867478478542731899674496556614292382416619861506839985323251009986039225;
    
    uint256 constant IC7x = 13130626441303378659526874363694425886823313627343818548356625247988151239300;
    uint256 constant IC7y = 857268723737035170114714362581478262671615312311147791124974043073056041746;
    
    uint256 constant IC8x = 16743383089442705244428024671548139975559076052450306055520280536439536764834;
    uint256 constant IC8y = 4295967733205621774628923521068223075392633530132259024203783267208492572174;
    
    uint256 constant IC9x = 11954376928157094229508294093049326873941223107295055565999240816920291706589;
    uint256 constant IC9y = 19457224047262168701462706135313250837325114189463598439005783339376580391734;
    
 
    // Memory data
    uint16 constant pVk = 0;
    uint16 constant pPairing = 128;

    uint16 constant pLastMem = 896;

    function verifyProof(uint[2] calldata _pA, uint[2][2] calldata _pB, uint[2] calldata _pC, uint[9] calldata _pubSignals) external view returns (bool) {
        assembly {
            function checkField(v) {
                if iszero(lt(v, r)) {
                    mstore(0, 0)
                    return(0, 0x20)
                }
            }
            
            // G1 function to multiply a G1 value(x,y) to value in an address
            function g1_mulAccC(pR, x, y, s) {
                let success
                let mIn := mload(0x40)
                mstore(mIn, x)
                mstore(add(mIn, 32), y)
                mstore(add(mIn, 64), s)

                success := staticcall(sub(gas(), 2000), 7, mIn, 96, mIn, 64)

                if iszero(success) {
                    mstore(0, 0)
                    return(0, 0x20)
                }

                mstore(add(mIn, 64), mload(pR))
                mstore(add(mIn, 96), mload(add(pR, 32)))

                success := staticcall(sub(gas(), 2000), 6, mIn, 128, pR, 64)

                if iszero(success) {
                    mstore(0, 0)
                    return(0, 0x20)
                }
            }

            function checkPairing(pA, pB, pC, pubSignals, pMem) -> isOk {
                let _pPairing := add(pMem, pPairing)
                let _pVk := add(pMem, pVk)

                mstore(_pVk, IC0x)
                mstore(add(_pVk, 32), IC0y)

                // Compute the linear combination vk_x
                
                g1_mulAccC(_pVk, IC1x, IC1y, calldataload(add(pubSignals, 0)))
                
                g1_mulAccC(_pVk, IC2x, IC2y, calldataload(add(pubSignals, 32)))
                
                g1_mulAccC(_pVk, IC3x, IC3y, calldataload(add(pubSignals, 64)))
                
                g1_mulAccC(_pVk, IC4x, IC4y, calldataload(add(pubSignals, 96)))
                
                g1_mulAccC(_pVk, IC5x, IC5y, calldataload(add(pubSignals, 128)))
                
                g1_mulAccC(_pVk, IC6x, IC6y, calldataload(add(pubSignals, 160)))
                
                g1_mulAccC(_pVk, IC7x, IC7y, calldataload(add(pubSignals, 192)))
                
                g1_mulAccC(_pVk, IC8x, IC8y, calldataload(add(pubSignals, 224)))
                
                g1_mulAccC(_pVk, IC9x, IC9y, calldataload(add(pubSignals, 256)))
                

                // -A
                mstore(_pPairing, calldataload(pA))
                mstore(add(_pPairing, 32), mod(sub(q, calldataload(add(pA, 32))), q))

                // B
                //
                // NOTE ON G2 ORDERING.  `_pB` is expected to ALREADY be in
                // EIP-197 order, i.e. [x_im, x_re, y_im, y_re], and is passed
                // through unchanged here.  The verification-key constants
                // above (betax1/betax2/...) are likewise emitted im-first.
                //
                // The swap therefore happens on the CALLER side, not in this
                // contract.  `snarkjs zkey export soliditycalldata` performs
                // it for you (see src/groth16_exportsoliditycalldata.js).  If
                // you build calldata by hand from a proof.json, you must swap
                // each G2 coordinate pair yourself:
                //
                //     B = [[pi_b[0][1], pi_b[0][0]],
                //          [pi_b[1][1], pi_b[1][0]]]
                //
                // Passing proof.json's natural order straight through yields
                // an off-curve point; the pairing precompile then fails and
                // verifyProof returns false for an otherwise valid proof.
                mstore(add(_pPairing, 64), calldataload(pB))
                mstore(add(_pPairing, 96), calldataload(add(pB, 32)))
                mstore(add(_pPairing, 128), calldataload(add(pB, 64)))
                mstore(add(_pPairing, 160), calldataload(add(pB, 96)))

                // alpha1
                mstore(add(_pPairing, 192), alphax)
                mstore(add(_pPairing, 224), alphay)

                // beta2
                mstore(add(_pPairing, 256), betax1)
                mstore(add(_pPairing, 288), betax2)
                mstore(add(_pPairing, 320), betay1)
                mstore(add(_pPairing, 352), betay2)

                // vk_x
                mstore(add(_pPairing, 384), mload(add(pMem, pVk)))
                mstore(add(_pPairing, 416), mload(add(pMem, add(pVk, 32))))


                // gamma2
                mstore(add(_pPairing, 448), gammax1)
                mstore(add(_pPairing, 480), gammax2)
                mstore(add(_pPairing, 512), gammay1)
                mstore(add(_pPairing, 544), gammay2)

                // C
                mstore(add(_pPairing, 576), calldataload(pC))
                mstore(add(_pPairing, 608), calldataload(add(pC, 32)))

                // delta2
                mstore(add(_pPairing, 640), deltax1)
                mstore(add(_pPairing, 672), deltax2)
                mstore(add(_pPairing, 704), deltay1)
                mstore(add(_pPairing, 736), deltay2)


                let success := staticcall(sub(gas(), 2000), 8, _pPairing, 768, _pPairing, 0x20)

                isOk := and(success, mload(_pPairing))
            }

            let pMem := mload(0x40)
            mstore(0x40, add(pMem, pLastMem))

            // Validate that all evaluations ∈ F
            
            checkField(calldataload(add(_pubSignals, 0)))
            
            checkField(calldataload(add(_pubSignals, 32)))
            
            checkField(calldataload(add(_pubSignals, 64)))
            
            checkField(calldataload(add(_pubSignals, 96)))
            
            checkField(calldataload(add(_pubSignals, 128)))
            
            checkField(calldataload(add(_pubSignals, 160)))
            
            checkField(calldataload(add(_pubSignals, 192)))
            
            checkField(calldataload(add(_pubSignals, 224)))
            
            checkField(calldataload(add(_pubSignals, 256)))
            

            // Validate all evaluations
            let isValid := checkPairing(_pA, _pB, _pC, _pubSignals, pMem)

            mstore(0, isValid)
             return(0, 0x20)
         }
     }
 }
