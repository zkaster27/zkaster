pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/bitify.circom";
include "circomlib/circuits/comparators.circom";

// Local demonstration only. A real vault must authenticate roots, consume
// nullifiers once, and publish recipient-decryptable outputs atomically.
template Spend(depth) {
    signal input asset;
    signal input balance;
    signal input secret;
    signal input blinding;
    signal input siblings[depth];
    signal input directions[depth];
    signal input amount;
    signal input recipient;
    signal input salt;
    signal input changeSecret;
    signal input changeBlinding;

    signal output root;
    signal output nullifier;
    signal output changeCommitment;
    signal output paymentCommitment;

    // All three values fit in 128 bits, so subtraction cannot wrap.
    signal change <== balance - amount;
    component balanceBits = Num2Bits(128);
    component amountBits = Num2Bits(128);
    component changeBits = Num2Bits(128);
    balanceBits.in <== balance;
    amountBits.in <== amount;
    changeBits.in <== change;
    component amountZero = IsZero();
    amountZero.in <== amount;
    amountZero.out === 0;

    // The opening is required to spend. Separate domains identify stored
    // notes (1), nullifiers (2) and disclosed payments (3).
    component note = Poseidon(5);
    note.inputs <== [1, asset, balance, secret, blinding];
    component spent = Poseidon(3);
    spent.inputs <== [2, secret, note.out];
    nullifier <== spent.out;

    signal path[depth + 1];
    signal left[depth];
    component nodes[depth];
    path[0] <== note.out;
    for (var i = 0; i < depth; i++) {
        directions[i] * (directions[i] - 1) === 0;
        left[i] <== path[i] + directions[i] * (siblings[i] - path[i]);
        nodes[i] = Poseidon(2);
        nodes[i].inputs[0] <== left[i];
        nodes[i].inputs[1] <== path[i] + siblings[i] - left[i];
        path[i + 1] <== nodes[i].out;
    }
    root <== path[depth];

    component returned = Poseidon(5);
    returned.inputs <== [1, asset, change, changeSecret, changeBlinding];
    changeCommitment <== returned.out;
    component payment = Poseidon(5);
    payment.inputs <== [3, asset, amount, recipient, salt];
    paymentCommitment <== payment.out;
}

component main = Spend(4);
