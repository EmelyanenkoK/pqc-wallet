import "@stdlib/gas-payments"
import "common"

// Loop stack invariant: 7-bit depth builder, current group. Each iteration
// appends three endpoint depths and advances to the fourth reference.
// XCTOS parses raw. Every group below must supply reference #2. All four
// presently supported exotic cell types have at most two refs (indices 0 and 1).
@pure
fun depthBytes(
    group: cell,
): slice asm """
    NEWC SWAP
    6 PUSHINT
    REPEAT:<{
        XCTOS DROP TUCK
        0 PLDREFIDX CDEPTH 7 STUR
        OVER 1 PLDREFIDX CDEPTH 7 STUR
        OVER 2 PLDREFIDX CDEPTH 7 STUR
        SWAP 3 PLDREFIDX
        XCTOS DROP TUCK
        0 PLDREFIDX CDEPTH 7 STUR
        OVER 1 PLDREFIDX CDEPTH 7 STUR
        OVER 2 PLDREFIDX CDEPTH 7 STUR
        SWAP 3 PLDREFIDX
    }>
    XCTOS DROP TUCK
    0 PLDREFIDX CDEPTH 7 STUR
    OVER 1 PLDREFIDX CDEPTH 7 STUR
    SWAP 2 PLDREFIDX CDEPTH 7 STUR BTOS
"""

fun verifyChains(group: cell, digest: uint256) {
    var depths = depthBytes(group);
    val x = digest ^ 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff;
    // Alternating 7-bit digits; 2^14 is 1 modulo 16383. The leading 3
    // padding bits of the complemented digits add 112 to the first lane.
    val lanes = 108611184478412865474822396791094859304229985616608591075770291976414640980095;
    val sum = 112 + ((x & lanes) + ((x >> 7) & lanes)) % 16383;
    val expected = beginCell().storeUint(7, 3).storeUint(x, 256).storeUint(16383 - sum, 14).toSlice();
    assert (expected.bitsEqual(depths)) throw 108;
}
