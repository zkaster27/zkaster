pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/bitify.circom";
include "circomlib/circuits/comparators.circom";

// Test BNB only. The vault authenticates the root and context, consumes
// the nullifier, enforces distinct commitments and accounts for public BNB.
template Vault(depth) {
    signal input deposit;
    signal input balance;
    signal input secret;
    signal input inputSalt;
    signal input siblings[depth];
    signal input directions[depth];
    signal input amount;
    signal input recipientOwner;
    signal input recipientSalt;
    signal input changeSalt;
    signal input destination;
    signal input binding;

    signal output root;
    signal output nullifier;
    signal output changeCommitment;
    signal output recipientCommitment;
    signal output publicAmount;
    signal output publicRecipient;
    signal output context;
    signal output publicIn;

    // A deposit feeds its entire public amount to the recipient. A spend
    // opens one existing note and either pays a new note or a public address.
    deposit * (deposit - 1) === 0;
    signal change <== balance - amount;
    component balanceBits = Num2Bits(128);
    component amountBits = Num2Bits(128);
    component changeBits = Num2Bits(128);
    component addressBits = Num2Bits(160);
    balanceBits.in <== balance;
    amountBits.in <== amount;
    changeBits.in <== change;
    addressBits.in <== destination;
    component emptyAmount = IsZero();
    component emptyChange = IsZero();
    component privateOutput = IsZero();
    component emptyOwner = IsZero();
    component emptySecret = IsZero();
    emptyAmount.in <== amount;
    emptyChange.in <== change;
    privateOutput.in <== destination;
    emptyOwner.in <== recipientOwner;
    emptySecret.in <== secret;
    emptyAmount.out === 0;
    emptySecret.out === deposit;
    emptyOwner.out === 1 - privateOutput.out;
    deposit * change === 0;
    deposit * destination === 0;
    publicAmount <== amount * (1 - privateOutput.out);
    publicRecipient <== destination;
    publicIn <== deposit * amount;

    // Binding is the field-reduced hash of the domain and both ciphertexts.
    // Its inverse constraint keeps it in the proof even after optimization.
    context <== binding;
    component emptyContext = IsZero();
    emptyContext.in <== context;
    emptyContext.out === 0;

    component owner = Poseidon(2);
    owner.inputs <== [5, secret];
    component note = Poseidon(4);
    note.inputs <== [1, balance, owner.out, inputSalt];
    component spent = Poseidon(3);
    spent.inputs <== [2, secret, note.out];
    nullifier <== (1 - deposit) * spent.out;

    signal path[depth + 1];
    signal left[depth];
    component branches[depth];
    path[0] <== note.out;
    for (var i = 0; i < depth; i++) {
        directions[i] * (directions[i] - 1) === 0;
        left[i] <== path[i] + directions[i] * (siblings[i] - path[i]);
        branches[i] = Poseidon(2);
        branches[i].inputs[0] <== left[i];
        branches[i].inputs[1] <== path[i] + siblings[i] - left[i];
        path[i+1] <== branches[i].out;
    }
    root <== (1 - deposit) * path[depth];

    component changeNote = Poseidon(4);
    changeNote.inputs <== [1, change, owner.out, changeSalt];
    changeCommitment <== (1 - emptyChange.out) * changeNote.out;
    component payment = Poseidon(4);
    payment.inputs <== [1, amount, recipientOwner, recipientSalt];
    recipientCommitment <== privateOutput.out * payment.out;
}

component main = Vault(8);
