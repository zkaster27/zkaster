pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/bitify.circom";
include "circomlib/circuits/comparators.circom";

// The nullifier depends only on the key and note, so position, input slot
// and later changes to the tree cannot create a fresh spend of the same note.
template OpenNote(depth) {
    signal input secret;
    signal input owner;
    signal input balance;
    signal input salt;
    signal input siblings[depth];
    signal input directions[depth];
    signal output nullifier;
    signal output root;

    component balanceBits = Num2Bits(128);
    balanceBits.in <== balance;
    component note = Poseidon(4);
    note.inputs <== [1, balance, owner, salt];
    component emptyLeaf = IsZero();
    emptyLeaf.in <== note.out;
    emptyLeaf.out === 0;
    component spent = Poseidon(3);
    spent.inputs <== [2, secret, note.out];
    nullifier <== spent.out;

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
    root <== path[depth];
}

// Single-asset test vault. The contract checks its own domain, ciphertext
// hash, accepted roots, spent nullifiers and exact public asset movements.
template Vault(depth) {
    signal input deposit;
    signal input balance;
    signal input balance2;
    signal input secret;
    signal input inputSalt;
    signal input inputSalt2;
    signal input siblings[depth];
    signal input siblings2[depth];
    signal input directions[depth];
    signal input directions2[depth];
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
    signal output nullifier2;

    // The second input is absent exactly when its balance is zero.
    deposit * (deposit - 1) === 0;
    component emptyBalance = IsZero();
    component emptySecond = IsZero();
    emptyBalance.in <== balance;
    emptyBalance.out === 0;
    emptySecond.in <== balance2;
    signal second <== 1 - emptySecond.out;
    deposit * second === 0;
    component emptySecret = IsZero();
    emptySecret.in <== secret;
    emptySecret.out === deposit;

    // Each input and output is 128 bits, so their sums cannot wrap the field.
    signal change <== balance + balance2 - amount;
    component amountBits = Num2Bits(128);
    component changeBits = Num2Bits(128);
    component addressBits = Num2Bits(160);
    amountBits.in <== amount;
    changeBits.in <== change;
    addressBits.in <== destination;
    component emptyAmount = IsZero();
    component emptyChange = IsZero();
    component privateOutput = IsZero();
    component emptyOwner = IsZero();
    emptyAmount.in <== amount;
    emptyChange.in <== change;
    privateOutput.in <== destination;
    emptyOwner.in <== recipientOwner;
    emptyAmount.out === 0;
    emptyOwner.out === 1 - privateOutput.out;
    deposit * change === 0;
    deposit * destination === 0;
    publicAmount <== amount * (1 - privateOutput.out);
    publicRecipient <== destination;
    publicIn <== deposit * amount;

    context <== binding;
    component emptyContext = IsZero();
    emptyContext.in <== context;
    emptyContext.out === 0;

    component owner = Poseidon(2);
    owner.inputs <== [5, secret];
    component a = OpenNote(depth);
    component b = OpenNote(depth);
    a.secret <== secret;
    a.owner <== owner.out;
    a.balance <== balance;
    a.salt <== inputSalt;
    a.siblings <== siblings;
    a.directions <== directions;
    b.secret <== secret;
    b.owner <== owner.out;
    b.balance <== balance2;
    b.salt <== inputSalt2;
    b.siblings <== siblings2;
    b.directions <== directions2;

    root <== (1 - deposit) * a.root;
    (b.root - a.root) * second === 0;
    nullifier <== (1 - deposit) * a.nullifier;
    nullifier2 <== second * b.nullifier;
    component firstEmpty = IsZero();
    component secondEmpty = IsZero();
    component same = IsZero();
    firstEmpty.in <== nullifier;
    secondEmpty.in <== nullifier2;
    same.in <== nullifier - nullifier2;
    firstEmpty.out === deposit;
    secondEmpty.out === 1 - second;
    same.out === deposit;

    component changeNote = Poseidon(4);
    changeNote.inputs <== [1, change, owner.out, changeSalt];
    changeCommitment <== (1 - emptyChange.out) * changeNote.out;
    component payment = Poseidon(4);
    payment.inputs <== [1, amount, recipientOwner, recipientSalt];
    recipientCommitment <== privateOutput.out * payment.out;
}

component main = Vault(16);
