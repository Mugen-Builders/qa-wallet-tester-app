# Build, run and configure

Everything here uses cartesapp (builds), the Cartesi CLI (devnet), `cartesi-machine` and `jq`.
There are no helper scripts.

## Prerequisites

| tool | version | used for |
|---|---|---|
| Docker with `linux/riscv64` emulation (`docker/setup-qemu-action` on CI, `binfmt` locally) | any recent | `cartesapp build` builds the drives from the `Dockerfile` |
| cartesapp | `1.6.0` (`pip install "cartesapp[dev]@git+https://github.com/prototyp3-dev/cartesapp@v1.6.0"`) | builds, boots and stores the templates |
| `cartesi-machine` + kernel | emulator `0.23.0`, `linux-6.5.13-ctsi-2-v0.21.0` (machine-linux-image; at `/usr/share/cartesi-machine/images/linux.bin`) | the template build, `tests/machine`, manual snapshot work |
| Cartesi CLI | `2.0.0-beta.1` (requires emulator `^0.23.0`) | run, send, deposit, status, foreclose, withdraw, address-book on its devnet (see [Addresses](#addresses)) |
| Foundry `cast` | `1.4.x` | encoding inputs ([inputs.md](inputs.md)) and the tests |
| `jq` | any | the accounts-drive index check below |

## Build the template

```sh
make image               # cartesapp build --machine-config ram_image=/usr/share/cartesi-machine/images/linux.bin:
                         # root.ext2 + app.sqfs from the Dockerfile, then boots and stores .cartesi/image
cartesi-machine-stored-hash .cartesi/image   # template hash
```

`cartesi.toml` declares the state as one 64 MiB NVRAM (`[nvrams.state]`, `/dev/uio0`: a UIO
range with no page cache and no filesystem), so a plain build produces a template that
already contains the state range. The emulator places NVRAMs after the last flash drive, each
aligned to its own length: with the current root and app drives `state` lands at `0x8c000000`
(the sequencer variant adds the 4 KiB `config` range at `0x90000000`, [sequencer.md](sequencer.md)).

Template hashes with the pinned stack (`cartesapp build`, libcma alpha.11, state layout version 1
with the meta page and nonce table): see the end of this page. The builder writes the
`[machine.env]` exports into the machine's init script, so a hand-booted machine hashes
differently; `make image` / `make seq-image` are the reference.

### Check the accounts-drive start index after every build

The accounts drive is the 4 MiB prefix of the `state` NVRAM (`accounts_drive = true`,
`accounts_drive_size = "4Mi"`: `2^17` accounts of one 32-byte leaf). The withdrawal config's
`accounts_drive_start_index` is the NVRAM start divided by `2^22`; the CLI reads it from the built
machine, and `tests/`, the e2e deployment and CI pin it at **560**. It depends on the drive sizes,
so re-check it whenever the root or app drive changes size class:

```sh
start=$(jq -r '(.config // .).nvram[] | select(.label == "state") | .start' .cartesi/image/config.json)
echo $((start >> 22))                     # 560
```

CI runs this same check (`ACCOUNTS_DRIVE_START_INDEX` in the workflow) and fails when it differs.

## Run on the devnet

```sh
cartesi run --epoch-length 10 --claim-staging-period 0      # anvil + node (Docker compose), everything behind http://127.0.0.1:6751
cartesi status                                               # machine hash, app address, status
```

`cartesi run` deploys with `[withdrawal]` (guardian = anvil account 0, the output builder) and the
accounts drive marked on `[nvrams.state]` (`2^17` accounts of one 32-byte leaf, the start index
read from the machine). For another chain edit the `[machine.env]` addresses, the builder and the
guardian. The CLI's own schema is strict: `cartesapp`-only keys (`builder` on an NVRAM, the old
`[withdrawal.config]`) make it refuse the file.

Checked by hand with CLI 2.0.0-beta.1 (SDK `0.12.0-beta.1`) on 2026-12-04, classic template
`0x9030…c286`: the app deploys with `accounts_drive_start_index` 560 and `log2_max_num_of_accounts`
17; a `cartesi deposit erc20 1 --token <TestUsdc>` (mint to the sender first, devnet account 8 holds
none) is credited (`ledger_getBalance` = 1000000); `cartesi send 0xdeadbeef01 --encoding hex` comes
back as a notice; `WithdrawErc20` emits the `transfer` voucher. The emergency path works from the
NVRAM accounts drive: after an accepted claim,

```sh
cartesi foreclose -y                          # signs as the guardian (anvil account 0)
cartesi withdraw --account 0x<user> -y        # replays the inputs, proves the account, pays out
```

paid the account's remaining 600000 units of TestUsdc to the user on-chain.

## Addresses

Devnet defaults are the rollups-contracts `v3.0.0-beta.1` devnet (`deployments/31337` of its anvil
dump, `make seq-deps`), the same as the sequencer's, cartesapp 1.6.0's and the Cartesi CLI
2.0.0-beta.1's devnet (`cartesi address-book` prints the same addresses). The ledger token
defaults to **TestUsdc** `0xdCA18148a57e1A3891114a418aF219e7cB6e321e` (what the USD withdrawal
builder pays out).

CLI 2.0.0-beta.0 is not usable with these defaults: its devnet deployed rollups-contracts
alpha.10 with other addresses, so a template built here ignored its portals' deposits. Use beta.1.

| env (`[machine.env]`) | default | meaning |
|---|---|---|
| `QA_TOKEN` | TestUsdc | the ERC-20 whose balances are the accounts drive; pinned in the state at genesis (the sequencer variant takes it from the `config` range) |
| `QA_ETHER_PORTAL`, `QA_ERC20_PORTAL`, `QA_ERC721_PORTAL`, `QA_ERC1155_SINGLE_PORTAL`, `QA_ERC1155_BATCH_PORTAL` | beta.1 devnet | deposit senders |
| `QA_LOG` | 1 | stderr logging |
| `QA_STATE_DEVICE` | `/dev/uio0` (argv[1] wins) | the state range: accounts drive, both ledgers, meta page, nonce table |
| `QA_SINGLE_ACCOUNTS`, `QA_REGION_A_LENGTH`, `QA_REGION_B_LENGTH`, `QA_REGION_C_LENGTH`, `QA_MULTI_ACCOUNTS`, `QA_MULTI_ASSETS`, `QA_MULTI_BALANCES` | 2^17, 32 MiB, 28 MiB, 4 MiB, 8192, 64, 65536 | state layout (changing them changes the accounts drive and the dump size) |
| `QA_ENGINE_WORKDIR` | `$TMPDIR` or `/tmp` | host only: where the sequencer's engine keeps its private copy of a dump |

## Host build and tests

```sh
make deps            # clones machine-guest-tools v0.18.1 + machine-asset-tools v0.1.0-alpha.11, builds libcmt mock + libcma
make host-test       # unit tests (ledger routing, deposits/withdrawals/transfers, the echo rule, meta page, nonces, fees, the C seam) + mock-rollup e2e (needs cast)
pytest tests/machine -v     # drives .cartesi/image with the host cartesi-machine, one input per process (needs cast)
```

The sequencer variant's host binary, fold tests, image, cycle-0 image and end-to-end test are in
[sequencer.md](sequencer.md) (`make seq-deps seq-host seq-test seq-image seq-cycle0`).

## Release artifacts (CI)

`.github/workflows/build-and-release.yml`: `host-tests` runs `make deps seq-deps`, `make host-test`
and `make seq-host seq-test seq-inspect seq-inspect-test seq-guest-lib` with g++-14 and Rust 1.99.0, and packages
`qa-wallet-sequencer-linux-amd64.tar.gz` (the host sequencer + `qa-wallet-genesis`);
`build-and-test` installs emulator `0.23.0`, the sha512-checked kernel, xgenext2fs/mksquashfs,
cartesapp, Foundry and Rust, runs `cartesapp build`, prints the stored hash, the index check above and the
classic machine tests, archives `qa-wallet-snapshot.tar.gz` + `qa-wallet-app.sqfs`, then builds the
sequencer variant (`make seq-image`, the range checks, `make seq-cycle0` and the hash-equality
check, its machine tests and the end-to-end test) and archives `qa-wallet-seq-genesis-devnet.tar.gz`,
`qa-wallet-seq-cycle0.tar.gz`, `qa-wallet-seq-app.sqfs` and the devnet kit
`qa-wallet-seq-devnet-linux-x86_64.tar.gz` (`make seq-kit`, [sequencer-kit.md](sequencer-kit.md));
`release` attaches everything (with sha256 files) to a GitHub pre-release on `v*` tags; the
workflow also runs on `workflow_dispatch`, with the artifacts kept for 30 days. Versions are repository variables
(`EMULATOR_VERSION`, `MACHINE_LINUX_VERSION`, `KERNEL_VERSION`, `XGENEXT2_VERSION`,
`CARTESAPP_VERSION`, `FOUNDRY_VERSION`, `RUST_VERSION`). The CLI is not used in CI.

## Template hashes

| variant | built | hash |
|---|---|---|
| classic (`make image`) | 2026-12-03 (sandbox: emulator 0.23.0, cartesapp 1.6.0, guest tools 0.18.1-r1, alpine 3.24.4, kernel 6.5.13-ctsi-2 v0.21.0) | `0x9030eee97dccfc1e002ec260a553291c5608ae9fd93afbab4d549deab954c286` |
| sequencer (`make seq-image`, devnet submitter + beta.1 TestUsdc in the `config` range; the cycle-0 image boots to the same hash) | 2026-12-03 (sandbox, same stack, sequencer v0.1.0-alpha.12, Rust 1.99.0) | `0x43b1867becb8b532af2688da61d6c167e1f0646664d07c2fb5472db1bc28d227` |

Note: two builds of the same root drive (`base` target) in that sandbox produced different
`root.ext2` bytes, so these hashes are not expected to reproduce elsewhere; the CI build is the
reference: replace them with its `cartesi-machine-stored-hash .cartesi/image` output on the first
run. `cartesi hash` (CLI 2.0.0-beta.1) prints the same value for a cartesapp-built image.
