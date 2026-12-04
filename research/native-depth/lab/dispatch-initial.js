const assert = require("node:assert/strict");
const {Dictionary} = require("@ton/core");
const r = require("@ton/tasm").runtime;
module.exports = function dispatch(original) {
  // Restrict this experiment to the exact Acton 1.2.1 dictionary dispatcher.
  assert.equal(original.bits.toString(),"FF00F4A413F4BCF2C80B");
  assert.equal(original.refs.length,1);
  const methods=original.refs[0].beginParse().loadDictDirect(Dictionary.Keys.Int(19),{parse:s=>s.asCell()});
  assert.deepEqual(methods.keys().sort((x,y)=>x-y),[-1,0]);
  const ext=methods.get(-1), body=r.decompileCell(ext);
  assert(r.compileCell(body).equals(ext));
  while (body.at(-1)?.$==="PSEUDO_PUSHREF" && body.at(-1).arg0.$==="Instructions") {
    body.push(...body.pop().arg0.instructions);
  }
  return r.compileCell([r.DUP(),r.INC(),r.IFJMPREF(r.util.rawCode(original.beginParse())),r.DROP(),...body]);
};
