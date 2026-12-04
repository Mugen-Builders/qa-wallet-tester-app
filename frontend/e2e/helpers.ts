import { fileURLToPath } from 'node:url';
import { expect, type Browser, type Page } from '@playwright/test';
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, type Address, type Hex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { accountId, encodeTransfer, type Asset, type Move } from '../src/lib/codec';
import { loadEnv } from 'vite';
import { configFromEnv } from '../src/lib/config';
import { InspectClient } from '../src/lib/inspect';
import { SequencerClient, USER_OP_TYPES, pinnedDomain, type SignedUserOp } from '../src/lib/sequencer';

// the same variables the dev server reads: .env files of frontend/, overridden by the process environment
export const cfg = configFromEnv(loadEnv('development', fileURLToPath(new URL('..', import.meta.url)), 'VITE_'));
const chain = defineChain({ id: cfg.chainId, name: cfg.chainName, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [cfg.rpcUrl] } } });

/** anvil's dev accounts; 0 deploys, 9 is the batch submitter. */
export const dev = (index: number) => mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: index });
export const pub = createPublicClient({ chain, transport: http() });
export const inspect = new InspectClient(cfg.inspectUrl, cfg.app);
export const sequencer = new SequencerClient(cfg.sequencerUrl);

export const USDC = cfg.feeToken;
export const FUN = cfg.tokens.map((t) => t.address).find((a) => a.toLowerCase() !== USDC.toLowerCase()) as Address;
export const NFT = cfg.collections.find((c) => c.kind === 'erc721')?.address as Address;
export const MULTI = cfg.collections.find((c) => c.kind === 'erc1155')?.address as Address;
export const key20 = (token: Address) => `erc20:${token.toLowerCase()}`;

const abi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function mint(address to, uint256 id, uint256 amount)',
  'function approve(address spender, uint256 amount)',
  'function depositErc20Tokens(address token, address appContract, uint256 value, bytes execLayerData)',
]);

async function send(index: number, to: Address, functionName: 'mint' | 'approve' | 'depositErc20Tokens', args: readonly unknown[]) {
  const wallet = createWalletClient({ account: dev(index), chain, transport: http() });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hash = await wallet.writeContract({ address: to, abi, functionName, args } as any);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${functionName} reverted`);
}

export const mint20 = (index: number, token: Address, amount: bigint) => send(index, token, 'mint', [dev(index).address, amount]);
export const mint721 = (index: number, id: bigint) => send(index, NFT, 'mint', [dev(index).address, id]);
export const mint1155 = (index: number, id: bigint, amount: bigint) => send(index, MULTI, 'mint', [dev(index).address, id, amount]);

export async function waitBalance(account: Address, asset: Asset, want: (v: bigint) => boolean, what: string): Promise<bigint> {
  let last = -1n;
  await expect(async () => {
    last = await inspect.balance(account, asset);
    expect(want(last), `${what}: balance is ${last}`).toBe(true);
  }).toPass({ timeout: 300_000 });
  return last;
}

/** Mints `amount` of an ERC-20 on L1 and deposits it through the portal, without the page. */
export async function fundApp(index: number, token: Address, amount: bigint) {
  await mint20(index, token, amount);
  await send(index, token, 'approve', [cfg.portals.erc20, amount]);
  const before = await inspect.balance(dev(index).address, { kind: 'erc20', token });
  await send(index, cfg.portals.erc20, 'depositErc20Tokens', [token, cfg.app, amount, '0x']);
  await waitBalance(dev(index).address, { kind: 'erc20', token }, (v) => v === before + amount, 'portal deposit');
}

/** A user op signed outside the page (a second device of the same account). */
export async function signOp(index: number, move: Move, to: Address, nonce?: number): Promise<SignedUserOp> {
  const account = dev(index);
  const quote = await sequencer.fee();
  const message = { nonce: nonce ?? (await sequencer.nonce(account.address)), max_fee: quote.suggestedMaxFee, data: encodeTransfer(move, accountId(to)) as Hex };
  const signature = await account.signTypedData({ domain: pinnedDomain(cfg), types: USER_OP_TYPES, primaryType: 'UserOp', message });
  return { message, signature, sender: account.address };
}

/** A page whose `window.ethereum` is anvil's dev account `index`. */
export async function openWallet(browser: Browser, index: number, opts: { chainId?: number; connect?: boolean } = {}): Promise<Page> {
  const context = await browser.newContext();
  await context.addInitScript(
    ({ rpc, address, chainId }) => {
      let id = 0;
      const listeners: Record<string, ((arg: unknown) => void)[]> = {};
      const ctl = { rejectNext: false, address, chainId: chainId as number | null, requests: [] as string[] };
      // the user changing network inside the wallet
      const switchTo = (to: number) => {
        ctl.chainId = to;
        (listeners.chainChanged ?? []).forEach((f) => f(`0x${to.toString(16)}`));
      };
      (window as unknown as { __wallet: unknown }).__wallet = Object.assign(ctl, { switchTo });
      const call = async (method: string, params: unknown) => {
        const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: params ?? [] }) });
        const j = await r.json();
        if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
        return j.result;
      };
      (window as unknown as { ethereum: unknown }).ethereum = {
        isMetaMask: true,
        request: async ({ method, params }: { method: string; params?: unknown[] }) => {
          ctl.requests.push(method);
          if (['eth_sendTransaction', 'eth_signTypedData_v4', 'personal_sign'].includes(method) && ctl.rejectNext) {
            ctl.rejectNext = false;
            throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
          }
          switch (method) {
            case 'eth_requestAccounts':
            case 'eth_accounts':
              return [ctl.address];
            case 'eth_chainId':
              return ctl.chainId === null ? call(method, params) : `0x${ctl.chainId.toString(16)}`;
            case 'wallet_switchEthereumChain': {
              ctl.chainId = null;
              const real = await call('eth_chainId', []);
              (listeners.chainChanged ?? []).forEach((f) => f(real));
              return null;
            }
            case 'wallet_requestPermissions':
            case 'wallet_getPermissions':
              return [{ parentCapability: 'eth_accounts' }];
            case 'wallet_revokePermissions':
              return null;
            case 'eth_signTypedData_v4': {
              const [who, data] = params as [string, unknown];
              return call(method, [who, typeof data === 'string' ? JSON.parse(data) : data]);
            }
            default:
              return call(method, params);
          }
        },
        on: (event: string, f: (arg: unknown) => void) => void (listeners[event] ??= []).push(f),
        removeListener: (event: string, f: (arg: unknown) => void) => void (listeners[event] = (listeners[event] ?? []).filter((g) => g !== f)),
      };
    },
    { rpc: cfg.rpcUrl, address: dev(index).address, chainId: opts.chainId ?? null },
  );
  const page = await context.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  if (opts.connect !== false) {
    await page.getByRole('button', { name: 'Connect wallet' }).click();
    await expect(page.getByTestId('fee-balance')).toBeVisible();
  }
  return page;
}

export const rejectNext = (page: Page) => page.evaluate(() => void ((window as unknown as { __wallet: { rejectNext: boolean } }).__wallet.rejectNext = true));
export const hero = (page: Page, name: 'Deposit' | 'Send' | 'Withdraw') => page.locator('.fee-hero').getByRole('button', { name, exact: true });
export const home = (page: Page) => page.locator('.side-nav').getByRole('button', { name: 'Home' }).click();
export const balanceOf = (page: Page, key: string) => page.locator(`[data-asset="${key}"] [data-balance]`);

/** Runs the deposit screens from step 1 to "credited". `fill` enters step 2. */
export async function depositUi(page: Page, kind: 'Ether' | 'Tokens' | 'NFTs' | 'Multi-tokens' | 'Batch', option: string | null, fill: () => Promise<void>) {
  await home(page);
  await hero(page, 'Deposit').click();
  await page.locator('.seg-opt', { hasText: new RegExp(`^${kind}$`) }).click();
  if (option) await page.locator('.pick.dep', { hasText: option }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await fill();
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: /^(Approve and deposit|Deposit)$/ }).click();
  await expect(page.getByTestId('tracker-status')).toContainText('Credited', { timeout: 300_000 });
  await page.getByRole('button', { name: 'Back to Home', exact: true }).click();
}

/** Fills the send/withdraw form up to the review step. */
export async function opForm(page: Page, mode: 'Send' | 'Withdraw', pick: string, opts: { to?: Address; amount?: string; rows?: [string, string][] }) {
  await home(page);
  await hero(page, mode).click();
  if (opts.to) await page.locator('#fm-to').fill(opts.to);
  await page.locator('.pick.asset', { hasText: pick }).click();
  if (opts.amount) await page.locator('#fm-amount').fill(opts.amount);
  for (const [k, [id, amt]] of (opts.rows ?? []).entries()) {
    if (k > 0) await page.getByRole('button', { name: 'Add row' }).click();
    await page.getByLabel(`Token id, row ${k + 1}`).fill(id);
    await page.getByLabel(`Amount, row ${k + 1}`).fill(amt);
  }
  await page.getByRole('button', { name: 'Review' }).click();
}

export async function signOpUi(page: Page, mode: 'Send' | 'Withdraw', outcome: 'reflected' | 'noeffect' = 'reflected') {
  await page.getByRole('button', { name: mode === 'Send' ? 'Sign and send' : 'Sign and withdraw' }).click();
  await expect(page.getByTestId('op-done')).toHaveAttribute('data-outcome', outcome, { timeout: 30_000 });
}
