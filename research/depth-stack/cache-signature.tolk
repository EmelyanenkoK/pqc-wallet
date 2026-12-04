// w=64, 43 data and 2 checksum digits, in their original wire order.
// LDREF leaves the remaining slice above the extracted reference. Read three
// endpoints per raw group, then follow its fourth reference (except at the end).
// Requiring three references also excludes every currently supported exotic type.
// REVX puts endpoint 0 on top. At each packing iteration the stack starts with
// [builder, ref0, ..., ref14, ...] (top first). The descending swaps leave
// [depth0, ..., depth14, builder, ...]. BLKSWAP lifts the builder for 15 STUs.
// The depth is stored as six unsigned bits, preserving the original range check.
@pure
fun depthBytes(
    group: cell,
): slice asm """
    7 PUSHINT
    REPEAT:<{
        XCTOS DROP LDREF LDREF LDREF 0 PLDREFIDX
        XCTOS DROP LDREF LDREF LDREF 0 PLDREFIDX
    }>
    XCTOS DROP LDREF LDREF 0 PLDREFIDX

    45 PUSHINT 0 PUSHINT REVX
    NEWC
    3 PUSHINT
    REPEAT:<{
        s0 s15 XCHG CDEPTH
        s0 s14 XCHG CDEPTH
        s0 s13 XCHG CDEPTH
        s0 s12 XCHG CDEPTH
        s0 s11 XCHG CDEPTH
        s0 s10 XCHG CDEPTH
        s0 s9 XCHG CDEPTH
        s0 s8 XCHG CDEPTH
        s0 s7 XCHG CDEPTH
        s0 s6 XCHG CDEPTH
        s0 s5 XCHG CDEPTH
        s0 s4 XCHG CDEPTH
        s0 s3 XCHG CDEPTH
        s0 s2 XCHG CDEPTH
        s0 s1 XCHG CDEPTH
        1 15 BLKSWAP
        6 STU 6 STU 6 STU 6 STU 6 STU
        6 STU 6 STU 6 STU 6 STU 6 STU
        6 STU 6 STU 6 STU 6 STU 6 STU
    }>
    BTOS
"""

fun verifyChains(group: cell, digest: uint256) {
    val x = digest ^ 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff;
    var prefix = beginCell().storeUint(3, 2).storeUint(x, 256);
    // The mask selects alternating six-bit digits in the unsigned digest.
    val lanes = 108666422207327506474428155161999421216145677916985760098567886530503090892863;
    val laneSum = ((digest & lanes) + ((digest >> 6) & lanes)) % 4095;
    // Two checksum digits: 4095 - sum(63 - d) = 1386 + sum(d), for 43 data digits.
    val expected = prefix.storeUint(1386 + laneSum, 12).toSlice();
    val depths = depthBytes(group);
    assert (expected.bitsEqual(depths)) throw 108;
}
