import "@stdlib/gas-payments"
import "common"

// Loop stack invariant: depth-byte builder, current group. Each iteration
// appends three endpoint depths and advances to the fourth reference.
@pure
fun depthBytes(
    group: cell,
): slice asm """
    NEWC SWAP
    11 PUSHINT
    REPEAT:<{
        XCTOS 102 THROWIF TUCK
        0 PLDREFIDX CDEPTH 8 STUR
        OVER 1 PLDREFIDX CDEPTH 8 STUR
        OVER 2 PLDREFIDX CDEPTH 8 STUR
        SWAP 3 PLDREFIDX
    }>
    XCTOS 102 THROWIF 0 PLDREFIDX CDEPTH 8 STUR BTOS
"""

fun verifyChains(group: cell, digest: uint256) {
    var depths = depthBytes(group);
    val low = digest ^ 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff;
    val lanes = 0x00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff;
    // Pair the 32 bytes into sixteen base-65536 lanes (each sum <= 510).
    // Since 65536 = 1 mod 65535, one reduction yields their sum (<= 8160).
    val sum = ((low & lanes) + ((low >> 8) & lanes)) % 65535;
    assert (depths.loadUint(256) == low) throw 108;
    assert (depths.preloadUint(16) == 65535 - sum) throw 108;
}
