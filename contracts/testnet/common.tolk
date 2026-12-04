import "@stdlib/exotic-cells"

@pure fun networkId(): int asm "GLOBALID"
@pure fun levelMask(c: cell): int asm "CLEVELMASK"
@pure fun indexedRef(s: slice, i: int): cell asm "PLDREFVAR"

fun ordinary(c: cell): slice {
    val (s, exotic) = c.beginParseSpecial();
    assert (!exotic) throw 102;
    return s;
}
