# Reading 45 chain depths sequentially at w=64

The benchmark keeps the receipt profile's key, tree and signed-message formats, SHA-256, network and address binding, Merkle path verification and checksum. Changing the code changes the new wallet's address, which the client uses for signing. Measurements cover the local command and key accounting prototype built with Acton 1.2.1, the configuration at masterchain block 109640925 and a gas credit of 10,000.

| Keys per slot | Original Acton | Optimized Acton | Original specialized entry | Optimized specialized entry |
|---:|---:|---:|---:|---:|
| 4 | 10 406 | 9 631 | 10 234 | 9 459 |
| 16 | 10 670 | 10 015 | 10 498 | 9 843 |
| 64 | 10 952 | 10 159 | 10 780 | 9 987 |

The threshold includes `ACCEPT`. For all 24 combinations of verifier version, build, slot size and key consumption policy, the tests exercised a cache hit and promotion at three credit levels: the configured credit, the exact threshold and one unit below. Early `COMMIT` immediately after `ACCEPT` and conditional commit on rejection had identical acceptance thresholds. `measured/thresholds.json` lists total gas for successful paths. Each combination passed the original 51 scenarios. Additional batches of 54 runs each exercised the specialized entry with 64-key slots, different indices and nonces at the configured credit. This bytecode and configuration leave a margin of 13 gas in that profile.

## How the verifier collects depths

The first pass leaves references to all chain endpoints on the stack. After a raw `XCTOS`, the verifier takes three successive references from each full group with `LDREF` and follows the fourth to the next group. The final group must also contain three references. This preserves the shape check for all four exotic cell types in this TVM version. The reader executes 44 `LDREF` and 15 `PLDREFIDX` instructions in place of 59 `PLDREFIDX` instructions, saving 352 gas on the reads.

`REVX` reverses exactly 45 references. The second pass processes three blocks of 15. Each endpoint reaches the top of the stack once for `CDEPTH`. Then `BLKSWAP` moves the builder above the collected depths and 15 consecutive `STU` instructions store them in their original order. Replacing 45 `STUR` instructions with 45 `STU` saves another 360 gas on writes. The total difference also includes stack rearrangement, loop overhead, computation of expected digits and the layout of code cells.

The 43 expected data depths are the six-bit complements of the digest digits. Their sum is the checksum `S`. Together the two checksum depths encode `4095 − S`, which equals 1386 plus the sum of the 43 original digits. The digit sum is less than 4095. After adding neighboring digits through a mask of the even positions, each pair has weight 1 modulo 4095. This gives the same value in a fixed number of operations. `SDEQ` compares all 270 bits.

## Reproducing the benchmark

Run from the repository root with dependencies installed and `acton` on your `PATH`.

```sh
labdir=$(mktemp -d)
python3 research/depth-stack/run.py "$labdir"
node research/depth-stack/sample.js "$labdir/w64-h3-receipt-commit"
(cd research/depth-stack/probe && acton build && node check.js)
```

`run.py` generates separate contracts in the temporary directory from the `research/accept-policy` builds. It substitutes `cache-signature.tolk` only in the optimized verifier. Each profile directory contains the sources, the BoC in `build/Cached128.json` (the target name is inherited from the benchmark), the results and instruction traces. The standard build uses this BoC directly. The specialized build processes it with `research/native-depth/dispatch.js`. The hashes of both executables are in `measured/thresholds.json`.

The probe retrieves the entire 270-bit vector from the TVM and checks the ordering on 47 vectors. It separately checks the checksum on 68 digests, rejection of a change at each of the 45 positions, all four exotic types at the start, middle and end of the list, and rejection of depth 64 when writing a six-bit value.
