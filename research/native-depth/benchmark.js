const fs = require("node:fs");
const assert = require("node:assert/strict");
const {
  Cell,
  beginCell,
  convertToMerkleProof,
  contractAddress,
  external,
  storeMessage,
  loadMessage,
  Address,
  toNano,
} = require("@ton/core");
const { Blockchain, createShardAccount } = require("@ton/sandbox");
const { key, prune } = require("../../vectors");
const { limits } = require("../../gas-config");
const { prepareNonce, traceSigning, checkArithmetic } = require("./sign-trace");
const { execFileSync } = require("node:child_process");

const epoch = 7,
  now = 1796390400,
  zero = Buffer.alloc(33);
const header = (c) => Buffer.concat([Buffer.from([3]), c.hash(0)]);
const quads = (refs) =>
  refs.reduce((b, c) => b.storeRef(c), beginCell()).endCell();
function proofPath(node, levels, index, end) {
  if (!levels) return end;
  const i = (index >> (2 * (levels - 1))) & 3;
  return quads(
    node.refs.map((r, j) =>
      i === j ? proofPath(r, levels - 1, index, end) : prune(r),
    ),
  );
}
const keys = new Map();
const levels = [
  Array.from({ length: 1024 }, (_, i) => {
    if ([17, 62, 63, 64, 65, 128, 1007, 1008].includes(i)) {
      const k = key("Strict128", i, "cache/research", (leaf) => leaf);
      keys.set(i, k);
      return k.commitment;
    }
    return beginCell().storeUint(i, 32).endCell();
  }),
];
for (let step = 0; step < 5; step++) {
  const nodes = levels[step],
    parents = [];
  for (let i = 0; i < nodes.length; i += 4)
    parents.push(quads(nodes.slice(i, i + 4)));
  levels.push(parents);
}
const master = levels[5][0],
  blocks = levels[3];
function data(
  seq = 0,
  floor = 0,
  base = 0,
  next = zero,
  current = header(blocks[base]),
) {
  return beginCell()
    .storeUint(epoch, 32)
    .storeUint(seq, 32)
    .storeUint(floor, 10)
    .storeUint(base, 4)
    .storeBuffer(current)
    .storeBuffer(next)
    .storeBuffer(header(master))
    .endCell();
}
const original = Cell.fromBase64(
  JSON.parse(fs.readFileSync("build/Cached128.json")).code_boc64,
);
const code = require("./dispatch")(original);
const genesis = data(0, 0, 0, zero, zero);
const address = contractAddress(0, { code, data: genesis });
function prepare(seq, index, opts = {}) {
  return prepareNonce(
    opts.nonce ?? 1,
    (nonce) => {
      const req = beginCell()
        .storeUint(opts.epoch ?? epoch, 32)
        .storeUint(seq, 32)
        .storeUint(index, 10)
        .storeUint(opts.until ?? now + 1000, 32)
        .storeUint(nonce, 32)
        .endCell();
      const digest = beginCell()
        .storeInt(opts.network ?? -239, 32)
        .storeAddress(opts.wallet ?? address)
        .storeSlice(req.beginParse())
        .endCell()
        .hash();
      return { req, digest };
    },
    opts.candidates ?? 1,
  );
}
function hideLastGroup(group) {
  if (group.refs.length === 3) return prune(group);
  return quads([...group.refs.slice(0, 3), hideLastGroup(group.refs[3])]);
}
function signed(seq, index, opts = {}, prepared = prepare(seq, index, opts)) {
  const { req, digest } = prepared;
  const leaf = keys.get(index).witness(digest, opts.badChecksum)[0].refs[0];
  const raw = proofPath(
    blocks[index >> 6],
    3,
    index,
    opts.hidden ? prune(leaf) : opts.hiddenTail ? hideLastGroup(leaf) : leaf,
  );
  const proof = convertToMerkleProof(raw);
  const envelope = beginCell()
    .storeSlice(req.beginParse())
    .storeRef(opts.proof ?? proof);
  if (opts.extra) envelope.storeUint(1, 1);
  const body = envelope.endCell();
  return beginCell()
    .store(storeMessage(external({ to: address, body })))
    .endCell();
}
function fill(block, opts = {}) {
  const proof = convertToMerkleProof(
    proofPath(master, 2, block, prune(blocks[block])),
  );
  const b = beginCell()
    .storeUint(opts.command ? 0x46415243 : 0x43414348, 32)
    .storeUint(opts.epoch ?? epoch, 32)
    .storeUint(opts.claim ?? block, 4)
    .storeRef(opts.proof ?? proof);
  if (opts.command) b.storeRef(loadMessage(opts.command.beginParse()).body);
  const body = b.endCell();
  return {
    info: {
      type: "internal",
      src: new Address(0, Buffer.alloc(32, 42)),
      dest: address,
      value: { coins: toNano("0.06") },
      bounce: false,
      bounced: false,
      ihrDisabled: true,
      ihrFee: 0n,
      forwardFee: 0n,
      createdAt: now,
      createdLt: 0n,
    },
    body,
  };
}
async function chainAt(credit = 10000, initial = data()) {
  const chain = await Blockchain.create({ config: limits(credit, 1000000) });
  chain.now = now;
  chain.verbosity = {
    print: false,
    blockchainLogs: true,
    vmLogs: "vm_logs_gas",
    debugLogs: false,
  };
  if (initial !== null)
    await chain.setShardAccount(
      address,
      createShardAccount({
        address,
        code,
        data: initial,
        balance: toNano("10"),
      }),
    );
  return chain;
}
async function state(chain) {
  return (await chain.getContract(address)).accountState?.state?.data ?? null;
}
const records = [];
const out = process.env.CACHE_REPORT || "measured";
fs.mkdirSync(out, { recursive: true });
async function execute(chain, label, message, credit, expected = 0) {
  const before = await state(chain);
  let tx, log, exit;
  try {
    tx = (await chain.sendMessage(message)).transactions[0];
    log = tx.vmLogs;
    exit = tx.description.computePhase.exitCode;
  } catch (e) {
    if (typeof e.exitCode !== "number") throw e;
    log = e.vmLogs;
    exit = e.exitCode;
  }
  assert.equal(exit, expected, label);
  const after = await state(chain);
  if (exit !== 0) assert(after.equals(before), label + " changed data");
  fs.writeFileSync(out + "/" + label + ".trace", log || "");
  const lines = (log || "").split("\n"),
    accept = lines.indexOf("execute ACCEPT");
  let threshold = null;
  if (accept >= 0) {
    const gasAfter = Number(
      lines
        .slice(accept + 1)
        .find((x) => x.startsWith("gas remaining:"))
        .split(": ")[1],
    );
    const change = lines
      .slice(accept + 1)
      .find((x) => x.startsWith("changing gas limit to "));
    threshold = Number(change.split(" ").pop()) - gasAfter;
  }
  if (message instanceof Cell && expected === 0) assert(threshold !== null);
  if (expected !== 0 || !(message instanceof Cell))
    assert.equal(accept, -1, label);
  if (tx && expected === 0) assert(!tx.description.aborted, label);
  const encoded =
    message instanceof Cell
      ? message
      : beginCell().store(storeMessage(message)).endCell();
  const boc = encoded.toBoc();
  const cells = new Set();
  function visit(c) {
    const h = c.hash().toString("hex");
    if (cells.has(h)) return;
    cells.add(h);
    c.refs.forEach(visit);
  }
  visit(encoded);
  if (message instanceof Cell) {
    assert(boc.length <= 65535);
    assert(cells.size <= 8192);
  }
  if (["hit-skip", "promote", "fill", "far-command"].includes(label))
    fs.writeFileSync(out + "/" + label + ".boc", boc);
  const row = {
    label,
    exit,
    credit,
    threshold,
    gas: tx ? Number(tx.description.computePhase.gasUsed) : null,
    changed: !before?.equals(after),
    bytes: boc.length,
    cells: cells.size,
    depth: encoded.depth(),
    computeFeeNano: tx?.description.computePhase.gasFees.toString() ?? null,
    totalFeeNano: tx?.totalFees.coins.toString() ?? null,
  };
  records.push(row);
  return row;
}
async function main() {
  checkArithmetic();
  const dc = 10000,
    chain = await chainAt(dc, genesis);
  const first = signed(0, 17),
    boundary = signed(1, 64),
    next = signed(2, 65);
  await execute(chain, "bootstrap-miss", first, dc, 103);
  await execute(chain, "bootstrap", fill(0), null);
  assert((await state(chain)).equals(data()));
  const deployed = await chainAt(dc, null);
  const initMsg = fill(0);
  initMsg.init = { code, data: genesis };
  initMsg.info.value.coins = toNano("1");
  await execute(deployed, "deploy-and-fill", initMsg, null);
  assert((await state(deployed)).equals(data()));
  await execute(deployed, "first-after-deploy", first, dc);
  assert((await state(deployed)).equals(data(1, 18)));
  const hit = await execute(chain, "hit-skip", first, dc);
  assert((await state(chain)).equals(data(1, 18)));
  await execute(chain, "replay", first, dc, 107);
  await execute(chain, "miss", boundary, dc, 103);
  await execute(chain, "fill", fill(1), null);
  assert((await state(chain)).equals(data(1, 18, 0, header(blocks[1]))));
  assert(!(await execute(chain, "duplicate-fill", fill(1), null)).changed);
  await execute(chain, "out-of-window-fill", fill(2), null, 109);
  await execute(
    chain,
    "wrong-root",
    fill(1, { proof: convertToMerkleProof(beginCell().endCell()) }),
    null,
    103,
  );
  await execute(chain, "wrong-epoch-fill", fill(1, { epoch: 8 }), null, 107);
  await execute(chain, "expired", signed(1, 62, { until: now }), dc, 107);
  await execute(chain, "wrong-epoch", signed(1, 62, { epoch: 8 }), dc, 107);
  await execute(
    chain,
    "checksum",
    signed(1, 62, { badChecksum: true }),
    dc,
    -14,
  );
  await execute(chain, "window-miss", signed(1, 128), dc, 4);
  await execute(chain, "reserved", signed(1, 1008), dc, 107);
  await execute(
    chain,
    "wrong-network",
    signed(1, 62, { network: -3 }),
    dc,
    -14,
  );
  await execute(
    chain,
    "wrong-wallet",
    signed(1, 62, { wallet: new Address(0, Buffer.alloc(32, 99)) }),
    dc,
    -14,
  );
  await execute(chain, "hidden-leaf", signed(1, 62, { hidden: true }), dc, 9);
  await execute(chain, "hidden-tail", signed(1, 62, { hiddenTail: true }), dc, 9);
  const diagnostic = await chainAt(12000, data(1,18,0,header(blocks[1])));
  for (const [label, opts] of [
    ["checksum", {badChecksum:true}], ["wrong-network",{network:-3}],
    ["wrong-wallet",{wallet:new Address(0,Buffer.alloc(32,99))}]
  ]) await execute(diagnostic, label+"-diagnostic", signed(1,62,opts), 12000, 108);
  await execute(chain, "extra-bit", signed(1, 62, { extra: true }), dc, 9);
  const promote = await execute(chain, "promote", boundary, dc);
  assert((await state(chain)).equals(data(2, 65, 1)));
  await execute(chain, "delayed-old", signed(2, 63), dc, 107);
  assert(!(await execute(chain, "fill-current-again", fill(1), null)).changed);
  await execute(chain, "stale-fill", fill(0), null, 109);
  await execute(chain, "hit-promoted", next, dc);
  await execute(chain, "fill-next", fill(2), null);
  assert((await state(chain)).equals(data(3, 66, 1, header(blocks[2]))));
  const last = await chainAt(dc, data(4, 1006, 15));
  await execute(last, "last-ordinary-key", signed(4, 1007), dc);
  assert((await state(last)).equals(data(5, 1008, 15)));
  const lost = await chainAt();
  const far = signed(0, 128);
  await execute(
    lost,
    "far-invalid",
    fill(2, { command: signed(0, 128, { badChecksum: true }) }),
    null,
    108,
  );
  await execute(lost, "far-command", fill(2, { command: far }), null);
  assert((await state(lost)).equals(data(1, 129, 2)));
  await execute(lost, "far-replay", fill(2, { command: far }), null, 109);
  const prepared = prepare(0, 62, { candidates: 256 });
  const firstCandidate = await execute(await chainAt(), "nonce-first", signed(0, 62), dc);
  const selected = await execute(
    await chainAt(),
    "nonce-selection",
    signed(0, 62, {}, prepared),
    dc,
  );
  assert(selected.cells <= prepared.bestBound);
  assert.equal(selected.threshold, hit.threshold);
  fs.writeFileSync(
    out + "/nonce.json",
    JSON.stringify(
      {
        tried: prepared.tried,
        selectedNonce: prepared.nonce,
        firstCellBound: prepared.firstBound,
        firstActualCells: firstCandidate.cells,
        firstActualBytes: firstCandidate.bytes,
        selectedCellBound: prepared.bestBound,
        actualCells: selected.cells,
        actualBytes: selected.bytes,
      },
      null,
      2,
    ) + "\n",
  );
  for (const [name, msg, pre, cost] of [
    ["hit", first, data(), hit.threshold],
    ["cross", boundary, data(1, 18, 0, header(blocks[1])), promote.threshold],
  ]) {
    for (const credit of [...new Set([10000, cost, cost - 1])]) {
      await execute(
        await chainAt(credit, pre),
        name + "-credit-" + credit,
        msg,
        credit,
        credit < cost ? -14 : 0,
      );
    }
  }
  fs.writeFileSync(
    out + "/results.json",
    JSON.stringify(records, null, 2) + "\n",
  );
  fs.writeFileSync(out+"/Cached128.boc",code.toBoc());
  fs.writeFileSync(out+"/manifest.json",JSON.stringify({
    address:address.toRawString(), compilerHash:original.hash().toString("hex"),
    measuredHash:code.hash().toString("hex"), configSha256:require("node:crypto").createHash("sha256").update(fs.readFileSync("config-109640925.boc")).digest("hex"),
    acton:execFileSync("acton",["--version"],{encoding:"utf8"}).trim()
  },null,2));
  execFileSync("acton",["disasm",out+"/Cached128.boc","--show-offsets","--show-hashes","-o",out+"/Cached128.tasm"]);
  const report=traceSigning({payload:prepare(0,17),msg:first,index:17,epochRoot:master,blockRoot:blocks[0],sourceKey:keys.get(17).commitment,address});
  fs.writeFileSync(out+"/signing.json",JSON.stringify(report,null,2));
  for (const method of [1,99999,-2]) {
    const ordinaryChain=await chainAt(),optimizedChain=await chainAt();
    await ordinaryChain.setShardAccount(address,createShardAccount({address,code:original,data:data(),balance:toNano("10")}));
    const exit=async ch=>{try{await ch.runGetMethod(address,method);return 0;}catch(e){if(typeof e.exitCode!=="number")throw e;return e.exitCode;}};
    assert.equal(await exit(ordinaryChain),11);
    assert.equal(await exit(optimizedChain),11);
  }
  console.table(
    records.map(({ label, exit, threshold, gas }) => ({
      label,
      exit,
      threshold,
      gas,
    })),
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
