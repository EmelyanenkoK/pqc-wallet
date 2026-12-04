import "@stdlib/exotic-cells"
import "../../contracts/cache-signature"

get fun groupBits(group: cell): int {
    var (s, _) = group.beginParseSpecial();
    return depthBytes(s.loadRef()).remainingBitsCount();
}

fun onInternalMessage() {}
