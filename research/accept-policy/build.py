"""Generate isolated policy experiments from the measured native-depth verifier."""
from pathlib import Path
import argparse
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "native-depth"


def replace_once(text, old, new):
    assert text.count(old) == 1, old
    return text.replace(old, new)


def build(out, radix, height, policy):
    path = out / f"w{radix}-h{height}-{policy}"
    path.mkdir(parents=True, exist_ok=True)
    contracts = path / "contracts"
    shutil.copytree(BASE / "contracts", contracts, dirs_exist_ok=True)
    shutil.copy(BASE / "Acton.toml", path)
    src = (contracts / "Cached128.tolk").read_text()
    bits = 10 - 2 * height
    for old, new in [
        ("base: uint4", f"base: uint{bits}"), ("st.loadUint(4)", f"st.loadUint({bits})"),
        ("key >> 6", f"key >> {2*height}"), ("storeUint(block, 4)", f"storeUint(block, {bits})"),
        ("body.loadUint(4)", f"body.loadUint({bits})"),
    ]:
        src = replace_once(src, old, new)
    start = src.index("    c = indexedRef")
    end = src.index("    verifyChains", start)
    steps = [f"lowPair(key >> {n})" if n else "lowPair(key)" for n in reversed(range(0, 2*height, 2))]
    src = src[:start] + "".join(f"    c = indexedRef(ordinary(c), {step});\n" for step in steps) + src[end:]
    start = src.index("    c = indexedRef", src.index("fun blockHeader"))
    end = src.index("    return beginCell", start)
    steps = [f"block >> {bits-2}"] + [f"lowPair(block >> {n})" if n else "lowPair(block)" for n in reversed(range(0, bits-2, 2))]
    src = src[:start] + "".join(f"    c = indexedRef(ordinary(c), {step});\n" for step in steps) + src[end:]
    if radix == 64:
        sig = (contracts / "cache-signature.tolk").read_text()
        mask = sum(63 << (6*j) for j in range(0,43,2)) & ((1<<256)-1)
        sig = sig.replace("6 PUSHINT", "7 PUSHINT").replace("7 STUR", "6 STUR")
        a, b = sig.index("    // Alternating"), sig.index("    assert (expected")
        sig = sig[:a] + f"""    val lanes = {mask};
    val sum = 48 + ((x & lanes) + ((x >> 6) & lanes)) % 4095;
    val expected = beginCell().storeUint(3, 2).storeUint(x, 256).storeUint(4095 - sum, 12).toSlice();
""" + sig[b:]
        (contracts / "cache-signature.tolk").write_text(sig)

    expiry = "    assert (r.loadUint(32) > blockchain.now()) throw 107;"
    order = "    assert (r.loadUint(64) == serial) throw 107;"
    conditions = []
    late_order = policy in ("order", "both", "cache-both")
    late_serial = "receipt" in policy
    late_expiry = late_serial or policy in ("expiry", "both", "cache-expiry", "cache-both", "receipt", "cache-receipt")
    if late_serial:
        src = replace_once(src, order, "    val requestedSerial = r.loadUint(64);")
        conditions.append("requestedSerial == serial")
    if late_order:
        src = replace_once(src, order, """    assert (r.loadUint(32) == (serial >> 32)) throw 107;
    val requestedSeq = r.loadUint(32);""")
        conditions.append("requestedSeq == (serial & 0xffffffff)")
    if late_expiry:
        src = replace_once(src, expiry, "")
        conditions.append("r.loadUint(32) > blockchain.now()")
    if conditions:
        anchor = "    var updated = beginCell().storeUint(serial + 1, 64)"
        src = replace_once(src, anchor, "    val valid = " + " & ".join(f"({c})" for c in conditions) +
                ";\n    var updated = beginCell().storeUint(valid ? serial + 1 : serial, 64)")
        anchor = "    contract.setData(updated.endCell());"
        src = replace_once(src, anchor, anchor + """
    if (!valid) {
        // Preserve the spent OTS key and empty action list on an authenticated external refusal.
        // An authenticated internally funded command uses the same consumption rule.
        commitContractDataAndActions();
        throw 111;
    }""")
    if policy == "receipt-commit":
        start = src.index("    val valid = ")
        end = src.index("    if (advance != 0)", start)
        predicate = src[start:src.index(";", start)].split(" = ", 1)[1]
        src = src[:start] + f"    var updated = beginCell().storeUint(key + 1, 10).storeUint(block, {bits});\n" + src[end:]
        start = src.index("    contract.setData(updated.endCell());")
        end = src.index("\n}\n",start)
        src = src[:start] + f"""    val tail = updated.toSlice();
    contract.setData(beginCell().storeUint(serial, 64).storeSlice(tail).endCell());
    commitContractDataAndActions();
    assert ({predicate}) throw 111;
    contract.setData(beginCell().storeUint(serial + 1, 64).storeSlice(tail).endCell());""" + src[end:]
    if policy.endswith(("receipt-lazy", "receipt-head")):
        head = policy.endswith("receipt-head")
        src = replace_once(src, "    var r = payload;\n    val requestedSerial = r.loadUint(64);\n    val key = r.loadUint(10);",
                           "    val key = payload.preloadUint(10);" if head else
                           "    var keySlice = payload;\n    keySlice.skipBits(64);\n    val key = keySlice.preloadUint(10);")
        src = replace_once(src, "    val valid = (requestedSerial == serial)",
                           "    var r = payload;\n" + ("    r.skipBits(10);\n" if head else "") +
                           "    val requestedSerial = r.loadUint(64);\n" + ("" if head else "    r.skipBits(10);\n") +
                           "    val valid = (requestedSerial == serial)")
    if policy.endswith("receipt-word"):
        anchor = "    val payload = body.loadBits(138);"
        a, b = src.index(anchor), src.index("    val key = r.loadUint(10);")
        src = src[:a] + """    val word = body.loadUint(138);
    val key = (word >> 64) & 1023;
""" + src[b+len("    val key = r.loadUint(10);\n"):]
        src = replace_once(src, ".storeSlice(payload)", ".storeUint(word, 138)")
        src = replace_once(src, "(requestedSerial == serial) & (r.loadUint(32) > blockchain.now())",
                           "((word >> 74) == serial) & (((word >> 32) & 0xffffffff) > blockchain.now())")
    if policy.startswith("cache-"):
        assert height == 0
        src = replace_once(src, "    assert (key >= floor) throw 107;\n    assert (key < 1008) throw 107;", "")
        src = replace_once(src, "updated.storeSlice(selected).storeSlice(noHeader() as slice).storeSlice(st)",
                           "updated.storeSlice(noHeader() as slice).storeSlice(noHeader() as slice).storeSlice(st)")
        src = replace_once(src, "updated.storeSlice(headers)", "updated.storeSlice(noHeader() as slice).storeSlice(st)")
        anchor = "    val proof = body.loadRef();\n    if (op == OP_FILL)"
        src = replace_once(src, anchor, """    assert (block >= state.floor) throw 107;
    assert (block < 1008) throw 107;
""" + anchor)
    (contracts / "Cached128.tolk").write_text(src)
    subprocess.run(["acton", "build"], cwd=path, check=True, stdout=subprocess.DEVNULL)
    return path


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("out", type=Path)
    cli.add_argument("radix", type=int, choices=[64,128])
    cli.add_argument("height", type=int, choices=[0,1,2,3])
    cli.add_argument("policy", choices=["strict","expiry","order","both","cache-strict","cache-expiry","cache-both","receipt","cache-receipt","receipt-word","cache-receipt-word","receipt-head","receipt-lazy","cache-receipt-head","receipt-commit"])
    args = cli.parse_args()
    print(build(args.out, args.radix, args.height, args.policy))
