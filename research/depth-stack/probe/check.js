const assert = require("node:assert/strict");
const fs = require("node:fs");
const {createHash} = require("node:crypto");
const {Cell, beginCell, contractAddress, convertToMerkleProof, toNano} = require("@ton/core");
const {Blockchain, createShardAccount} = require("@ton/sandbox");
const {prune} = require("../../../vectors");

async function main() {
  const config = Cell.fromBoc(fs.readFileSync("../../../config-109640925.boc"))[0];
  const code = Cell.fromBase64(JSON.parse(fs.readFileSync("build/Probe.json")).code_boc64);
  const empty = beginCell().endCell(), address = contractAddress(0,{code,data:empty});
  const chain = await Blockchain.create({config});
  await chain.setShardAccount(address,createShardAccount({address,code,data:empty,balance:toNano("1")}));
  const tips = [empty];
  for(let i=1;i<=64;i++) tips.push(beginCell().storeRef(tips[i-1]).endCell());
  function tree(values, replaceAt, replacement) {
    let next;
    for(let i=14;i>=0;i--) {
      const group = beginCell();
      for(const depth of values.slice(i*3,i*3+3)) group.storeRef(tips[depth]);
      if(next) group.storeRef(next);
      next = i===replaceAt ? replacement : group.endCell();
    }
    return [{type:"cell",cell:convertToMerkleProof(next)}];
  }
  async function checked(values) {
    const result = await chain.runGetMethod(address,"packed",tree(values));
    const s = result.stackReader.readCell().beginParse();
    assert.equal(s.remainingBits,270);
    assert.deepEqual(Array.from({length:45},()=>s.loadUint(6)),values);
    s.endParse();
  }
  for(let i=0;i<45;i++) {
    const values=Array(45).fill(0); values[i]=63;
    await checked(values);
  }
  await checked(Array.from({length:45},(_,i)=>i));
  await checked(Array.from({length:45},(_,i)=>63-i));
  const digits = digest => {
    const data=Array.from({length:43},(_,i)=>Number(digest>>BigInt(6*(42-i)) & 63n));
    const sum=data.reduce((a,d)=>a+63-d,0);
    return [...data, sum>>6,sum&63].map(d=>63-d);
  };
  const max=(1n<<256n)-1n;
  const digests=[0n,max,1n,1n<<255n];
  for(let i=0;i<64;i++)
    digests.push(BigInt("0x"+createHash("sha256").update(String(i)).digest("hex")));
  for(const d of digests) {
    const result=await chain.runGetMethod(address,"checkDigits",[...tree(digits(d)),{type:"int",value:d}]);
    assert(result.stackReader.readBoolean());
  }
  const d=digests.at(-1);
  for(let i=0;i<45;i++){
    const values=digits(d); values[i]^=1;
    await assert.rejects(chain.runGetMethod(address,"checkDigits",[...tree(values),{type:"int",value:d}]),
      e=>e.exitCode===108);
  }
  const library=beginCell().storeUint(2,8).storeBuffer(empty.hash()).endCell({exotic:true});
  const update=beginCell().storeUint(4,8).storeBuffer(empty.hash()).storeBuffer(empty.hash())
    .storeUint(0,32).storeRef(empty).storeRef(empty).endCell({exotic:true});
  for(const g of [0,7,14]) for(const exotic of [prune(empty),library,convertToMerkleProof(empty),update])
    await assert.rejects(chain.runGetMethod(address,"packed",tree(Array(45).fill(0),g,exotic)),e=>e.exitCode===9);
  for(const i of [0,14,15,29,30,44]){
    const values=Array(45).fill(0); values[i]=64;
    await assert.rejects(chain.runGetMethod(address,"packed",tree(values)),e=>e.exitCode===5);
  }
  console.log("Passed 47 packing vectors, 68 checksum vectors, 45 single-digit mismatches, 12 exotic-group cases and 6 out-of-range depths.");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
