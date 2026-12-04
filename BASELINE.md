# Gas cost of hash-based signature verification on TON

The two-level wallet has 1,024 keys. Its cache measurements and reproduction steps are in the [Cached256 report](CACHE.md).

This local Tolk prototype verifies a direct external message. Its only command authorizes advancing to the next `seqno`. It checks the deadline, index, digest, key membership and checksum before `ACCEPT`. The signer hashes a cell containing `GLOBALID`, the contract address and a reference to the request. The request contains three 32-bit fields for the sequence number, deadline and nonce. The state stores the type-3 prefix, the trusted 256-bit root and `seqno`. Valid starting indices for this command range from 0 to 1007.

## Results

Each profile uses three independent fixtures starting at indices 0, 721 and 1007. The table gives the minimum initial credit needed to execute `ACCEPT` and the total compute gas. Message size includes the complete external BoC. Ranges cover the measured inputs.

| Profile | Credit | Total gas | Size in bytes | Cell count |
|---|---:|---:|---:|---:|
| Native256, `CTOS` on groups | 9 968 | 10 781 | 16 420–22 540 | 3 639–5 169 |
| Strict256, explicit ordinary-cell check on groups | 10 472 | 11 285 | 19 480–20 500 | 4 404–4 659 |
| Native128, explicit check | 11 441 | 12 254 | 12 504–13 520 | 2 615–2 869 |
| Native64, explicit check | 12 555 | 13 368 | 7 884–8 892 | 1 406–1 658 |
| WOTS+ SHA2-256, w=16 | 524 538–566 298 | 525 351–567 111 | 5 098–5 132 | 68–69 |

With the original configuration the TVM accepted Native256 at all three addresses, incremented `seqno` by one and rejected replay. The compute fee was 718,734 nanoton. Total transaction fees ranged from 26,004,602 to 36,204,602 nanoton, including the cost of the large incoming message under the fixture account conditions. The other profiles exhausted their credit with VM exit code −14.

## Native256 trace

For index 0 with a credit of 10,000, the trace gives the following cumulative costs.

| Trace boundary | Cumulative gas | Gas for this stage |
|---|---:|---:|
| Dispatcher, state, request and `HASHBU` of the signed context | 1 332 | 1 332 |
| Proof header, mask, five path steps and end of envelope | 3 236 | 1 904 |
| Packing 34 depths into a builder through the final `STUR 8` | 9 211 | 5 975 |
| Building expected digits, checksum and comparison | 9 942 | 731 |
| ACCEPT | 9 968 | 26 |
| Saving state and returning | 10 781 | 813 |

## Signature constructions

`Wots16` verifies 67 WOTS+ chains using RFC 8391 with `n=32`, `w=16` and SHA-256. The test uses an all-zero public seed. Each OTS address includes the key index, chain number, step and `keyAndMask`. The Merkle commitment binds all 67 endpoints in order. A separate JavaScript implementation using `node:crypto` generates the vectors. Interoperability with an external XMSS reference package remains to be tested. [RFC 8391](https://www.rfc-editor.org/rfc/rfc8391)

`Native64`, `Native128` and `Native256` implement the experimental Winternitz-style scheme from the project specification. Each chain consists of ordinary cells. The signer replaces a node with a mask-1 pruned branch. The contract reads the representation depth using `CDEPTH`. The envelope carries a type-3 Merkle proof with five levels and four references per node. In the leaf, the first three references of each full group lead to endpoints. The fourth continues the list. `Native256` uses `CTOS` on groups beneath a verified root and assumes a well-formed tree at enrollment. `Strict256` uses `XCTOS` to check each group's exotic flag. Both reject the test case that prunes an entire leaf while preserving the root. The cryptographic security of the construction and the equivalence of the two verifiers across all permitted exotic cells remain open questions.

At `w=256` the theoretical maximum is 8,415 revealed chain wrappers before adding the tree and envelope. The configuration limits a message to 8,192 cells. The successful cases establish the threshold for those particular requests. Delivery for an arbitrary digest and the gas budget of a complete wallet still need separate verification.

## Reproducing the benchmark

The measured environment used Acton 1.2.1, Node.js 24.22.3, `@ton/core` 0.63.1 and `@ton/sandbox` 0.45.0. Run the following from the project directory in that environment.

```sh
export PATH="/workspace/bin:$PATH"
npm ci
npm test
npm run trace
```

`npm test` builds each contract with Acton and runs transactions in TON Sandbox. The benchmark loads the saved BoC of the configuration governing basechain execution at masterchain block 109640925 on December 4, 2026 at 16:20:19 Moscow time. The file's SHA-256 is `1e54a1d7acaa8eb0dae72836c116b637d13c31efd935322268a9d1a171535fd9`. Configuration parameter 21 sets `gas_credit` to 10,000 and `gas_limit` to 1,000,000. [Block configuration](https://toncenter.com/api/v2/getConfigAll?seqno=109640925)

Each valid input first runs against the original configuration. A binary search then varies only `gas_credit` in parameter 21, holding the address, code, state and message fixed. For WOTS+, the experimental credit exceeds 65,535, the upper limit of the serialized compute-phase `gas_credit` field. The benchmark reads TVM success and gas consumption from the emulator log and explicitly sets the next state for the stale-`seqno` test. The `vmOnly` flag identifies these records. The other profiles produce serializable transactions when credit is sufficient.

`results.json` contains the scenario results. `native256-trace.txt` and `native256-external.boc` correspond to the first successful case at the original credit. The tests also cover an altered request, another network ID, an incorrect root or checksum, expiry, replay, a missing envelope and a hidden leaf.

All fixture secrets are public and deterministic. The negative tests deliberately construct incompatible signatures. Each test builds one actual OTS key and the full path for the chosen 10-bit index. Test commitments represent sibling subtrees. The benchmark starts an active account with 100 TON in the local emulator. This prototype covers authorization only. Funds transfers, epoch rotation and a persistent signer journal are outside the scope of this benchmark.
