const { createHash, createHmac } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const {
  Address,
  Cell,
  Dictionary,
  beginCell,
  contractAddress,
  convertToMerkleProof,
  external,
  internal,
  storeMessage,
  storeMessageRelaxed,
  toNano,
} = require("@ton/core");
const { key, prune } = require("../vectors");

const artifact = (file) =>
  Cell.fromBase64(JSON.parse(readFileSync(file)).code_boc64);
const quad = (refs) =>
  refs.reduce((b, ref) => b.storeRef(ref), beginCell()).endCell();
const header = (c) => Buffer.concat([Buffer.from([3]), c.hash(0)]);
const units = 1000000000n;

function wallet(seed) {
  if (!Buffer.isBuffer(seed) || seed.length !== 32)
    throw Error("Expected a 32-byte private seed");
  const derive = (label) => createHmac("sha256", seed).update(label).digest();
  const keys = Array.from({ length: 8 }, (_, i) =>
    key("Strict64", i, "testnet-send-v1", (c) => c, derive),
  );
  // This demo enrolls eight OTS keys. Empty leaves cannot pass verifyChains.
  let level = Array.from(
    { length: 1024 },
    (_, i) => keys[i]?.commitment ?? Cell.EMPTY,
  );
  const blocks = [];
  while (level.length > 1) {
    const parents = [];
    for (let i = 0; i < level.length; i += 4)
      parents.push(quad(level.slice(i, i + 4)));
    if (!blocks.length) blocks.push(...parents);
    level = parents;
  }
  const init = {
    code: artifact(path.join(__dirname, "../build/PqcWallet.json")),
    data: beginCell()
      .storeUint(1, 32)
      .storeUint(0, 32)
      .storeUint(0, 10)
      .storeUint(0, 8)
      .storeBuffer(header(blocks[0]))
      .storeBuffer(header(blocks[1]))
      .storeBuffer(header(level[0]))
      .endCell(),
  };
  const address = contractAddress(0, init);
  function sign(action, seqno, index, deadline) {
    if (!keys[index]) throw Error("No enrolled key for index " + index);
    const payload = beginCell()
      .storeUint(1, 32)
      .storeUint(seqno, 32)
      .storeUint(index, 10)
      .storeUint(deadline, 32)
      .storeUint(0, 32)
      .endCell();
    const digest = beginCell()
      .storeInt(-3, 32)
      .storeAddress(address)
      .storeSlice(payload.beginParse())
      .storeRef(action)
      .endCell()
      .hash();
    const leaf = keys[index].witness(digest)[0].refs[0];
    const proof = convertToMerkleProof(
      quad(
        blocks[index >> 2].refs.map((r, i) =>
          i === (index & 3) ? leaf : prune(r),
        ),
      ),
    );
    const body = beginCell()
      .storeSlice(payload.beginParse())
      .storeRef(action)
      .storeRef(proof)
      .endCell();
    return beginCell()
      .store(storeMessage(external({ to: address, body })))
      .endCell();
  }
  return { init, address, sign };
}

function demo(owner, recipient, jettonBuild) {
  const metadata = Dictionary.empty(
    Dictionary.Keys.Buffer(32),
    Dictionary.Values.Cell(),
  );
  for (const [k, v] of Object.entries({
    name: "PQC Wallet Testnet Jetton",
    symbol: "PQT",
    decimals: "9",
  })) {
    metadata.set(
      createHash("sha256").update(k).digest(),
      beginCell().storeUint(0, 8).storeStringTail(v).endCell(),
    );
  }
  const init = {
    code: artifact(path.join(jettonBuild, "JettonMinter.json")),
    data: beginCell()
      .storeCoins(0)
      .storeAddress(owner)
      .storeAddress(null)
      .storeRef(beginCell().storeUint(0, 8).storeDict(metadata).endCell())
      .endCell(),
  };
  const minter = contractAddress(0, init);
  function jettonWallet(addr) {
    const data = beginCell()
      .storeCoins(0)
      .storeAddress(addr)
      .storeAddress(minter)
      .endCell();
    const derived = contractAddress(0, {
      splitDepth: 8,
      data,
      code: artifact(path.join(jettonBuild, "JettonWallet.json")),
    });
    const hash = Buffer.from(derived.hash);
    hash[0] = addr.hash[0];
    return new Address(0, hash);
  }
  const senderWallet = jettonWallet(owner),
    recipientWallet = jettonWallet(recipient);
  const step = beginCell()
    .storeUint(0x178d4519, 32)
    .storeUint(2, 64)
    .storeCoins(100n * units)
    .storeAddress(null)
    .storeAddress(owner)
    .storeCoins(0)
    .storeBit(false)
    .endCell();
  const mint = beginCell()
    .storeUint(0x642b7d07, 32)
    .storeUint(2, 64)
    .storeAddress(owner)
    .storeCoins(toNano("0.08"))
    .storeRef(step)
    .endCell();
  const transfer = beginCell()
    .storeUint(0x0f8a7ea5, 32)
    .storeUint(3, 64)
    .storeCoins(25n * units)
    .storeAddress(recipient)
    .storeAddress(owner)
    .storeMaybeRef(null)
    .storeCoins(0)
    .storeBit(false)
    .endCell();
  const actions = [
    internal({ to: owner, value: toNano("0.01"), bounce: false }),
    internal({
      to: minter,
      init,
      value: toNano("0.04"),
      body: beginCell().storeUint(0xd372158c, 32).endCell(),
    }),
    internal({ to: minter, value: toNano("0.10"), body: mint }),
    internal({ to: senderWallet, value: toNano("0.08"), body: transfer }),
  ].map((msg) => beginCell().store(storeMessageRelaxed(msg)).endCell());
  return { actions, minter, senderWallet, recipientWallet };
}
module.exports = { wallet, demo, units };
