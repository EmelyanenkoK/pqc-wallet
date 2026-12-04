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

const path = require("node:path");
function fixture(directory, radix, height, linked, keyFirst) {
  const blockSize = 4**height, baseBits = 10-2*height;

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
      if ([0, 1, 2, 3, 15, 16, 17, 18, 62, 63, 64, 65, 1007, 1008, blockSize, blockSize+1, blockSize*2].includes(i)) {
        const k = key("Strict"+radix, i, "cache/research", (leaf) => leaf);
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
    blocks = levels[height];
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
      .storeUint(base, baseBits)
      .storeBuffer(current)
      .storeBuffer(next)
      .storeBuffer(header(master))
      .endCell();
  }
  const original = Cell.fromBase64(
    JSON.parse(fs.readFileSync(path.join(directory,"build/Cached128.json"))).code_boc64,
  );
  const code = linked ? require("../native-depth/dispatch")(original) : original;
  const genesis = data(0, 0, 0, zero, zero);
  const address = contractAddress(0, { code, data: genesis });
  function prepare(seq, index, opts = {}) {
    const nonce = opts.nonce ?? 1;
    const reqBuilder = beginCell();
    if (keyFirst) reqBuilder.storeUint(index, 10);
    reqBuilder.storeUint(opts.epoch ?? epoch, 32).storeUint(seq, 32);
    if (!keyFirst) reqBuilder.storeUint(index, 10);
    const req = reqBuilder.storeUint(opts.until ?? now + 1000, 32).storeUint(nonce, 32).endCell();
    const digest = beginCell().storeInt(opts.network ?? -239, 32)
      .storeAddress(opts.wallet ?? address).storeSlice(req.beginParse()).endCell().hash();
    return { req, digest };
  }
  function hideLastGroup(group) {
    if (group.refs.length === 3) return prune(group);
    return quads([...group.refs.slice(0, 3), hideLastGroup(group.refs[3])]);
  }
  function signed(seq, index, opts = {}, prepared = prepare(seq, index, opts)) {
    const { req, digest } = prepared;
    const leaf = keys.get(index).witness(digest, opts.badChecksum)[0].refs[0];
    const raw = proofPath(
      blocks[index >> (2*height)],
      height,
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
      proofPath(master, 5-height, block, prune(blocks[block])),
    );
    const b = beginCell()
      .storeUint(opts.command ? 0x46415243 : 0x43414348, 32)
      .storeUint(opts.epoch ?? epoch, 32)
      .storeUint(opts.claim ?? block, baseBits)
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
  return {data, blocks, header, zero, signed, fill, chainAt, state, address, genesis, code, now, blockSize};
}
module.exports = fixture;
