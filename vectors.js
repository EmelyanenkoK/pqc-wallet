const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { beginCell, convertToMerkleProof } = require("@ton/core");
const hash = (...parts) =>
  crypto.createHash("sha256").update(Buffer.concat(parts)).digest();
const word = (n) =>
  Buffer.from(BigInt(n).toString(16).padStart(64, "0"), "hex");
const seed = (label) => hash(Buffer.from("PUBLIC BENCH FIXTURE / " + label));
function prune(c) {
  return beginCell()
    .storeUint(1, 8)
    .storeUint(1, 8)
    .storeBuffer(c.hash(0))
    .storeUint(c.depth(0), 16)
    .endCell({ exotic: true });
}
function list(values, refs) {
  let next;
  for (let i = 3 * Math.floor((values.length - 1) / 3); i >= 0; i -= 3) {
    const b = beginCell();
    for (const x of values.slice(i, i + 3))
      refs ? b.storeRef(x) : b.storeBuffer(x);
    if (next) b.storeRef(next);
    next = b.endCell();
  }
  return next;
}
function tree(leaf, index) {
  // All unexercised sibling subtrees are deterministic opaque fixture commitments.
  let c = leaf;
  for (let level = 0; level < 5; level++) {
    const pos = (index >> (2 * level)) & 3,
      b = beginCell();
    for (let j = 0; j < 4; j++)
      b.storeRef(
        j === pos
          ? c
          : prune(
              beginCell()
                .storeBuffer(seed("sibling/" + level + "/" + j))
                .endCell(),
            ),
      );
    c = b.endCell();
  }
  return c;
}
function digits(hashBytes, bits) {
  const n = Math.ceil(256 / bits),
    max = (1 << bits) - 1;
  const h = BigInt("0x" + hashBytes.toString("hex"));
  const at = (x, p) => Number((x >> BigInt(p * bits)) & BigInt(max));
  const data = Array.from({ length: n }, (_, i) => at(h, n - i - 1));
  const sum = BigInt(data.reduce((s, d) => s + max - d, 0));
  const m = Math.floor(Math.log(n * max) / Math.log(max + 1)) + 1;
  return [...data, ...Array.from({ length: m }, (_, i) => at(sum, m - i - 1))];
}
function key(profile, index, namespace, wrapTree = tree, deriveSecret = seed) {
  const native = profile !== "Wots16",
    w = Number(profile.match(/\d+/)[0]);
  const bits = Math.log2(w),
    length = digits(Buffer.alloc(32), bits).length;
  const chains = Array.from({ length }, (_, i) => {
    const secret = deriveSecret([namespace, profile, index, i].join("/"));
    const xs = [native ? beginCell().storeBuffer(secret).endCell() : secret];
    for (let j = 0; j < w - 1; j++) {
      if (native) xs.push(beginCell().storeRef(xs[j]).endCell());
      else {
        const addr = Buffer.alloc(32);
        addr.writeUInt32BE(index, 16);
        addr.writeUInt32BE(i, 20);
        addr.writeUInt32BE(j, 24);
        const k = hash(word(3), word(0), addr);
        addr.writeUInt32BE(1, 28);
        const mask = hash(word(3), word(0), addr);
        xs.push(
          hash(word(0), k, Buffer.from(xs[j].map((v, n) => v ^ mask[n]))),
        );
      }
    }
    return xs;
  });
  const full = wrapTree(
    list(
      chains.map((c) => c[w - 1]),
      native,
    ),
    index,
  );
  const root = full.hash(0);
  function witness(digest, corruptChecksum = false) {
    const ds = digits(digest, bits);
    if (corruptChecksum) ds[ds.length - 1] ^= 1;
    if (!native)
      return [
        convertToMerkleProof(full),
        list(
          chains.map((c, i) => c[ds[i]]),
          false,
        ),
      ];
    const ends = chains.map((c, i) => {
      let v = prune(c[ds[i]]);
      for (let j = ds[i]; j < w - 1; j++) v = beginCell().storeRef(v).endCell();
      assert(v.hash(0).equals(c[w - 1].hash(0)));
      assert.equal(v.depth(), w - 1 - ds[i]);
      return v;
    });
    const partial = wrapTree(list(ends, true), index);
    assert(root.equals(partial.hash(0)));
    return [convertToMerkleProof(partial)];
  }
  return { root, witness, commitment: full };
}
module.exports = { key, prune };
