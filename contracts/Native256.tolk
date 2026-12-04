import "common"
import "@stdlib/gas-payments"

// Group shape is bound by the enrolled level-0 root. CTOS on a pruned
// grouping node fails. This fast path assumes honestly provisioned keys.
@pure fun packNext(b: builder, group: cell): (builder, cell) asm
    "CTOS"
    "SWAP"
    "OVER" "0 PLDREFIDX" "CDEPTH" "8 STUR"
    "OVER" "1 PLDREFIDX" "CDEPTH" "8 STUR"
    "OVER" "2 PLDREFIDX" "CDEPTH" "8 STUR"
    "SWAP" "3 PLDREFIDX"

fun onExternalMessage(body: slice) {
    var state = State.fromCell(contract.getData(), {assertEndAfterReading: false});
    val digest = checkedRequest(body.loadRef(), state);
    var group = member(body.loadRef(), state.header, state.seqno);
    body.assertEnd();
    var packed = beginCell();
    repeat (11) {
        (packed, group) = packNext(packed, group);
    }
    packed = packed.storeUint(group.beginParse().preloadRef().depth(),8);
    val low = digest ^ 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff;
    val lanes = 0x00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff;
    val sum = (low & lanes) % 65535 + ((low >> 8) & lanes) % 65535;
    val expected = beginCell().storeUint(low,256).storeUint(65535-sum,16);
    assert (packed.hash() == expected.hash()) throw 108;
    acceptExternalMessage();
    state.seqno += 1;
    contract.setData(state.toCell());
}
fun onInternalMessage() {}
