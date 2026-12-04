const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const assert = require("node:assert/strict");
const ton = require("@ton/ton");
const { mnemonicToPrivateKey } = require("@ton/crypto");
const { wallet, demo, units } = require("./demo");
const { Address } = require("@ton/core");
const path = require("node:path");
if (process.argv.length !== 4)
  throw Error("Usage: node testnet/live.js PRIVATE_RUN_DIR JETTON_BUILD_DIR");
const jettonBuild = path.resolve(process.argv[3]);
process.chdir(path.resolve(process.argv[2]));
process.umask(0o077);
const raw = (a) => a.toRawString();
const friendly = (a) => a.toString({ testOnly: true, bounceable: false });
const endpoint = "https://testnet.toncenter.com/api/v2/";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let lastRequest = 0;
function api(method, args = {}, post = false) {
  Atomics.wait(
    new Int32Array(new SharedArrayBuffer(4)),
    0,
    0,
    Math.max(0, lastRequest + 1300 - Date.now()),
  );
  lastRequest = Date.now();
  const cmd = ["-sS", "--max-time", "20"];
  let url = endpoint + method;
  if (post)
    cmd.push("-H", "Content-Type: application/json", "--data-binary", "@-");
  else url += "?" + new URLSearchParams(args);
  const response = JSON.parse(
    execFileSync("curl", [...cmd, url], {
      input: post ? JSON.stringify(args) : undefined,
      maxBuffer: 16000000,
    }),
  );
  if (!response.ok)
    throw Error(method + " " + JSON.stringify(response).slice(0, 350));
  return response.result;
}
const info = (a) => api("getAddressInformation", { address: friendly(a) });
function writePrivate(name, data) {
  fs.writeFileSync(name, data, { flag: "wx", mode: 0o600, flush: true });
  const dir = fs.openSync(".", "r");
  try {
    fs.fsyncSync(dir);
  } finally {
    fs.closeSync(dir);
  }
}
function saved(name, generate) {
  if (!fs.existsSync(name)) writePrivate(name, generate());
  return fs.readFileSync(name);
}
async function until(check) {
  for (let i = 0; i < 42; i++) {
    await wait(3000);
    const val = check();
    if (val) return val;
  }
  throw Error("Timed out waiting for transaction");
}
function successful(tx) {
  const d = tx.description;
  assert.equal(d.aborted, false);
  assert.equal(d.computePhase.exitCode, 0);
  assert.equal(d.actionPhase.resultCode, 0);
}
function txs(a) {
  return api("getTransactions", { address: friendly(a), limit: 14 }).map((t) =>
    ton.loadTransaction(ton.Cell.fromBase64(t.data).beginParse()),
  );
}
const bals = (a) => {
  const r = info(a);
  return r.state === "active"
    ? ton.Cell.fromBase64(r.data).beginParse().loadCoins()
    : null;
};
async function main() {
  const network = api("getMasterchainInfo");
  assert.equal(
    network.init.root_hash,
    "gj+B8wb/AmlPk1z1AhVI484rhrUpgSr2oSFIh56VoSg=",
  );

  const sponsorConfig = JSON.parse(
    execFileSync(
      "python3",
      [
        "-c",
        "import json,tomllib; print(json.dumps(tomllib.load(open('wallets.toml','rb'))['wallets']['testnet-sponsor']))",
      ],
      { encoding: "utf8" },
    ),
  );
  const keys = await mnemonicToPrivateKey(
    sponsorConfig.keys.mnemonic.trim().split(/\s+/),
  );
  const sponsor = ton.WalletContractV4.create({
    workchain: 0,
    publicKey: keys.publicKey,
  });
  const sponsorString = friendly(sponsor.address);
  assert(
    sponsor.address.equals(
      ton.Address.parse(sponsorConfig.expected["address-testnet"]),
    ),
  );
  const pq = wallet(saved("pqc.seed", () => randomBytes(32)));
  const plan = demo(pq.address, Address.parse(sponsorString), jettonBuild);
  console.log("PQC", friendly(pq.address), "minter", friendly(plan.minter));
  let state = info(pq.address);
  if (state.state !== "active") {
    const s = info(sponsor.address);
    console.log("Sponsor nanoton", s.balance);
    if (BigInt(s.balance) < 400000000n)
      throw Error("Awaiting 0.5 test TON at " + sponsorString);
    const copy = (c) => ton.Cell.fromBoc(c.toBoc())[0];
    const dest = ton.Address.parseRaw(raw(pq.address));
    const seqno =
      s.state === "active"
        ? ton.Cell.fromBase64(s.data).beginParse().loadUint(32)
        : 0;
    const init = Object.fromEntries(
      Object.entries(pq.init).map(([k, v]) => [k, copy(v)]),
    );
    const funding = saved("deploy.boc", () => {
      const body = sponsor.createTransfer({
        secretKey: keys.secretKey,
        seqno,
        sendMode: 3,
        messages: [
          ton.internal({
            to: dest,
            init,
            bounce: false,
            value: ton.toNano("0.38"),
          }),
        ],
      });
      return ton
        .beginCell()
        .store(
          ton.storeMessage(
            ton.external({
              to: sponsor.address,
              init: s.state === "active" ? undefined : sponsor.init,
              body,
            }),
          ),
        )
        .endCell()
        .toBoc();
    });
    console.log(api("sendBoc", { boc: funding.toString("base64") }, true));
    await until(() => info(pq.address).state === "active");
  }
  assert(
    ton.Cell.fromBase64(info(pq.address).code)
      .hash()
      .equals(pq.init.code.hash()),
  );
  for (const [i, action] of plan.actions.entries()) {
    state = info(pq.address);
    const st = ton.Cell.fromBase64(state.data).beginParse();
    assert.equal(st.loadUint(32), 1);
    const seq = st.loadUint(32),
      floor = st.loadUint(10);
    if (seq === i) {
      const index = Math.max(i, floor);
      const slot = "key-" + index;
      const boc = saved(slot + ".boc", () => {
        // Reserve before signing. An interrupted write burns the local slot.
        writePrivate(slot + ".reserved", action.hash().toString("hex"));
        return pq.sign(action, i, index, state.sync_utime + 86400).toBoc();
      });
      const signed = ton
        .loadMessage(ton.Cell.fromBoc(boc)[0].beginParse())
        .body.beginParse();
      signed.skip(32);
      assert.equal(signed.loadUint(32), i);
      signed.skip(74);
      assert(signed.loadRef().hash().equals(action.hash()));
      console.log(api("sendBoc", { boc: boc.toString("base64") }, true));
    } else assert(seq > i);
    const expected = [pq.address, plan.minter, plan.minter, plan.senderWallet][
      i
    ];
    const tx = await until(() =>
      txs(pq.address).find((t) => {
        if (t.inMessage?.info.type !== "external-in") return false;
        const p = t.inMessage.body.beginParse();
        p.skip(32);
        return p.loadUint(32) === i && t.outMessagesCount === 1;
      }),
    );
    successful(tx);
    const out = tx.outMessages.get(0);
    assert.equal(raw(out.info.src), raw(pq.address));
    assert.equal(raw(out.info.dest), raw(expected));
    if (i === 0) assert.equal(out.info.value.coins, 10000000n);
    const received = await until(() =>
      txs(expected).find(
        (t) =>
          t.inMessage?.info.type === "internal" &&
          raw(t.inMessage.info.src) === raw(pq.address) &&
          t.inMessage.info.createdLt === out.info.createdLt,
      ),
    );
    successful(received);
    if (i === 2 && seq <= 2)
      await until(() => bals(plan.senderWallet) === 100n * units);
    if (i === 3) {
      await until(() => bals(plan.recipientWallet) === 25n * units);
      assert.equal(bals(plan.senderWallet), 75n * units);
      assert.equal(bals(plan.minter), 100n * units);
    }
    console.log(
      "confirmed",
      i,
      tx.hash().toString("hex"),
      received.hash().toString("hex"),
    );
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
