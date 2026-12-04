import "common"
import "@stdlib/gas-payments"

// RFC 8391, SHA2-256, w=16. Public seed 32 zero bytes, layer and tree zero.
// ADRS = layer(32),tree(64),type=OTS(32),ots(32),chain(32),step(32),keyAndMask(32).
@pure fun shaBuilder(b: builder): uint256 asm "1 PUSHINT" "HASHEXT_SHA256"
fun hash3(prefix: int, key: uint256, input: uint256): uint256 {
    return shaBuilder(beginCell().storeUint(prefix,256).storeUint(key,256).storeUint(input,256));
}
fun chain(value: uint256, keyIndex: int, i: int, d: int): uint256 {
    var x = value;
    var j = d;
    repeat (15-d) {
        val adrs = (keyIndex << 96) | (i << 64) | (j << 32);
        val k = hash3(3, 0, adrs);
        val mask = hash3(3, 0, adrs + 1);
        x = hash3(0, k, x ^ mask);
        j += 1;
    }
    return x;
}
fun onExternalMessage(body: slice) {
    var state = State.fromCell(contract.getData(), {assertEndAfterReading: false});
    val digest = checkedRequest(body.loadRef(), state);
    var pk = ordinary(member(body.loadRef(), state.header, state.seqno));
    var sig = ordinary(body.loadRef());
    body.assertEnd();
    var sum = 0;
    var pos = 252;
    var i = 0;
    repeat (67) {
        if (i == 64) { pos = 8; }
        val digit = ((i < 64 ? digest as int : sum) >> pos) & 15;
        if (i < 64) { sum += 15-digit; }
        assert (chain(sig.loadUint(256),state.seqno,i,digit) == pk.loadUint(256)) throw 108;
        i += 1;
        pos -= 4;
        if (i % 3 == 0) {
            val p = pk.loadRef(); pk.assertEnd(); pk = ordinary(p);
            val s = sig.loadRef(); sig.assertEnd(); sig = ordinary(s);
        }
    }
    sig.assertEnd(); pk.assertEnd();
    acceptExternalMessage();
    state.seqno += 1;
    contract.setData(state.toCell());
}
fun onInternalMessage() {}
