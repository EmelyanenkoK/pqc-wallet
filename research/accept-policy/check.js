const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fixture = require("./fixture");
const { Address, beginCell, convertToMerkleProof } = require("@ton/core");

async function check(directory, radix, height, policy, linked) {
  const {data, blocks, header, zero, signed, fill, chainAt, state, address, genesis, code, now, blockSize} =
    fixture(directory, radix, height, linked, policy.endsWith("receipt-head"));
  const out = path.join(directory, linked ? "linked" : "acton");
  fs.mkdirSync(out, {recursive:true});
  const cached = policy.startsWith("cache-");
  const lateSerial = policy.includes("receipt");
  const lateExpiry = lateSerial || ["both", "expiry", "cache-expiry", "cache-both","receipt","cache-receipt"].includes(policy);
  const lateOrder = lateSerial || ["both", "order", "cache-both","receipt","cache-receipt"].includes(policy);
  const rows = [];
  async function send(chain, name, msg, expected) {
    const before = await state(chain);
    let tx, log, exit;
    try {
      [tx] = (await chain.sendMessage(msg)).transactions;
      log = tx.vmLogs;
      exit = tx.description.computePhase.exitCode;
    } catch (e) {
      if (typeof e.exitCode !== "number") throw e;
      log = e.vmLogs;
      exit = e.exitCode;
    }
    const after = await state(chain);
    const match = /execute ACCEPT\nchanging gas limit to (\d+)\ngas remaining: (\d+)/.exec(log);
    const threshold = match && Number(match[1]) - Number(match[2]);
    const accepted = Boolean(match);
    const changed = !after.equals(before);
    const gas = tx && Number(tx.description.computePhase.gasUsed);
    const fee = tx?.totalFees.coins.toString() ?? null;
    const cases = {ok:[0,true,true], paid:[111,true,true], no:[null,false,false],
                   internal:[0,false,true], internalSpent:[111,false,true], unused:[0,false,false]};
    const [status,admit,change] = cases[expected];
    if (status !== null) assert.equal(exit,status,name);
    else assert.notEqual(exit,0,name);
    assert.equal(accepted,admit,name); assert.equal(changed,change,name);
    if (admit || expected==="internalSpent") {
      assert(tx && !tx.description.aborted && tx.description.computePhase.success,name);
      assert.equal(tx.outMessagesCount,0,name);
    }
    if (expected==="no" && msg.constructor.name==="Cell") assert.equal(tx,undefined,name);
    if (policy==="receipt-commit" && expected==="paid") {
      const instructions=log.split("\n").filter(l=>l.startsWith("execute "));
      const accept=instructions.indexOf("execute ACCEPT"), commit=instructions.indexOf("execute COMMIT");
      assert(accept>=0 && commit>accept && instructions.indexOf("execute NOW")>commit,name);
    }
    fs.writeFileSync(path.join(out,name+".trace"),log);
    const row={name,exit,accepted,changed,threshold,gas,fee};
    rows.push(row);
    return row;
  }
  const bothSlots = data(0,0,0,header(blocks[1]));
  const index = Math.min(17, blockSize - 1);
  const spent = (seq,i,oldNext=zero,advance=false) =>
    data(seq,i+1,Math.floor(i/blockSize),advance?zero:oldNext,cached?zero:header(blocks[Math.floor(i/blockSize)]));
  const high = 20000, credit = 10000;
  for (const [label,i] of [["hit",index],["cross",blockSize]]) {
    const msg=signed(0,i);
    const measure=await chainAt(high,bothSlots);
    const row=await send(measure,label,msg,"ok");
    assert((await state(measure)).equals(spent(1,i,header(blocks[1]),label==="cross")));
    for(const c of new Set([credit,row.threshold,row.threshold-1])){
      const r=await send(await chainAt(c,bothSlots),label+"-"+c,msg,c<row.threshold?"no":"ok");
      if(c<row.threshold) assert.equal(r.exit,-14);
    }
  }
  const probeCredit = rows[0].threshold<=credit?credit:high;
  for(const [name,seq,opts,deferred] of [
    ["expired",0,{until:now},lateExpiry],["old-seq",0,{},lateOrder],["future-seq",2,{},lateOrder],["wrong-epoch",0,{epoch:8},lateSerial],
  ]){
    const firstSeq=name==="old-seq"?1:0;
    for(const [label,i] of [["hit",index],["cross",blockSize]]){
      const initial=data(firstSeq,0,0,header(blocks[1]));
      const ch=await chainAt(probeCredit,initial), msg=signed(seq,i,opts);
      const r=await send(ch,name+"-"+label,msg,deferred?"paid":"no");
      if(deferred){
        assert((await state(ch)).equals(spent(firstSeq,i,header(blocks[1]),label==="cross")));
        await send(ch,name+"-"+label+"-already-spent",msg,"no");
        const following=i+1, nextBlock=Math.floor(following/blockSize);
        if(label==="cross" && blockSize===1) await send(ch,name+"-fill-following",fill(nextBlock),"internal");
        await send(ch,name+"-"+label+"-following",signed(firstSeq,following),"ok");
        assert.equal((await state(ch)).beginParse().loadUintBig(64), (7n<<32n)+BigInt(firstSeq+1));
        assert(BigInt(r.fee)>0n);
      }
    }
  }
  for(const [name,opts] of [["checksum",{badChecksum:true}],["other-network",{network:-3}],
    ["wrong-wallet",{wallet:Address.parseRaw("0:"+"22".repeat(32))}],
    ["expired-bad-signature",{until:now,badChecksum:true}],
    ["wrong-proof-root",{proof:convertToMerkleProof(beginCell().endCell())}],["trailing-data",{extra:true}],["hidden-key",{hidden:true}]]){
    await send(await chainAt(probeCredit,bothSlots),name,signed(0,index,opts),"no");
  }
  await send(await chainAt(probeCredit,bothSlots),"one-second-left",signed(0,index,{until:now+1}),"ok");
  const empty=await chainAt(high,genesis);
  await send(empty,"empty-slot",signed(0,index),"no");
  await send(empty,"fill-0",fill(0),"internal");
  await send(empty,"fill-1",fill(1),"internal");
  assert((await state(empty)).equals(bothSlots));
  await send(empty,"use-after-fill",signed(0,index),"ok");
  await send(empty,"already-used-after-fill",signed(0,index),"no");
  await send(empty,"refill-used",fill(0),cached?"no":"unused");
  await send(empty,"use-prefilled-next",signed(1,blockSize),"ok");
  if (cached) {
    const last=await chainAt(high,data(0,1007,1007));
    await send(last,"deny-reserved-fill",fill(1008),"no");
    await send(last,"deny-reserved-far",fill(1009,{command:signed(0,1008)}),"no");
    await send(last,"last-valid",signed(0,1007),"ok");
    await send(last,"deny-used-last",fill(1007),"no");
  } else {
    const reservedBlock=Math.floor(1008/blockSize);
    const ch=await chainAt(high,data(0,1007,reservedBlock));
    await send(ch,"reserved",signed(0,1008),"no");
  }
  const farIndex=blockSize*2, farBlock=2;
  const far=await chainAt(high);
  await send(far,"internal-bad-signature",fill(farBlock,{command:signed(0,farIndex,{until:now,badChecksum:true})}),"no");
  const expiredFar=await chainAt(high);
  await send(expiredFar,"internal-expired",fill(farBlock,{command:signed(0,farIndex,{until:now})}),lateExpiry?"internalSpent":"no");
  if(lateExpiry) assert((await state(expiredFar)).equals(spent(0,farIndex)));
  await send(far,"internal-good",fill(farBlock,{command:signed(0,farIndex)}),"internal");
  assert((await state(far)).equals(spent(1,farIndex)));
  const result={radix,keys:blockSize,policy,linked,codeHash:code.hash().toString("hex"),rows};
  fs.writeFileSync(path.join(out,"results.json"),JSON.stringify(result,null,2));
  console.log(JSON.stringify({radix,keys:blockSize,policy,linked,hit:rows[0].threshold,
    cross:rows.find(r=>r.name==="cross").threshold,total:rows[0].gas,expired:rows.find(r=>r.name==="expired-hit")}));
}
const [directory,radix,height,policy,link] = process.argv.slice(2);
check(directory,+radix,+height,policy,link!=="raw").catch(e=>{console.error(e);process.exitCode=1;});
