// Regression test for the PqcWallet balance guard before ACCEPT.
//
// After ACCEPT the gas limit is the wallet balance. Without the guard, a
// balance in a narrow band let a signed command be included and charged but
// run out of gas before commitContractDataAndActions: the key stayed unburned
// while its signature became public on chain. This scans wallet balances
// across that band and requires every included command to burn its key.
//
// Usage: acton build PqcWallet && node testnet/burn.js
const assert = require("node:assert/strict");
const {
  Dictionary,
  beginCell,
  internal,
  loadMessage,
  storeMessageRelaxed,
  toNano,
} = require("@ton/core");
const { Blockchain } = require("@ton/sandbox");
const { wallet } = require("./demo");

const NOW = 1_800_000_000;
const CREDIT = 10000;

async function main() {
  // demo.js signs for testnet (global_id -3); give the sandbox that id.
  const params = (await Blockchain.create()).config
    .beginParse()
    .loadDictDirect(Dictionary.Keys.Int(32), Dictionary.Values.Cell());
  params.set(19, beginCell().storeInt(-3, 32).endCell());
  const config = beginCell().storeDictDirect(params).endCell();

  const chain = await Blockchain.create({ config });
  chain.now = NOW;
  chain.verbosity = {
    print: false,
    blockchainLogs: false,
    vmLogs: "vm_logs_gas",
    debugLogs: false,
  };
  const sponsor = await chain.treasury("burn-test");
  const pq = wallet(Buffer.alloc(32, 7));
  await sponsor.send({
    to: pq.address,
    init: pq.init,
    value: toNano("1"),
    bounce: false,
  });
  const deployed = chain.snapshot();
  const action = beginCell()
    .store(
      storeMessageRelaxed(
        internal({ to: sponsor.address, value: 1n, bounce: false }),
      ),
    )
    .endCell();
  const signed = loadMessage(pq.sign(action, 0, 0, NOW + 600).beginParse());

  async function attempt(balance) {
    await chain.loadFrom(deployed);
    (await chain.getContract(pq.address)).balance = balance;
    try {
      const tx = (await chain.sendMessage(signed)).transactions[0];
      const s = (
        await chain.getContract(pq.address)
      ).accountState.state.data.beginParse();
      return {
        included: true,
        exit: tx.description.computePhase.exitCode,
        serial: s.loadUintBig(64),
        floor: s.loadUint(10),
        logs: tx.vmLogs,
      };
    } catch (e) {
      // exitCode is absent when the account cannot pay the import fee.
      return { included: false, exit: e.exitCode ?? "import" };
    }
  }

  // Pre-ACCEPT gas must stay within the external message credit.
  const funded = await attempt(toNano("1"));
  assert(funded.included && funded.exit === 0);
  const log = /execute ACCEPT\nchanging gas limit to (\d+)\ngas remaining: (\d+)/.exec(
    funded.logs,
  );
  const preAccept = Number(log[1]) - Number(log[2]);
  assert(preAccept < CREDIT, `pre-ACCEPT gas ${preAccept} exceeds credit`);

  // Find the lowest balance at which the command is included, then scan
  // finely below and above it, where the unburned-key band used to be.
  let low = 0n,
    high = toNano("1");
  while (high - low > 1000n) {
    const mid = (low + high) / 2n;
    if ((await attempt(mid)).included) high = mid;
    else low = mid;
  }
  const outcomes = {};
  for (let b = high - 2_000_000n; b <= high + 2_000_000n; b += 5_000n) {
    const r = await attempt(b);
    const kind = r.included ? `included exit ${r.exit}` : `rejected exit ${r.exit}`;
    outcomes[kind] = (outcomes[kind] ?? 0) + 1;
    if (r.included) {
      assert.equal(r.floor, 1, `balance ${b}: included without burning key 0`);
      assert.equal(r.serial, (1n << 32n) | 1n, `balance ${b}: seqno not advanced`);
      assert.equal(r.exit, 0, `balance ${b}: included with exit ${r.exit}`);
    }
    // A rejected command is never the bug: no fee is taken and the client
    // may resend the same message. The sandbox reports exit 0 when the
    // import fee leaves no gas credit at all.
  }
  assert(outcomes["rejected exit 112"] > 0, "balance guard (112) never triggered");
  console.log(
    JSON.stringify({ preAccept, minIncludedBalance: String(high), outcomes }),
  );
}

main().catch((e) => {
  console.error(String(e.stack ?? e).slice(0, 3500));
  process.exitCode = 1;
});
