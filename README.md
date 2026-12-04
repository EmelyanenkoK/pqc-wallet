# TON wallet with post-quantum hash-based signatures

This TON wallet prototype uses post-quantum hash-based signatures. The owner signs each command with a one-time key. The contract verifies the signature and checks that the key belongs to the wallet's Merkle tree.

## Getting started

The local TON Sandbox example fills the cache, signs a command, saves the external message to a file and submits it to the contract. It then shows what happens to a key when its signed command expires. The benchmark uses public test keys. The separate `PqcWallet` contract can send a signed internal message carrying TON, a body and a StateInit. Epoch root rotation is still an open task.

### 1. Set up the environment

The tested versions are Acton 1.2.1, Node.js 24 and Python 3.12. Install the Acton binary for your platform on your `PATH`. Run the following commands from the repository root in the same shell. [Acton 1.2.1 release](https://github.com/ton-blockchain/acton/releases/tag/v1.2.1)

```sh
acton --version
npm ci
```

### 2. Build the wallet and sign a command

This example uses the standard Acton build, Winternitz parameter `w=64` and four keys per cache slot. The `receipt-commit` profile records the key as spent as soon as the contract accepts the message.

```sh
lab=$(mktemp -d)
profile="$lab/w64-h1-receipt-commit"

python3 research/accept-policy/build.py "$lab" 64 1 receipt-commit
cp research/depth-stack/cache-signature.tolk "$profile/contracts/cache-signature.tolk"
(cd "$profile" && acton build)
node examples/local-command.js "$profile"
```

The first build generates the source for the selected parameters. The second includes the optimized verifier for all 45 chains. The script starts an active test account with an empty cache, fills the first slot with an internal message and sends two external commands. [Example script](examples/local-command.js)

```text
valid   [exit, seqno, next_key] [ 0, 1, 1 ]
expired [exit, seqno, next_key] [ 111, 1, 2 ]
```

The first command uses key 0 and advances the command counter `seqno` to 1. The second uses key 1 and expires before execution. The contract records the key as spent and returns exit code 111. The next command must use **key 2 and the same seqno of 1**. The file `$profile/example-command.boc` contains the complete first signed external message as a TON Bag of Cells (BoC).

### 3. Measure gas and inspect the trace

```sh
node research/accept-policy/check.js "$profile" 64 1 receipt-commit raw
cat "$profile/acton/hit-9631.trace"
```

This build needed **9,631 gas** to execute `ACCEPT` both on a cache hit and when moving into a prefilled next slot. Both messages ran out of credit at 9,630. A successful cache hit used **11,517 gas** in total. The wallet pays for execution after `ACCEPT`. These measurements use the configuration at masterchain block 109640925, with `gas_credit = 10,000`. [Thresholds for all builds](research/depth-stack/measured/thresholds.json)

| Command | What it checks |
|---|---|
| `python3 research/depth-stack/run.py "$lab"` | Compares the original and optimized verifiers for slots of 4, 16 and 64 keys with standard and specialized entry points |
| `(cd research/depth-stack/probe && acton build && node check.js)` | Checks the order of the 45 digits, the checksum and the cell depth limits |
| `npm test` | Runs the baseline benchmarks, including SHA-256 WOTS+ at `w=16`, and the `Cached256` wallet tests |

### Transfer TON, mint a jetton and send it

On the public TON testnet, one PQC wallet sent itself 0.01 TON, deployed a jetton master, minted 100 PQT to itself and sent 25 PQT to a second owner. The two jetton wallets then held 75 and 25 PQT. Each of the four external commands used 12,205 gas in the compute phase. A Sandbox trace using the testnet configuration measured 9,711 gas through `ACCEPT` against a credit of 10,000. The four submitted BoCs ranged from 7,282 to 9,519 bytes. [Testnet wallet](https://testnet.tonviewer.com/kQDU52R5t7-EgzkLN0z2aP3BfKMSk6YqLQnKk2WrZLtjgi3c) · [Jetton master](https://testnet.tonviewer.com/kQBJpJ70ghKYRTqvM6k1fQtsKSow_boGUGv_dBh9tTiB6dGq) · [Addresses, transaction hashes and message sizes](testnet/receipts.json)

Run the same scenario in Sandbox with a fresh random key and the current testnet configuration.

```sh
lab=$(mktemp -d)
acton build PqcWallet
acton new "$lab/jetton" --template jetton
(cd "$lab/jetton" && acton build)
curl -fsS https://testnet.toncenter.com/api/v2/getConfigAll -o "$lab/config.json"
node testnet/check.js "$lab/config.json" "$lab/jetton/build"
```

For a public run, keep a separate private directory on persistent storage. The commands below create an Acton v4r2 sponsor wallet that sends 0.38 test TON to the PQC wallet for deployment and subsequent operations. If the faucet is unavailable, send 0.5 test TON to the address shown by `acton wallet list`. The sponsor also receives the 25 PQT.

```sh
run=$(mktemp -d)
cp Acton.toml "$run/"
(cd "$run" && umask 077 && acton wallet new --name testnet-sponsor --version v4r2 --local --secure=false --json && acton wallet airdrop testnet-sponsor --net testnet)
node testnet/live.js "$run" "$lab/jetton/build"
```

Keep `$run` private. It contains the sponsor mnemonic, a separate 32-byte PQC wallet seed, key index reservations and signed messages. After a network failure, retry with the same directories. The client checks the network genesis, uses the testnet TON Center endpoint and waits for each step to be confirmed. This demo enrolls eight independent one-time keys. [Public testnet script](testnet/live.js) · [Command and signature construction](testnet/demo.js)

## Protocol

**Keys and state.** The epoch root commits to a tree with 1,024 leaves and four children per internal node. Each leaf represents one one-time key. Ordinary commands can use indices 0–1007. The last 16 are reserved. The contract stores the root, epoch, `seqno`, minimum eligible index `next_key` and two proof headers, one for the current subtree and one for the next. The subtree size determines how frequently the cache needs a refill.

**Signed data.** In the research benchmark, the external message body carries 138 command bits and one reference to a native TON `MerkleProof`. The signer hashes the representation of an ordinary cell containing the following fields in wire order.

```text
GLOBALID:int32 | wallet_address:MsgAddressInt | epoch:uint32 | seqno:uint32 |
key_index:uint10 | valid_until:uint32 | nonce:uint32
```

In `PqcWallet`, the digest cell also references the complete outgoing `MessageRelaxed`. The external body carries the same 138 bits and two references in order, first the outgoing message and then the Merkle proof. The signature covers the destination, amount, body, bounce flag and StateInit. After checking the encoding, signature, sequence and expiry, the contract calls `SENDRAWMSG` with mode 3. If the action is skipped for lack of funds, the key and sequence number may still be consumed. The client checks the outgoing message and the result at its destination. [Wallet contract with transfer support](contracts/testnet/PqcWallet.tolk)

The contract supplies the network ID and its own address. The deadline is a Unix timestamp in seconds. A command is valid while `now < valid_until`. The client can vary `nonce` to find a smaller proof for the same command.

**Signature verification.** The main profile encodes the 256-bit digest as 43 base-64 digits, most significant first, followed by two digits for the checksum `S = Σ(63 − dᵢ)` over the 43 digest digits. For each of the 45 digits `d`, the signer replaces the chain node at position `d` with a pruned branch and keeps `63 − d` wrapper cells above it. The chain endpoint retains its original level-0 hash. The contract verifies the path from the cached root to the leaf, reads all 45 depths with `CDEPTH` and compares every digit, including both checksum digits. This is an experimental adaptation of the Winternitz construction to TON cells. The repository also includes a separate RFC 8391 WOTS+ verifier for comparison. [Native verifier](research/depth-stack/cache-signature.tolk) · [WOTS+ profile](contracts/Wots16.tolk)

**Key consumption.** Before `ACCEPT`, the contract checks key eligibility, message shape, signature and Merkle proof. The `receipt-commit` profile then sets `next_key = key_index + 1`, advances the cache if necessary and runs `COMMIT` with the previous `seqno` and an empty action list. An incorrect epoch, sequence number or deadline produces exit code 111 with the key already spent. On success, `seqno` advances by one. The index floor increases monotonically. Using key 17 also closes every lower index. [Acceptance rules and test results](research/accept-policy/README.md)

**Cache fills.** Any sender can fund an internal `FILL` message (`0x43414348`) carrying a key block number and a proof from the epoch root. The contract accepts fills for the current or next slot, so a client can populate the next slot in advance. A funded internal `FAR_COMMAND` (`0x46415243`) can move beyond both slots by supplying the upper proof and the original signed command. [Benchmark message builder](research/accept-policy/fixture.js) · [Two-level cache design](CACHE.md)

## Safe use

1. **Use each key once.** Reserve the index in a durable journal **before signing**. Coordinate indices across every process and device that signs for the same wallet. After a crash or a restore from backup, treat any index with uncertain status as spent. The on-chain counter cannot account for signatures that have yet to reach the contract.
2. **Keep the signed BoC for retries.** If the message is lost or its cache slot is empty, check the state, fill the slot if necessary and resubmit the same BoC while the index is eligible. Changing the deadline, `nonce`, `seqno` or any other signed field requires a fresh key. Evaluate nonce candidates using the public digest before producing a single signature.
3. **Account for delivery order.** Anyone who receives the BoC can submit it. A valid signature from an eligible key in the current tree can consume the key and incur a fee even with a future `seqno` or an incorrect epoch. After exit code 111, read `seqno` and `next_key` again. Start each epoch with independent one-time keys.
4. **Use public fixture keys only in Sandbox.** Anyone can reproduce these vectors from public data. Use with funds requires independent secrets, a durable signer journal and separate cryptographic analysis of the native scheme. The gas thresholds apply to the measured bytecode and TVM configuration. [Fixture key generator](vectors.js) · [Baseline measurements](BASELINE.md) · [Optimized verifier tests](research/depth-stack/README.md)

## Cryptography and related implementations

- **WOTS+ and XMSS.** Section 3.1 covers Winternitz chains, the checksum and one-time signature verification. The following section combines those keys in a Merkle tree. [RFC 8391](https://www.rfc-editor.org/rfc/rfc8391.html#section-3.1) · [XMSS reference implementation](https://github.com/XMSS/xmss-reference)
- **Signer state management.** Guidance on stateful hash-based signatures and preventing one-time key reuse. [NIST SP 800-208](https://csrc.nist.gov/pubs/sp/800/208/final)
- **Ethereum and Solidity.** QuipNetwork implements hash-based signature verification, including WOTS+. The Winternitz wallet combines an ERC-4337 account, Solidity verification, a client-side key journal and rotation. [QuipNetwork](https://github.com/QuipNetwork/hashsigs-solidity) · [Winternitz wallet architecture](https://www.winternitz.app/docs/architecture) · [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337)
- **TON primitives.** Native Merkle proofs, pruned branches and TVM instructions. [Merkle proofs](https://docs.ton.org/foundations/serialization/merkle) · [Pruned branches](https://docs.ton.org/foundations/serialization/pruned) · [TVM instructions](https://docs.ton.org/tvm/instructions)
