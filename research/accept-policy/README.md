# Recording a spent OTS key when a command is rejected

`Receipt128.tolk` verifies a signature against the wallet's current tree and records one-time key consumption independently of command success. The original signed format binds the network, wallet address and all 138 request bits. At `w=128` it uses 37 digest digits and two checksum digits. The prototype checks authorization and updates the accounting state. The benchmark exercises no transfers.

## What the wallet pays for

Before `ACCEPT`, the contract authenticates the proof against the cached root, verifies the leaf position and checks that the index is above or equal to the floor and eligible for ordinary commands. It checks signature completeness and binds the network and address. The contract also validates the full envelope at this stage so that appending stray bits to a valid signed command cannot turn it into a wallet-funded rejection. Admission requires all authorization checks to pass.

After `ACCEPT`, the contract sets the index floor to `key + 1` and advances the cache if necessary. It writes that state to `c4` with the previous command counter. `COMMIT` saves `c4` and the empty action list `c5`. The contract then checks the signed epoch, sequence number and deadline. On failure it returns code 111 with no outgoing messages. On success it increments the command counter. Expiry and sequence errors follow the same accounting rules for external commands and funded internal commands with full Merkle verification.

A stale or future `seqno`, or even a misdeclared epoch, can therefore consume an eligible key **only with a valid signature from the currently authorized tree**. Each new epoch needs fresh keys. Using a high index consumes the entire skipped prefix under the wallet's monotonic index rule. The state stores a single floor. It cannot track a signature that never reaches the contract. If a cache slot is empty, the client can populate it and resubmit the same signed BoC.

`receipt-commit` commits the key before processing the command contents. In `receipt`, the metadata checks operate on an already validated format and always return a result. The contract uses that result to choose the new state and separately commits a paid rejection. This saves gas on valid commands. Early `COMMIT` is simpler when adding arbitrary action parsing that can throw. It preserves the committed state across a later compute-phase exception. Actual transfers and action-phase failures require separate checks.

## Measurements

The tests used Acton 1.2.1, TON Sandbox, the configuration from masterchain block 109640925 and basechain `gas_credit` of 10,000. For each variant the tests exercised a current-slot hit and promotion to the next slot at the configured credit, the exact threshold and one unit below. Isolated initial states allow comparison of the credit for a single operation. All variants use the same command sequence. Changing the code changes the address, so the BoCs and total fees can differ.

The root covers 1,024 leaves, with two cache slots of 64 keys each and `w=128`. The thresholds include `ACCEPT`.

| Checks deferred until after `ACCEPT` | Acton | Specialized entry point |
|---|---:|---:|
| Original implementation | 10 155 | 9 983 |
| Deadline | 10 025 | 9 853 |
| Sequence number only, with an explicit epoch check before `ACCEPT` | 10 217 | 10 045 |
| Sequence number and deadline, with epoch checked before `ACCEPT` | 10 087 | 9 915 |
| Epoch, sequence number and deadline, original format | **9 947** | **9 775** |
| Same three checks, with the key index first in a new format | 9 937 | 9 765 |

Comparing the signed, serialized epoch and sequence number together saves gas. Splitting that field to check the epoch early takes additional operations. Reading the entire request as a 138-bit integer and reparsing the original slice yielded 9,809 gas in the specialized build. Moving the key index to the start of the signed body saved another 10 gas and requires a different encoder. `Receipt128.tolk` keeps the original format.

Deferring checks frees pre-accept credit. On a current-slot hit in the standard build, total compute gas was 11,047 for the original version, 11,225 for the conditional write and 11,851 for early `COMMIT`. One expired signed request in the standard early-commit build used 11,272 compute gas and incurred a total fee of 0.019125069 TON. These values apply to this fixture. Resubmitting the same BoC failed before `ACCEPT` and produced no new transaction. The next key successfully used the previous `seqno`.

At `w=64` with one key per slot, deferring the epoch, sequence and deadline checks reduced the specialized entry threshold from 10,178 to 9,970. Another variant clears the spent slot and checks ordinary-command eligibility and the index floor on every fill, including the funded far path. Its threshold was 9,780. This design must start with an empty cache at deployment and ensure every slot is either empty or contains an eligible one-time key. Moving those checks to fill time does not directly extend to a multi-leaf subtree. With `w=64` and 64 keys per slot, deferred validation required 10,780 gas.

## Reproducing the benchmark

Install the dependencies from `package-lock.json` in the repository root and put Acton 1.2.1 on your `PATH`. Run the following from the root.

```sh
(cd research/accept-policy && acton build)
python3 research/accept-policy/run.py "$(mktemp -d)" --only receipt-commit
```

Omit `--only` to run the full matrix. `build.py` creates a separate Acton directory for each configuration. `check.js` saves the traces, threshold, total compute gas, state changes and fees. The standard BoC compiled from `Receipt128.tolk` is bit-for-bit identical to the `receipt-commit` variant at `w=128` and height 3. Selected traces and results are in `measured/`.

[TVM COMMIT semantics](https://docs.ton.org/tvm/instructions#commit) · [TVM commit implementation](https://github.com/ton-blockchain/ton/blob/99143587e6babb2e577eadea0fc741cb1b413fab/crypto/vm/vm.cpp#L548).
