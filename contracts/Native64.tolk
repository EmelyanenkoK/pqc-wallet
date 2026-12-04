import "common"
import "@stdlib/gas-payments"

// Append three representation depths, preserving the grouping slice for traversal.
@pure fun triple(s: slice, b: builder): builder asm
    "OVER" "0 PLDREFIDX" "CDEPTH" "6 STUR"
    "OVER" "1 PLDREFIDX" "CDEPTH" "6 STUR"
    "SWAP" "2 PLDREFIDX" "CDEPTH" "6 STUR"

@pure fun packNext(b: builder, group: cell): (builder, cell) asm
    "XCTOS" "102 THROWIF"
    "SWAP"
    "OVER" "0 PLDREFIDX" "CDEPTH" "6 STUR"
    "OVER" "1 PLDREFIDX" "CDEPTH" "6 STUR"
    "OVER" "2 PLDREFIDX" "CDEPTH" "6 STUR"
    "SWAP" "3 PLDREFIDX"

fun onExternalMessage(body: slice) {
    var state = State.fromCell(contract.getData(), {assertEndAfterReading: false});
    val digest = checkedRequest(body.loadRef(), state);
    var group = member(body.loadRef(), state.header, state.seqno);
    body.assertEnd();
    var packed = beginCell();
    repeat (14) {
        (packed, group) = packNext(packed, group);
    }
    packed = triple(ordinary(group),packed);
    val topDepth = 63 - (digest >> 252);
    val low = (~digest) & ((1 << 252) - 1);
    // Each lane pair contributes to two base-w² numbers. Mod w²-1 sums the lanes.
    val lanes = 111338547343573264830356716354507603705067292947731311576401523084531855423;
    val sum = topDepth + (low & lanes) % 4095 + ((low >> 6) & lanes) % 4095;
    val expected = beginCell().storeUint(topDepth,6).storeUint(low,252)
        .storeUint(4095 - sum,12);
    assert (packed.hash() == expected.hash()) throw 108;
    acceptExternalMessage();
    state.seqno += 1;
    contract.setData(state.toCell());
}
fun onInternalMessage() {}
