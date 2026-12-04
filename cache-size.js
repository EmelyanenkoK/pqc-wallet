// Fixed Cached256 external-in format, initialized account, no StateInit.
// This upper bound assumes all cells are distinct, including the body/root.
function externalCellBound(digest) {
  let sum = 0;
  for (const byte of digest) sum += 255 - byte;
  const checksumWrappers = 510 - (sum >> 8) - (sum & 255);
  const grouping = 12,
    endpoints = 34,
    pathAndSiblings = 12;
  return (
    sum + checksumWrappers + grouping + endpoints + pathAndSiblings + 1 + 2
  );
}

// Compare public hashes. The caller creates the OTS witness only after selection.
function prepareNonce(start, makeRequest, candidates = 1) {
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start > 0xffffffff ||
    !Number.isSafeInteger(candidates) ||
    candidates < 1
  )
    throw new RangeError("Invalid nonce range");
  let best,
    firstBound,
    bestBound = Infinity,
    tried = 0;
  for (let nonce = start; nonce <= 0xffffffff; nonce++) {
    const candidate = makeRequest(nonce);
    const bound = externalCellBound(candidate.digest);
    firstBound ??= bound;
    if (bound <= 8192 && bound < bestBound) {
      best = { ...candidate, nonce };
      bestBound = bound;
    }
    tried++;
    if (best && tried >= candidates) break;
  }
  if (!best) throw new Error("No suitable nonce remains for this request");
  return { ...best, tried, firstBound, bestBound };
}

module.exports = { externalCellBound, prepareNonce };
