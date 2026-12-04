const assert = require("node:assert/strict");
const { Dictionary } = require("@ton/core");
const r = require("@ton/tasm").runtime;

module.exports = function dispatch(original) {
  // Specialize only the exact root dispatcher emitted by this Acton build.
  assert.equal(original.bits.toString(), "FF00F4A413F4BCF2C80B");
  assert.equal(original.refs.length, 1);
  const methods = original.refs[0].beginParse().loadDictDirect(
    Dictionary.Keys.Int(19), { parse: slice => slice.asCell() },
  );
  assert.deepEqual(methods.keys().sort((x, y) => x - y), [-1, 0]);
  const external = methods.get(-1);
  const body = r.decompileCell(external);
  assert(r.compileCell(body).equals(external));

  // Repack implicit fall-through continuations. Explicit branches retain their targets.
  let tail = body.at(-1);
  while (tail?.$ === "PSEUDO_PUSHREF" && tail.arg0.$ === "Instructions") {
    body.pop();
    body.push(...tail.arg0.instructions);
    tail = body.at(-1);
  }
  return r.compileCell([
    r.SETCP(0), r.DUP(), r.EQINT(-1),
    r.IFNOTJMPREF(r.util.rawCode(original.beginParse())),
    r.DROP(), ...body,
  ]);
};
