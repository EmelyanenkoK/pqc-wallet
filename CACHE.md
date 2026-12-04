# Subtree caching for external message authorization on TON

`Cached256` verifies a direct external command using a native Winternitz-style signature over TON cells at `w=256`. The contract stores the epoch root for 1,024 keys and two MerkleProof headers for blocks of 64 keys. It verifies the upper two levels of the four-way tree when filling the cache and the lower three levels on each external request. The verifier checks the cell type of the envelope, each revealed path node and every chain group.

## Measurements

The benchmark used Acton 1.2.1, `@ton/sandbox` 0.45.0 and the configuration from masterchain block 109640925. The prototype command authorizes a counter update. The original configuration sets the credit to 10,000. The boundary tests varied only the credit, testing 9,698 and 9,697. At 9,697 both external paths exhausted their gas before acceptance.

| Scenario | Gas through `ACCEPT` | Total compute gas |
|---|---:|---:|
| Sign with a key in the current block, including skipped indices | 9 698 | 10 590 |
| Sign with a key in the next block and advance the window | 9 698 | 10 728 |
| Fill an empty cache with an internal message | — | 4 309 |
| Preload the next block with an internal message | — | 4 327 |
| Repeat the preload for the same block | — | 2 748 |
| Relay a funded command that skips an entire block | — | 13 862 |

The internal-message rows measure the wallet's transaction. The sender pays separately for its own transaction. The two slots, root and counters occupy 870 bits in one cell. Commitments represent the unopened sibling branches in the fixture. All exercised keys have actual OTS chains generated from distinct secrets.

### Gas savings by implementation step

| Implementation | Current block | Next block |
|---|---:|---:|
| First working implementation, diagnostic credit of 60,000 | 10 604 | 10 715 |
| Compact inline request, selective state reads and an assembly loop for checking depth bytes | 9 912 | 10 013 |
| Replace `SWAP` and `OVER` in the loop with `TUCK` | 9 714 | 9 815 |
| Use the same computation for both slot offsets and two-bit path digits | 9 750 | 9 750 |
| One modular reduction for the sum of 32 bytes | 9 698 | 9 698 |

The last two changes target the more expensive branch. Reading the index two bits at a time directly from the payload took 9,754 gas in a separate test. The contract retains the integer index.

| Stage of a successful external message trace | Gas |
|---|---:|
| Dispatcher, state, context, deadline, counters and digest | 1 222 |
| Slot selection, Merkle proof verification and path to the key | 1 672 |
| Reading 34 representation depths into a byte buffer | 6 109 |
| Comparing the digest and checksum | 669 |
| ACCEPT | 26 |
| Saving state after acceptance | 892 or 1,030 |

## State and messages

Both cache entries can be empty at deployment. An initial internal message with StateInit and a proof for block 0 fills the first slot. Both counters start at zero. In wire order, the state stores `epoch:uint32`, `seqno:uint32`, `next_leaf_index:uint10`, `base_block:uint4` and three 264-bit headers for the current, next and master roots. A populated header contains tag 3 and a 256-bit hash. An empty header contains only zero bits. The format assumes a valid initial state. Monotonic indices allow up to 1,008 successful ordinary commands per epoch, so `seqno` stays within its field width.

The external message carries 138 bits (epoch, seqno, key index, valid_until and nonce) and one reference to a type-3 MerkleProof. The digest binds the actual `GLOBALID`, the wallet address and all request bits. The contract checks that the index is in range, is at least `next_leaf_index` and belongs to the current or next block. Signature verification finishes before `ACCEPT`. On success, `seqno` advances by one and `next_leaf_index` becomes the used index plus one. Indices 1008–1023 are reserved. This prototype's external command consumes a key. Transfers and epoch root rotation are outside its scope.

**Cache fill** (`0x43414348`) takes `epoch:uint32`, `block:uint4` and a reference to the upper MerkleProof. Any sender can fund a fill for the current or next slot. Verification starts at the stored root and follows the block position. An identical fill preserves the data. A foreign root or an attempt to evict a populated entry fails. A client waiting for an empty slot to be filled can retain the valid external message and retry it afterward.

**Far jump** (`0x46415243`) takes the same fields and a second reference to the ordinary signed command body. This path recovers from skipping several blocks. The relayer pays for the two upper levels, the three lower levels and the full signature check. The proposed cache stays local until authorization succeeds. The contract saves the window and counters atomically. Successful internal paths require no `ACCEPT`.

## Signature size

The number of imported cells can dominate the size and total fee of an external request. The `cache-size.js` module estimates the cell count from the public digest before OTS signing. For this format its conservative worst-case estimate is 8,476 cells against a limit of 8,192. The nonce selection option compares eligible candidates using this estimate. If the range is exhausted, it reports an error before signing.

For the reference request, the first nonce had an estimated 4,141 cells. The best of 256 candidates had an estimated 3,376. The resulting signed BoC occupied 3,375 cells and 15,153 bytes and required the same 9,698 gas to verify. This measurement covers a single request. The client fixes the deadline and the user's intended action before searching for a nonce. A real wallet client also needs a durable journal of one-time keys. All benchmark keys are public fixtures, including those used in negative tests.

## Reproducing the benchmark

In the measured environment, run these commands from `/workspace/hash-wallet`.

```sh
export PATH="/workspace/bin:$PATH"
npm run cache
```

`npm test` also runs the earlier comparison benchmark. `npm run cache` rebuilds the contract and writes the results to `cache-profile`. Set `CACHE_REPORT` to choose another output directory.

- `results.json` records the outcome, initial credit, threshold, total gas, message size, cell count, depth, compute fee and total fee in nanoton.
- `profile.json` records versions, code and configuration hashes, cost by stage, and instruction counts and costs for successful scenarios. The intervals between successive gas readings include cell loading.
- The `.trace` files contain VM traces with remaining gas and offsets. `Cached256.tasm` maps offsets to disassembled code, and `Cached256.boc` holds the measured bytecode.
- `hit-skip.boc`, `promote.boc`, `fill.boc` and `far-command.boc` contain benchmark messages. `nonce.json` records the size-based nonce selection.

The tests cover cold-cache deployment, retrying the same BoC after a fill, crossing a block boundary, skipping indices, stale requests and replay. They also cover the wrong address or network, a corrupt checksum, a pruned leaf with the same root, the wrong epoch or root, a reserved index, an invalid far jump and preservation of account data on rejection. These measurements describe local execution of this specific bytecode. Cryptographic analysis of the experimental scheme and an audit of a complete wallet remain separate tasks.
