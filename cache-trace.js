const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

// Attribute gas between consecutive VM readings to the most recent instruction.
// Per-op totals include any implicit continuation or cell-loading charge in that interval.
function summarize(trace, row) {
  const ops = [];
  let op, limit;
  for (const line of trace.split("\n")) {
    if (line.startsWith("execute ")) op = line.slice(8);
    if (line.startsWith("changing gas limit to "))
      limit = Number(line.split(" ").pop());
    if (line.startsWith("gas remaining: ") && op) {
      ops.push({ op, remaining: Number(line.slice(15)), limit });
      op = undefined;
    }
  }
  if (!ops.length || row.exit !== 0) return null;
  const initial = row.credit ?? ops.at(-1).remaining + row.gas;
  const histogram = {},
    stages = {};
  let prev = 0,
    paths = 0,
    lastMark = 0;
  for (const step of ops) {
    const used = (step.limit ?? initial) - step.remaining;
    const delta = used - prev;
    if (delta < 0) throw Error("nonmonotone gas: " + row.label);
    prev = used;
    const mnemonic =
      step.op.split(" ")[0] === "implicit" ? step.op : step.op.split(" ")[0];
    const entry = (histogram[mnemonic] ??= { count: 0, gas: 0 });
    entry.count++;
    entry.gas += delta;
    let mark;
    if (row.threshold !== null && used <= row.threshold) {
      if (step.op === "HASHBU") mark = "dispatchStateRequestDigest";
      if (step.op === "PLDREFVAR" && ++paths === 3) mark = "cacheAndMembership";
      if (step.op === "BTOS") mark = "collect34Depths";
      if (step.op === "ACCEPT") {
        stages.compareDigestAndChecksum = used - delta - lastMark;
        lastMark = used - delta;
        mark = "accept";
      }
    }
    if (mark) {
      stages[mark] = used - lastMark;
      lastMark = used;
    }
  }
  if (row.threshold !== null) stages.afterAccept = prev - lastMark;
  if (prev !== row.gas)
    throw Error("trace / transaction gas mismatch: " + row.label);
  return { instructionsWithGasReading: ops.length, stages, histogram };
}

function writeProfile(out, rows, code, address) {
  const profiles = {};
  for (const row of rows) {
    const stats = summarize(
      fs.readFileSync(path.join(out, row.label + ".trace"), "utf8"),
      row,
    );
    if (stats) profiles[row.label] = stats;
  }
  const file = path.join(out, "Cached256.boc");
  fs.writeFileSync(file, code.toBoc());
  execFileSync("acton", [
    "disasm",
    file,
    "--show-offsets",
    "--show-hashes",
    "-o",
    path.join(out, "Cached256.tasm"),
  ]);
  const sha = (f) =>
    crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  const metadata = {
    acton: execFileSync("acton", ["--version"], { encoding: "utf8" }).trim(),
    node: process.version,
    masterchainBlock: 109640925,
    configSha256: sha("config-109640925.boc"),
    codeHash: code.hash().toString("hex"),
    address: address.toRawString(),
    profiles,
  };
  fs.writeFileSync(
    path.join(out, "profile.json"),
    JSON.stringify(metadata, null, 2) + "\n",
  );
}
module.exports = { writeProfile };
