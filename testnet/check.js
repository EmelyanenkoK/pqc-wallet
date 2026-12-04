const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const {
  Cell,
  Dictionary,
  beginCell,
  external,
  loadMessage,
  storeMessage,
  toNano,
} = require("@ton/core");
const { Blockchain } = require("@ton/sandbox");
const { wallet, demo, units } = require("./demo");

async function main() {
  const config = Cell.fromBase64(
    JSON.parse(readFileSync(process.argv[2])).result.config.bytes,
  );
  const params = config
    .beginParse()
    .loadDictDirect(Dictionary.Keys.Int(32), Dictionary.Values.Cell());
  assert.equal(params.get(19).beginParse().loadInt(32), -3);
  const chain = await Blockchain.create({ config });
  chain.now = Math.floor(Date.now() / 1000);
  chain.verbosity = {
    print: false,
    blockchainLogs: false,
    vmLogs: "vm_logs_gas",
    debugLogs: false,
  };
  const sponsor = await chain.treasury("testnet-demo-funding");
  const pq = wallet(randomBytes(32));
  const plan = demo(pq.address, sponsor.address, process.argv[3]);
  const funding = await sponsor.send({
    to: pq.address,
    init: pq.init,
    value: toNano("0.38"),
    bounce: false,
  });
  assert.equal(funding.transactions.at(-1).endStatus, "active");
  const balances = async (addr, getter) =>
    (await chain.runGetMethod(addr, getter)).stackReader.readBigNumber();
  for (const [i, action] of plan.actions.entries()) {
    const signed = pq.sign(action, i, i, chain.now + 600);
    const msg = loadMessage(signed.beginParse());
    if (i === 0) {
      const body = msg.body.beginParse();
      const p = body.loadBits(138);
      body.loadRef();
      const tampered = beginCell()
        .storeBits(p)
        .storeRef(plan.actions[1])
        .storeRef(body.loadRef())
        .endCell();
      await assert.rejects(
        () => chain.sendMessage(external({ to: pq.address, body: tampered })),
        /108|not accepted/i,
      );
    }
    const txs = (await chain.sendMessage(signed)).transactions;
    const first = txs[0],
      log =
        /execute ACCEPT\nchanging gas limit to (\d+)\ngas remaining: (\d+)/.exec(
          first.vmLogs,
        );
    for (const tx of txs) {
      assert(
        !tx.description.aborted,
        "aborted transaction " +
          JSON.stringify(tx.description.computePhase, (_, v) =>
            typeof v === "bigint" ? String(v) : v,
          ),
      );
      assert.equal(tx.description.computePhase.exitCode, 0);
      assert.equal(tx.description.actionPhase.resultCode, 0);
    }
    assert(first.outMessages.get(0).info.src.equals(pq.address));
    assert(
      first.outMessages
        .get(0)
        .info.dest.equals(
          [pq.address, plan.minter, plan.minter, plan.senderWallet][i],
        ),
    );
    assert.equal(first.outMessagesCount, 1);
    if (i === 0)
      assert.equal(first.outMessages.get(0).info.value.coins, toNano("0.01"));
    if (i === 2)
      assert.equal(
        await balances(plan.senderWallet, "get_wallet_data"),
        100n * units,
      );
    if (i === 3) {
      assert.equal(
        await balances(plan.senderWallet, "get_wallet_data"),
        75n * units,
      );
      assert.equal(
        await balances(plan.recipientWallet, "get_wallet_data"),
        25n * units,
      );
      assert.equal(
        await balances(plan.minter, "get_jetton_data"),
        100n * units,
      );
    }
    console.log(
      JSON.stringify({
        step: i,
        txs: txs.length,
        bytes: signed.toBoc().length,
        preAccept: log && +log[1] - log[2],
        totalGas: Number(first.description.computePhase.gasUsed),
      }),
    );
  }
}
main().catch((e) => {
  console.error(String(e).slice(0, 3500));
  process.exitCode = 1;
});
