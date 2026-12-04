import "@stdlib/exotic-cells"
import "../cache-signature"

fun rootOf(proof: cell): cell {
    var (s, _) = proof.beginParseSpecial();
    return s.loadRef();
}
get fun packed(proof: cell): cell {
    return beginCell().storeSlice(depthBytes(rootOf(proof))).endCell();
}
get fun checkDigits(proof: cell, digest: uint256): bool {
    verifyChains(rootOf(proof), digest);
    return true;
}
fun onInternalMessage() {}
