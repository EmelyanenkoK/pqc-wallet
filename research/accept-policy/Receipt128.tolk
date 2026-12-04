import "@stdlib/exotic-cells"
import "@stdlib/gas-payments"
import "../native-depth/contracts/cache-signature"
import "../native-depth/contracts/common"

struct CacheState {
    // High 32 bits are epoch, low 32 bits are command seqno.
    serial: uint64
    floor: uint10
    base: uint4
    current: bits264
    next: bits264
    master: bits264
}

@pure
fun lowPair(n: int): int
    asm "2 MODPOW2#"

@pure
fun windowOffset(delta: int): int
    asm "1 UFITS"

fun noHeader(): bits264 {
    return beginCell().storeUint(0, 256).storeUint(0, 8).toSlice() as bits264;
}

@pure fun prefix(header: slice, full: slice): bool asm "SDPFX"

fun verifiedTree(proof: cell, header: bits264): cell {
    var (s, exotic) = proof.beginParseSpecial();
    assert (exotic) throw 103;
    // Stored headers use 3 or the impossible exotic tag 0.
    // The all-zero sentinel is never a valid MerkleProof header.
    assert (prefix(header as slice, s)) throw 103;
    val c = s.loadRef();
    assert (levelMask(c) <= 1) throw 104;
    return c;
}

@inline
fun authorize(body: slice, initial: cell, external: bool) {
    var st = initial.beginParse();
    val serial = st.loadUint(64);
    val floor = st.loadUint(10);
    val base = st.loadUint(4);
    val headers = st;                 // current, next, master in the authenticated contract state
    val payload = body.loadBits(138); // serial, key index, deadline, nonce
    var r = payload;
    val requestedSerial = r.loadUint(64);
    val key = r.loadUint(10);
    assert (key >= floor) throw 107;
    assert (key < 1008) throw 107;

    val digest = beginCell()
        .storeInt(networkId(), 32)
        .storeAddress(contract.getAddress())
        .storeSlice(payload)
        .hash();
    val block = key >> 6;
    val advance = windowOffset(block - base);
    val proof = body.loadRef();
    body.assertEnd();
    st.skipBits(264 * advance);
    val selected = st.loadBits(264);
    var c = verifiedTree(proof, selected as bits264);
    c = indexedRef(ordinary(c), lowPair(key >> 4));
    c = indexedRef(ordinary(c), lowPair(key >> 2));
    c = indexedRef(ordinary(c), lowPair(key));
    verifyChains(c, digest);
    if (external) {
        acceptExternalMessage();
    }
    var updated = beginCell().storeUint(key + 1, 10).storeUint(block, 4);
    if (advance != 0) {
        updated = updated.storeSlice(selected).storeSlice(noHeader() as slice).storeSlice(st);
    } else {
        updated = updated.storeSlice(headers);
    }
    // Commit the paid receipt with the old command serial and an empty action list.
    // Any later compute exception can leave the consumed key recorded.
    val tail = updated.toSlice();
    contract.setData(beginCell().storeUint(serial, 64).storeSlice(tail).endCell());
    commitContractDataAndActions();
    assert ((requestedSerial == serial) & (r.loadUint(32) > blockchain.now())) throw 111;
    contract.setData(beginCell().storeUint(serial + 1, 64).storeSlice(tail).endCell());
}

fun onExternalMessage(body: slice) {
    authorize(body, contract.getData(), true);
}

const OP_FILL = 0x43414348
const OP_FAR_COMMAND = 0x46415243

// A fill can populate either slot of the current window. Moving the window
// requires a valid OTS command. Both slots can start empty at deployment.
fun blockHeader(proof: cell, master: bits264, block: int): bits264 {
    var c = verifiedTree(proof, master);
    c = indexedRef(ordinary(c), block >> 2);
    c = indexedRef(ordinary(c), lowPair(block));
    return beginCell().storeUint(3, 8).storeUint(c.hashOfLevel(0), 256).toSlice() as bits264;
}

fun onInternalMessage(in: InMessage) {
    var body = in.body;
    if (body.isEmpty()) {
        return;
    }
    val op = body.loadUint(32);
    var state = CacheState.fromCell(contract.getData());
    assert (body.loadUint(32) == (state.serial >> 32)) throw 107;
    val block = body.loadUint(4);
    val proof = body.loadRef();
    if (op == OP_FILL) {
        body.assertEnd();
        val current = block == state.base;
        assert (current | (block == state.base + 1)) throw 109;
        val header = blockHeader(proof, state.master, block);
        val existing = current ? state.current : state.next;
        if ((header as slice).bitsEqual(existing as slice)) {
            return;
        }
        assert ((existing as slice).bitsEqual(noHeader() as slice)) throw 109;
        if (current) {
            state.current = header;
        } else {
            state.next = header;
        }
        contract.setData(state.toCell());
        return;
    }
    assert (op == OP_FAR_COMMAND) throw 110;
    assert (block > state.base + 1) throw 109;
    val command = ordinary(body.loadRef());
    body.assertEnd();
    state.base = block;
    state.current = blockHeader(proof, state.master, block);
    state.next = noHeader();
    // The proposed window is installed only after signature verification.
    authorize(command, state.toCell(), false);
}
