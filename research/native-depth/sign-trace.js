const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Cell, beginCell, loadMessage } = require("@ton/core");

function digits(digest) {
  const value = BigInt("0x" + digest.toString("hex"));
  const data = Array.from({ length: 37 }, (_, i) =>
    Number((value >> BigInt((36 - i) * 7)) & 127n),
  );
  const sum = data.reduce((s, d) => s + 127 - d, 0);
  return { data, sum, checksum: [sum >> 7, sum & 127] };
}

function externalCellBound(digest) {
  const { sum, checksum } = digits(digest);
  const checksumWrappers = 254 - checksum[0] - checksum[1];
  // 39 prunes, 13 groups, 12 path cells, one proof and up to two envelope cells.
  return sum + checksumWrappers + 39 + 13 + 12 + 1 + 2;
}

function prepareNonce(start, make, count = 1) {
  if (!Number.isSafeInteger(start) || start < 0 || start > 0xffffffff ||
      !Number.isSafeInteger(count) || count < 1) throw new RangeError("Invalid nonce range");
  let best, firstBound;
  let tried = 0, bestBound = Infinity;
  for (let nonce = start; nonce <= 0xffffffff && tried < count; nonce++) {
    const candidate = make(nonce);
    const bound = externalCellBound(candidate.digest);
    firstBound ??= bound;
    if (bound < bestBound) {
      best = { ...candidate, nonce };
      bestBound = bound;
    }
    tried++;
  }
  assert(best && bestBound <= 8192);
  return { ...best, firstBound, bestBound, tried };
}

function checkArithmetic() {
  const mask = (1n << 256n) - 1n;
  let lanes = 0n;
  for (let i = 0; i < 37; i += 2) lanes |= 127n << BigInt(7 * i);
  lanes &= mask;
  const vectors = [Buffer.alloc(32), Buffer.alloc(32, 255)];
  for (let i = 0; i < 1024; i++)
    vectors.push(crypto.createHash("sha256").update(String(i)).digest());
  for (const digest of vectors) {
    const x = BigInt("0x" + digest.toString("hex")) ^ mask;
    assert.equal(BigInt(digits(digest).sum), 112n + ((x & lanes) + ((x >> 7n) & lanes)) % 16383n);
  }
}

function traceSigning({ payload, msg, index, epochRoot, blockRoot, sourceKey, address }) {
  const wire = msg.toBoc();
  const env = loadMessage(Cell.fromBoc(wire)[0].beginParse());
  const body = env.body.beginParse();
  const request = body.loadBits(138);
  const proof = body.loadRef();
  body.endParse();
  assert(env.info.dest.equals(address));
  const digest = beginCell().storeInt(-239, 32).storeAddress(address).storeBits(request).endCell().hash();
  assert(digest.equals(payload.digest));
  assert.equal(proof.type, 3);

  let group = proof.refs[0];
  assert(group.hash(0).equals(blockRoot.hash(0)));
  for (let shift = 4; shift >= 0; shift -= 2) group = group.refs[(index >> shift) & 3];
  assert(group.hash(0).equals(sourceKey.hash(0)));
  const leafHash = group.hash(0).toString("hex");
  const observed = [];
  let groups = 0;
  while (group) {
    groups++;
    assert(!group.isExotic);
    for (const tip of group.refs.slice(0, 3)) {
      let cursor = tip, opened = 0;
      while (!cursor.isExotic) {
        assert.equal(cursor.bits.length, 0);
        assert.equal(cursor.refs.length, 1);
        opened++;
        cursor = cursor.refs[0];
      }
      assert.equal(cursor.type, 1);
      assert.equal(opened, tip.depth());
      observed.push(opened);
    }
    group = group.refs[3];
  }
  const { data, sum, checksum } = digits(digest);
  assert.deepEqual(observed, [...data, ...checksum].map(d => 127 - d));
  return {
    nonce: payload.nonce, keyIndex: index, network: -239, digest: digest.toString("hex"),
    dataDigits: data, checksumSum: sum, checksumDigits: checksum, observedDepths: observed,
    chainWrappers: observed.reduce((a, b) => a + b, 0),
    prunedEndpoints: observed.length, groupCells: groups, proofSteps: 3, bytes: wire.length,
    epochRoot: epochRoot.hash(0).toString("hex"), subtreeRoot: blockRoot.hash(0).toString("hex"), leafHash,
  };
}

module.exports = { prepareNonce, checkArithmetic, traceSigning };
