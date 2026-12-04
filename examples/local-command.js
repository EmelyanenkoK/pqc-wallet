const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Cell } = require("@ton/core");
const fixture = require("../research/accept-policy/fixture");

async function main() {
  const profile = process.argv[2];
  if (!profile) throw new Error("Usage: node examples/local-command.js <w64-h1-receipt-commit build directory>");
  // Height 1 gives four keys per slot. Use the ordinary Acton build.
  const wallet = fixture(profile, 64, 1, false, false);
  const chain = await wallet.chainAt(10000, wallet.genesis);

  async function submit(message, expectedExit, seqno, nextKey) {
    const [tx] = (await chain.sendMessage(message)).transactions;
    const compute = tx.description.computePhase;
    assert.equal(compute.type, "vm");
    const state = (await wallet.state(chain)).beginParse();
    state.skip(32); // epoch
    const observed = [compute.exitCode, state.loadUint(32), state.loadUint(10)];
    assert.deepEqual(observed, [expectedExit, seqno, nextKey]);
    return observed;
  }

  await submit(wallet.fill(0), 0, 0, 0);
  const file = path.join(profile, "example-command.boc");
  const signed = wallet.signed(0, 0, { until: wallet.now + 60, nonce: 1 });
  fs.writeFileSync(file, signed.toBoc());
  const [message] = Cell.fromBoc(fs.readFileSync(file));
  console.log("valid   [exit, seqno, next_key]", await submit(message, 0, 1, 1));
  const expired = wallet.signed(1, 1, { until: wallet.now, nonce: 1 });
  console.log("expired [exit, seqno, next_key]", await submit(expired, 111, 1, 2));
  console.log("BoC:", file);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
