import "@stdlib/exotic-cells"

@pure fun networkId(): int asm "GLOBALID"
@pure fun levelMask(c: cell): int asm "CLEVELMASK"
@pure fun indexedRef(s: slice, i: int): cell asm "PLDREFVAR"

fun ordinary(c: cell): slice {
    val (s, exotic) = c.beginParseSpecial();
    assert (!exotic) throw 102;
    return s;
}

// A VM-validated type-3 cell commits to its child's level-0 hash and depth.
fun member(proof: cell, header: bits264, index: int): cell {
    var (s, exotic) = proof.beginParseSpecial();
    assert (exotic) throw 103;
    assert (s.loadBits(264).bitsEqual(header as slice)) throw 103;
    var c = s.loadRef();
    assert (levelMask(c) <= 1) throw 104;
    c = indexedRef(ordinary(c), index >> 8);
    c = indexedRef(ordinary(c), (index >> 6) & 3);
    c = indexedRef(ordinary(c), (index >> 4) & 3);
    c = indexedRef(ordinary(c), (index >> 2) & 3);
    c = indexedRef(ordinary(c), index & 3);
    return c;
}

struct State { header: bits264; seqno: uint32 }
// The sender and the TVM construct the same domain-separated digest.
fun checkedRequest(c: cell, state: State): uint256 {
    var r = ordinary(c);
    // Exact 96 bits and no refs also imply level zero for an ordinary request.
    assert (r.loadUint(32) == state.seqno) throw 107;
    assert (state.seqno < 1008) throw 107;
    assert (r.loadUint(32) > blockchain.now()) throw 107;
    r.skipBits(32); r.assertEnd();
    return beginCell().storeInt(networkId(),32)
        .storeAddress(contract.getAddress()).storeRef(c).hash();
}
