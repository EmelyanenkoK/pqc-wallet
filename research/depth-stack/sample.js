const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fixture = require("../accept-policy/fixture");

async function main() {
  const dir = path.resolve(process.argv[2]);
  const measured = JSON.parse(fs.readFileSync(path.join(dir,"optimized-linked","results.json")));
  const expected = measured.rows.find(r=>r.name==="hit").threshold;
  const f = fixture(dir,64,3,true,false);
  assert.equal(f.code.hash().toString("hex"), measured.codeHash);
  const keys = [0,1,2,3,15,16,17,18,62,63,64,65,128,1007];
  const chain = await f.chainAt(10000);
  const initial = new Map();
  let tests = 0;
  for (const key of keys) {
    const block = Math.floor(key/64);
    for (const base of new Set([block, Math.max(0,block-1)])) {
      if (!initial.has(base)) {
        const next = base<15 ? f.header(f.blocks[base+1]) : f.zero;
        const seeded = await f.chainAt(10000, f.data(0,0,base,next));
        initial.set(base,seeded.snapshot());
      }
      for (let nonce=1;nonce<=3;nonce++) {
        await chain.loadFrom(initial.get(base));
        const msg = f.signed(0,key,{nonce,until:f.now+60+key});
        const [tx] = (await chain.sendMessage(msg)).transactions;
        assert.equal(tx.description.computePhase.exitCode,0);
        const m = /execute ACCEPT\nchanging gas limit to (\d+)\ngas remaining: (\d+)/.exec(tx.vmLogs);
        assert.equal(Number(m[1])-Number(m[2]), expected);
        tests++;
      }
    }
  }
  console.log(JSON.stringify({profile:measured.policy,credit:10000,threshold:expected,tests}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
