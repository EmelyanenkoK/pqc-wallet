import "common"
import "@stdlib/gas-payments"

// Append three representation depths, preserving the grouping slice for traversal.
@pure fun triple(s: slice, b: builder): builder asm
    "OVER" "0 PLDREFIDX" "CDEPTH" "7 STUR"
    "OVER" "1 PLDREFIDX" "CDEPTH" "7 STUR"
    "SWAP" "2 PLDREFIDX" "CDEPTH" "7 STUR"

@pure fun packNext(b: builder, group: cell): (builder, cell) asm
    "XCTOS" "102 THROWIF"
    "SWAP"
    "OVER" "0 PLDREFIDX" "CDEPTH" "7 STUR"
    "OVER" "1 PLDREFIDX" "CDEPTH" "7 STUR"
    "OVER" "2 PLDREFIDX" "CDEPTH" "7 STUR"
    "SWAP" "3 PLDREFIDX"

fun onExternalMessage(body: slice) {
    var state = State.fromCell(contract.getData(), {assertEndAfterReading: false});
    val digest = checkedRequest(body.loadRef(), state);
    var group = member(body.loadRef(), state.header, state.seqno);
    body.assertEnd();
    var packed = beginCell();
    repeat (12) {
        (packed, group) = packNext(packed, group);
    }
    packed = triple(ordinary(group),packed);
    val topDepth = 127 - (digest >> 252);
    val low = (~digest) & ((1 << 252) - 1);
    // Each lane pair contributes to two base-w² numbers. Mod w²-1 sums the lanes.
    val lanes = 56100818428932265224598345449945691789374992570562288778806968996081942655;
    val sum = topDepth + (low & lanes) % 16383 + ((low >> 7) & lanes) % 16383;
    val expected = beginCell().storeUint(topDepth,7).storeUint(low,252)
        .storeUint(16383 - sum,14);
    assert (packed.hash() == expected.hash()) throw 108;
    acceptExternalMessage();
    state.seqno += 1;
    contract.setData(state.toCell());
}
fun onInternalMessage() {}
