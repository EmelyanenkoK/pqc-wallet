const fs = require("node:fs");
const assert = require("node:assert/strict");
const {
  Cell,
  Dictionary,
  beginCell,
  contractAddress,
  external,
  storeMessage,
  convertToMerkleProof,
  toNano,
} = require("@ton/core");
const { Blockchain, createShardAccount } = require("@ton/sandbox");
const { key, prune } = require("./vectors");
const { limits } = require("./gas-config");
const now = 1796390400;
function fixture(profile, index, sample) {
  const code = Cell.fromBase64(
    JSON.parse(fs.readFileSync("build/" + profile + ".json")).code_boc64,
  );
  const k = key(profile, index, sample);
  const data = beginCell()
    .storeUint(3, 8)
    .storeBuffer(k.root)
    .storeUint(index, 32)
    .endCell();
  const address = contractAddress(0, { code, data });
  const request = (nonce, until = now + 3600) =>
    beginCell()
      .storeUint(index, 32)
      .storeUint(until, 32)
      .storeUint(nonce, 32)
      .endCell();
  const req = request(sample);
  const digest = beginCell()
    .storeInt(-239, 32)
    .storeAddress(address)
    .storeRef(req)
    .endCell()
    .hash();
  const witness = k.witness(digest);
  // Prune exactly the authenticated key leaf, preserving the original root.
  function hideLeaf(node, depth) {
    if (depth === 5) return prune(node);
    const b = beginCell(),
      child = (index >> (8 - 2 * depth)) & 3;
    node.refs.forEach((v, i) =>
      b.storeRef(i === child ? hideLeaf(v, depth + 1) : v),
    );
    return b.endCell();
  }
  const hidden = convertToMerkleProof(hideLeaf(witness[0].refs[0], 0));
  assert(hidden.refs[0].hash(0).equals(k.root));
  const foreignDigest = beginCell()
    .storeInt(-3, 32)
    .storeAddress(address)
    .storeRef(req)
    .endCell()
    .hash();
  function boc(r, refs) {
    const b = beginCell().storeRef(r);
    refs.forEach((c) => b.storeRef(c));
    return beginCell()
      .store(storeMessage(external({ to: address, body: b.endCell() })))
      .endCell()
      .toBoc({ idx: false });
  }
  return {
    code,
    data,
    address,
    index,
    valid: boc(req, witness),
    altered: boc(request(sample + 1), witness),
    expired: boc(request(sample, now), witness),
    checksum: boc(req, k.witness(digest, true)),
    wrongRoot: boc(req, [convertToMerkleProof(beginCell().endCell()), ...witness.slice(1)]),
    hidden: boc(req, [hidden, ...witness.slice(1)]),
    foreign: boc(req, k.witness(foreignDigest)),
    plain: boc(req, [witness[0].refs[0], ...witness.slice(1)]),
  };
}
async function setup(f, credit, limit) {
  const chain = await Blockchain.create({ config: limits(credit, limit) });
  chain.now = now;
  chain.verbosity.print = false;
  await chain.setShardAccount(
    f.address,
    createShardAccount({ ...f, balance: toNano("100") }),
  );
  return chain;
}
async function send(chain, buf) {
  try {
    const r = await chain.sendMessage(Cell.fromBoc(buf)[0]);
    const tx = r.transactions[0],
      vm = tx.description.computePhase;
    assert.equal(vm.type, "vm");
    assert.equal(vm.exitCode, 0);
    assert(!tx.description.aborted);
    return {
      ok: true,
      gas: Number(vm.gasUsed),
      computeNano: vm.gasFees.toString(),
      totalNano: tx.totalFees.coins.toString(),
    };
  } catch (e) {
    // Credits above 65535 cannot be serialized in TrComputePhase.gas_credit (VarUInteger 3).
    // For those diagnostic runs retain only a confirmed successful VM result from emulator logs.
    if (
      e.blockchainLogs?.includes("accepted=true, success=true") &&
      e.message.includes("cannot serialize new transaction")
    ) {
      return {
        ok: true,
        gas: Number(/gas: used=(\d+)/.exec(e.blockchainLogs)[1]),
        vmOnly: true,
      };
    }
    if (e.message.includes("bag of cells has a root with non-zero level"))
      return { ok: false, exit: "invalid-boc-level" };
    if (typeof e.exitCode !== "number") throw e;
    return { ok: false, exit: e.exitCode };
  }
}
async function run(profile, index, sample) {
  const f = fixture(profile, index, sample);
  const normal = await setup(f, 10000, 1000000);
  const fresh = await send(normal, f.valid);
  if (fresh.ok) {
    const account = await normal.getContract(f.address);
    const state = account.accountState.state.data.beginParse();
    assert(state.loadBuffer(33).equals(f.data.beginParse().loadBuffer(33)));
    assert.equal(state.loadUint(32), index + 1);
    assert.equal((await send(normal, f.valid)).exit, 107);
  } else assert.equal(fresh.exit, -14);
  const diagLimit = profile === "Wots16" ? 950000 : 60000;
  async function probe(credit) {
    return send(await setup(f, credit, 1000000), f.valid);
  }
  const high = await probe(diagLimit);
  assert(high.ok, profile + " diagnostic failed " + JSON.stringify(high));
  // Binary search the smallest external gas_credit that reaches ACCEPT, same bytecode and BoC.
  let lo = 0,
    hi = high.gas;
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    if ((await probe(mid)).ok) hi = mid;
    else lo = mid;
  }
  assert.equal(fresh.ok, hi <= 10000);
  const neg = await setup(f, diagLimit, 1000000);
  const rejected = {};
  for (const variant of [
    "altered",
    "expired",
    "checksum",
    "plain",
    "wrongRoot",
    "hidden",
    "foreign",
  ]) {
    const result = await send(neg, f[variant]);
    assert(!result.ok);
    rejected[variant] = result.exit;
  }
  assert.equal(rejected.wrongRoot, 103);
  assert.equal(rejected.expired, 107);
  for (const v of ["altered", "checksum", "foreign"])
    assert.equal(rejected[v], 108);
  assert((await send(neg, f.valid)).ok);
  if (high.vmOnly) {
    const d = f.data.beginParse();
    const advanced = beginCell()
      .storeBuffer(d.loadBuffer(33))
      .storeUint(index + 1, 32)
      .endCell();
    await neg.setShardAccount(
      f.address,
      createShardAccount({ ...f, data: advanced, balance: toNano("100") }),
    );
  }
  const replay = await send(neg, f.valid);
  assert(!replay.ok);
  rejected.replay = replay.exit;
  const cells = new Set();
  function count(c) {
    const h = c.hash().toString("hex");
    if (cells.has(h)) return;
    cells.add(h);
    c.refs.forEach(count);
  }
  count(Cell.fromBoc(f.valid)[0]);
  return {
    profile,
    index,
    sample,
    creditThreshold: hi,
    fullGas: high.gas,
    vmOnly: !!high.vmOnly,
    basechain: fresh,
    bytes: f.valid.length,
    cells: cells.size,
    rejected,
  };
}
async function main() {
  const results = [];
  for (const profile of [
    "Native256",
    "Strict256",
    "Native128",
    "Native64",
    "Wots16",
  ]) {
    for (const [index, sample] of [
      [0, 0],
      [721, 1],
      [1007, 2],
    ]) {
      const row = await run(profile, index, sample);
      results.push(row);
      console.log(JSON.stringify(row));
    }
  }
  fs.writeFileSync("results.json", JSON.stringify(results, null, 2) + "\n");
}
async function traceNative256() {
  const f = fixture("Native256", 0, 0);
  const chain = await setup(f, 10000, 1000000);
  chain.verbosity.vmLogs = "vm_logs_gas";
  const tx = (await chain.sendMessage(Cell.fromBoc(f.valid)[0]))
    .transactions[0];
  assert.equal(tx.description.computePhase.exitCode, 0);
  fs.writeFileSync("native256-trace.txt", tx.vmLogs);
  fs.writeFileSync("native256-external.boc", f.valid);
}
(process.argv[2] === "--trace" ? traceNative256() : main()).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
