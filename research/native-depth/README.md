# Gas cost of native signatures over TON cells

With `w=128`, a 1,024-leaf root and two cached subtrees of 64 keys each, the minimum credit was **9,983 gas**. The external request authorizes an update to the counters. This benchmark covers authorization only, using local vectors and public test keys. It leaves fund transfers and root rotation to other work. The profile uses the project's native Winternitz-style construction. A separate `Wots16` benchmark covers standard SHA2 WOTS+.

## Threshold for one external message

The tests used Acton 1.2.1, TON Sandbox 0.45.0, the configuration at masterchain block 109640925 and basechain `gas_credit` of 10,000. They exercised keys in the current subtree and in the prefilled next subtree. The table gives the size of one slot. All thresholds include `ACCEPT`.

| Keys per slot | w=128, original build | w=128, optimized Tolk | w=128, Tolk with specialized external entry | w=64, Tolk with specialized external entry |
|---:|---:|---:|---:|---:|
| 1 | 9 909 | — | — | 10 178 |
| 4 | 10 191 | 9 609 | 9 437 | 10 442 |
| 16 | 10 455 | 9 891 | 9 719 | 10 724 |
| 64 | 10 719 | 10 155 | **9 983** | 10 988 |

For `w=256` and 64 keys per slot, the optimized standard Tolk build reduced the threshold from 9,698 to 9,390. Changing the code changes the contract hash. Before signing, the client derives the address from the corresponding StateInit and includes it in the digest. Reaching 9,983 for `w=128` requires processing the compiled code with `dispatch.js`. It moves the external method body to the beginning of the code and hands all other selectors to the original dispatcher with the selector intact. The script checks the Acton format, the method set and that decoding the external body is exactly reversible. The measured executable BoC, hashes before and after the transformation, and disassembly are in `measured/`.

## From command to ACCEPT

1. For key 17 and nonce 1, the client hashes an ordinary cell containing `GLOBALID`, the address and 138 command bits (epoch, seqno, index, deadline and nonce). The digest is `3f00f43752b0b828a9f45aa0ef36de26e869312542a09c6b9e3a8e3eb5c9f899`.
2. With three leading zero bits, the digest splits into 37 seven-bit digits, most significant first. Two checksum digits encode `S = Σ(127 − dᵢ)`. For each of the 39 digits `d`, the client inserts a pruned branch at chain position `d` and builds `127 − d` wrappers above it. Each endpoint retains the full chain's original level-0 hash and has a representation depth of `127 − d`.
3. Three endpoints form a group. The fourth reference leads to the next group. The signer constructs a type-3 MerkleProof against the cached root. The client-side check in `sign-trace.js` reads the serialized BoC, rebuilds the digest, follows the selected references, checks the subtree root and leaf hashes, opens every wrapper and checks each of the 39 depths. This signature contains 2,667 wrappers and 2,733 unique cells and takes 12,765 bytes.
4. The contract checks the command, deadline, domain, proof prefix and level mask, descends three levels to the leaf, reads 39 depths and compares the entire vector. After `ACCEPT` it updates the counters and advances the cache when crossing into the next block.

| Stage of the `hit-skip` VM trace | Stage gas | Cumulative gas |
|---|---:|---:|
| Entry, state and command through `HASHBU` | 1 050 | 1 050 |
| Cache selection, envelope, proof verification and three path references | 1 604 | 2 654 |
| Packing 39 depths into 273 bits through the first `BTOS` | 6 610 | 9 264 |
| Expected digits, checksum, `SDEQ` and checking the result | 693 | 9 957 |
| ACCEPT | 26 | 9 983 |
| Saving state and returning on a cache hit | 892 | 10 875 |

Moving into the adjacent block used 11,013 gas in total. A run from a clean initial state confirmed the threshold of 9,983. At 9,982 both operations exited with −14 before acceptance. The 43 scenarios cover skipped keys, block changes, replay, an empty cache, filling at deployment, a funded far jump, an incorrect checksum or domain, and incomplete disclosure of the first and last groups. With a credit of 10,000 an invalid signature can produce −14 because raising an exception also costs gas. At a diagnostic credit of 12,000 the same three invalid signatures produced 108. At both credits all three messages were rejected before `ACCEPT` and the account data was preserved.

## Optimization experiments

* `SDPFX` compares the stored 264-bit tag-and-hash prefix directly against the proof. At `w=128` with four keys per slot, this change alone saved 86 gas.
* `SDEQ` compares the ordered depths and both checksum digits in a single operation. This saved 106 gas in isolation while preserving the other length and structure checks.
* Unrolling the loop two groups at a time saved 38 gas on the same profile. Unrolling four groups added 219 gas, and full unrolling added 200. Code cell boundaries and jumps between cells affect the result.
* Let `x` be the 256-bit complement of the digest. Mask `M` selects the least significant seven-bit digit and every other digit after it. The sum is `112 + (((x & M) + ((x >> 7) & M)) mod 16383)`. Each paired position has weight 1 modulo 2¹⁴ − 1. The digit sum is below that modulus, and 112 accounts for the three complemented high padding bits. The tests compared boundary values and 1,024 deterministic digests against direct summation.
* Each of the four supported exotic cell types has at most two references. The verifier uses raw `XCTOS` and must read reference index 2 from every `w=128` group. Requiring that third reference excludes all four exotic types. Removing 13 explicit flag checks saved 208 gas. Substituting a pruned branch here produces VM exit code 9. An additional VM test substitutes each exotic type in the last group. Path nodes with a variable reference index retain the explicit ordinary-cell check. A new exotic type with three references would require revisiting this argument.
* With 64 keys per slot, putting the external method at the start of the code lowered the threshold from 10,155 to 9,983. The final dispatcher explicitly sets codepage 0 and compares the integer selector with −1. The earlier `dispatch-arity` variant in the matrix reached 9,949 using `INC` to recognize −1, with different behavior at an extreme integer selector. The final BoC uses exact comparison.
* Replacing indexed reads with sequential `LDREF` added 144 gas in this experiment. Reading the cache headers separately added 24. `CDEPTH` already reads a stored cell property. A parent's depth is one plus the maximum of its children's depths, so a group depth discards the other signed digits. An ordinary cell's hash also depends on the child hashes. The expected digest digits alone cannot determine it.
* A separate experiment restricted the highest digit and fixed `S`, reaching 9,706 gas for 64 keys per slot. That variant changes the set of eligible digests, requires a nonce search and uses 36 chains. Its security as a new signature scheme remains unproven. The 9,983 profile uses all 39 chains, the ordinary checksum and an unrestricted nonce.

For the same request at index 62, the first nonce produced 13,273 bytes and 2,860 cells. The wallet compared size estimates for 256 public digests and selected nonce 210 before creating the one-time signature. The result was 9,717 bytes and 1,971 cells. Both runs needed a credit of 9,983. The nonce changes the number of wrappers on the wire. The verifier still executes 39 depth reads.

## Reproducing the benchmark

Run `npm ci` at the repository root to install the dependencies from `package-lock.json`. The benchmark requires Acton 1.2.1 on your `PATH`.

```sh
cd research/native-depth
acton build
node benchmark.js
(cd lab/probe && acton build && node check.js)
```

The matrix of individual changes and combinations is saved to `lab/matrix.json`. Set a temporary directory to reproduce the full experiment. The scripts build profiles from the parent project's contract sources. Each variant tests a hit, promotion, an invalid signature, the exact hit threshold and one unit below it. The main `benchmark.js` also tests both sides of the promotion threshold.

```sh
export TON_GAS_LAB="$(mktemp -d)"
python3 lab/prepare.py
python3 lab/experiments.py
```

[TVM instructions](https://docs.ton.org/tvm/instructions) · [TVM gas rules](https://docs.ton.org/tvm.pdf) · [CDEPTH implementation](https://github.com/ton-blockchain/ton/blob/99143587e6babb2e577eadea0fc741cb1b413fab/crypto/vm/cellops.cpp#L1389) · [Cell types, references and depths](https://github.com/ton-blockchain/ton/blob/99143587e6babb2e577eadea0fc741cb1b413fab/crypto/vm/cells/DataCell.cpp#L145) · [Slice prefix comparison](https://github.com/ton-blockchain/ton/blob/99143587e6babb2e577eadea0fc741cb1b413fab/crypto/vm/cells/CellSlice.cpp#L880).
