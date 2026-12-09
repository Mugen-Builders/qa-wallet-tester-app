# qa-wallet frontend

An end-user wallet for the qa-wallet app: connect a browser wallet, deposit through the portals,
send inside the app (signed user ops to the sequencer), request withdrawals. Balances are polled
from `qa-wallet-inspect`. React + Vite + TypeScript + wagmi/viem; the visuals are the Claude Design
prototype kept in `.rnd/`, ported by hand (`src/styles/`).

## Run it locally

```sh
make seq-host seq-inspect seq-kit                 # once: binaries and the devnet kit
FUND=0xYourWalletAddress ./scripts/dev-stack.sh   # anvil + app + sequencer + follower; writes frontend/.env.local
cd frontend && npm install && npm run dev         # http://localhost:5173
```

In MetaMask add the network `http://127.0.0.1:8545`, chain id 31337. Never use anvil account 9
(`0xa0Ee…9720`): it is the batch submitter and the page refuses it.

## Configuration

The page is configured with `VITE_*` variables; `.env.example` lists them all with the devnet's
values. They come from two places, and the second wins:

1. **When it is built.** Vite reads them when `npm run dev` or `npm run build` runs, from the
   process environment first and then from `.env.local`, `.env.<mode>` and `.env` in this
   directory, and compiles them into `dist/`.
2. **When it starts.** The page fetches `config.env` from where it is served: a plain env file,
   `VITE_NAME=value` lines as in `.env.example` (comments, quotes and `export` are understood;
   other lines are ignored). In the sources it has no values; whoever serves a build replaces it,
   so one build serves any deployment.

Nothing in them may be a secret: either way they reach the browser, and `config.env` is public by
construction, so never copy a file holding other variables there. A missing or malformed variable
makes the page show which one instead of starting. `VITE_RPC_URL` and `VITE_CHAIN_NAME` are
optional when viem knows the chain id: the page then reads Ethereum through viem's default public
endpoint for it (rate-limited: set your own for real use). `VITE_NODE_URL` (the rollups node's JSON-RPC)
turns on claiming and may be empty. The follower must allow the page's origin (`--cors-origins` /
`QA_INSPECT_CORS_ORIGINS`, see `docs/sequencer.md`).

### Serving a released build

Each release carries `qa-wallet-frontend.tar.gz` (the contents of `dist/`, built with no variable
set) and its `.sha256`. In an image that has Python:

```dockerfile
ARG QA_WALLET_VERSION=<release, without the v>
ARG QA_WALLET_FRONTEND_SHA256=<first field of qa-wallet-frontend.tar.gz.sha256>
ADD --checksum=sha256:${QA_WALLET_FRONTEND_SHA256} \
    https://github.com/Mugen-Builders/qa-wallet-tester-app/releases/download/v${QA_WALLET_VERSION}/qa-wallet-frontend.tar.gz /tmp/fe.tar.gz
RUN mkdir -p /srv/qa-wallet && tar -xzf /tmp/fe.tar.gz -C /srv/qa-wallet && rm /tmp/fe.tar.gz
EXPOSE 8081
```

Then put the deployment's env file at `/srv/qa-wallet/config.env` (mount or copy it) and serve the
directory:

```sh
python3 -m http.server 8081 --bind 0.0.0.0 --directory /srv/qa-wallet
```

or, to take the variables from the service's environment instead of a file:

```sh
sh -c 'env | grep "^VITE_" > /srv/qa-wallet/config.env; exec python3 -m http.server 8081 --bind 0.0.0.0 --directory /srv/qa-wallet'
```

Any static server does: the page has no client-side routes, so no rewrite rule is needed. The page
asks for `config.env` without using the cache; the other files have hashed names.

### Publishing to GitHub Pages

`.github/workflows/publish-frontend-pages.yml` builds the page and publishes it to the
repository's Pages site on a push to `main` that touches `frontend/`, or when run by hand. Its
`config.env` is written from every `VITE_*` **variable** (not secret) the job sees: organization,
repository, and those of the GitHub environment it runs in (`Main`, or the one named when running
it by hand). To set it up:

1. Settings > Pages > Source: "GitHub Actions".
2. Settings > Environments > Main > Environment variables: the `VITE_*` names of `.env.example`
   (`VITE_CHAIN_ID` and `VITE_APP_ADDRESS` are checked by the workflow; the page names any other
   that is missing).
3. Start `qa-wallet-inspect` with the Pages origin in `--cors-origins`
   (`https://<owner>.github.io`, without the path).

Pages is served over https, so the sequencer, inspect, node and RPC URLs must be https too:
browsers block plain-http requests from an https page, except to `localhost`/`127.0.0.1`.

To bake the values in instead: `cp .env.example .env.production`, edit it, `npm run build`.

## Claiming withdrawals

With `VITE_NODE_URL` set the Withdrawals screen lists every voucher of the app that pays the connected
address, not only the withdrawals requested from this browser, and executes them:

- the page pages through `cartesi_listOutputs` (it cannot be filtered by recipient), keeps the
  vouchers whose decoded payout goes to the account, and remembers how far it got in localStorage;
- what a voucher pays is decoded from its raw bytes (the five shapes libcma emits), never taken
  from the node's own decoding;
- "Ready to claim" means the application contract accepts the proof (`validateOutput` by
  `eth_call`): the node serves a proof a little before the epoch's claim is accepted on Ethereum,
  and executing in that window reverts with `InvalidOutputsMerkleRoot`;
- "Claimed" is `wasOutputExecuted` on the contract; "Claim" sends `executeOutput(output, proof)`
  from the wallet. Anyone may execute a voucher; the page only offers the user's own.

The node's JSON-RPC must answer the page's origin (the CLI devnet's does, `Access-Control-Allow-Origin: *`).

`scripts/dev-stack.sh` has no node. To try claiming locally, by hand:

```sh
# .cartesi/image must be the sequencer template (cartesapp build --config-file cartesi-seq.toml,
# or a copy of the kit's image/genesis-devnet); `cartesi run` prints the machine hash it deploys
cartesi run -c cartesi-seq.toml --epoch-length 10 --claim-staging-period 0
# then the sequencer (setup + run) and qa-wallet-inspect as in scripts/dev-stack.sh, with
#   --eth-rpc-url http://127.0.0.1:6751/anvil  --app-address <the address cartesi run printed>
# (setup refuses until the deployment block is safe: about a minute on this devnet), and in
# frontend/.env.local: VITE_APP_ADDRESS=<that address>, VITE_RPC_URL=http://127.0.0.1:6751/anvil,
#   VITE_NODE_URL=http://127.0.0.1:6751/rpc
```

On that devnet the safe block trails by about a minute, so deposits take that long to be credited,
and a withdrawal is claimable roughly a minute after it was requested.

## What to know

- A 200 from the sequencer means *ordered*, not *succeeded*. After each op the page compares
  balances with a baseline read just before submitting and reports "No effect · fee charged" when
  nothing moved. If another transfer touches the same balance at that moment the result is shown
  as unconfirmed rather than guessed.
- The EIP-712 domain is pinned from the configuration; the page refuses to sign when the sequencer's
  `/domain` differs.
- Token lists, collectibles, activity and the deposit tracker live in this browser's localStorage,
  per chain + app + account. Collectibles received from someone else appear only after "Add
  collectible" (the ledger cannot be enumerated).
- Without `VITE_NODE_URL` withdrawals stay at "Requested". Not built: WalletConnect (injected
  wallets only), push updates.

## Tests

```sh
npm test            # unit: calldata vectors (cast), typed data, error mapping, formatting
npm run e2e         # Playwright against a running ./scripts/dev-stack.sh (e2e/claims.spec.ts needs the node stack above, and skips without one)
```

The e2e wallet is a test-only EIP-1193 provider that forwards to anvil's unlocked dev accounts
(`e2e/helpers.ts`). Run `npx playwright install chromium` first.
