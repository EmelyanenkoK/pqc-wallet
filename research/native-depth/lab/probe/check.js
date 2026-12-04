const assert = require("node:assert/strict");
const fs = require("node:fs");
const { beginCell, Cell, convertToMerkleProof, contractAddress, toNano } = require("@ton/core");
const { Blockchain, createShardAccount } = require("@ton/sandbox");
const { prune } = require("../../../../vectors");

async function main() {
  const code = Cell.fromBase64(JSON.parse(fs.readFileSync("build/Probe.json")).code_boc64);
  const empty = beginCell().endCell();
  const address = contractAddress(0, { code, data: empty });
  const config = Cell.fromBoc(fs.readFileSync("../../config-109640925.boc"))[0];
  const chain = await Blockchain.create({config});
  await chain.setShardAccount(address, createShardAccount({address, code, data:empty, balance:toNano("1")}));
  function group(next) {
    const b = beginCell().storeRef(empty).storeRef(empty).storeRef(empty);
    if (next) b.storeRef(next);
    return b.endCell();
  }
  const library = beginCell().storeUint(2,8).storeBuffer(empty.hash()).endCell({exotic:true});
  const update = beginCell().storeUint(4,8).storeBuffer(empty.hash()).storeBuffer(empty.hash())
    .storeUint(0,16).storeUint(0,16).storeRef(empty).storeRef(empty).endCell({exotic:true});
  for (const [label, tail] of Object.entries({ordinary:group(), pruned:prune(empty), library, proof:convertToMerkleProof(empty), update})) {
    let c = tail;
    for (let i=0;i<12;i++) c=group(c);
    // Feed the raw cell through a VM stack argument; no hash mismatch can mask the shape test.
    let result;
    try {
      result = (await chain.runGetMethod(address,"groupBits",[{type:"cell",cell:convertToMerkleProof(c)}])).stackReader.readNumber();
    } catch (e) {
      if (typeof e.exitCode !== "number") throw e;
      result = e.exitCode;
    }
    assert.equal(result,label==="ordinary"?273:9,label);
    console.log(label,result);
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
