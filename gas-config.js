const fs = require("node:fs");
const assert = require("node:assert/strict");
const { Cell, Dictionary, beginCell } = require("@ton/core");
const config = Cell.fromBoc(fs.readFileSync("config-109640925.boc"))[0];
function limits(credit, limit) {
  const d = config
    .beginParse()
    .loadDictDirect(Dictionary.Keys.Int(32), Dictionary.Values.Cell());
  const s = d.get(21).beginParse();
  assert.equal(s.loadUint(8), 0xd1);
  const flat = s.loadBits(128);
  assert.equal(s.loadUint(8), 0xde);
  const price = s.loadUintBig(64),
    normal = s.loadUint(64),
    special = s.loadUint(64),
    orig = s.loadUint(64);
  assert.equal(orig, 10000);
  if (credit === orig && limit === normal) return config;
  d.set(
    21,
    beginCell()
      .storeUint(0xd1, 8)
      .storeBits(flat)
      .storeUint(0xde, 8)
      .storeUint(price, 64)
      .storeUint(limit, 64)
      .storeUint(special, 64)
      .storeUint(credit, 64)
      .storeSlice(s)
      .endCell(),
  );
  return beginCell().storeDictDirect(d).endCell();
}
module.exports = { limits };
