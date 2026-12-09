import { expect, test } from '@playwright/test';
import { submitUserOp, TxError } from '../src/lib/sequencer';
import {
  FUN, MULTI, NFT, USDC, balanceOf, cfg, depositUi, dev, fundApp, hero, home, inspect, key20, mint1155, mint20, mint721, openWallet, opForm, pub, rejectNext,
  sequencer, signOp, signOpUi, waitBalance,
} from './helpers';

const usdc = (n: number) => BigInt(Math.round(n * 1e6));
const unique = BigInt(Date.now() % 1_000_000_000);

test('ERC-20: deposit, send to another open page, withdraw', async ({ browser }) => {
  const [a, b] = [dev(1).address, dev(2).address];
  await mint20(1, USDC, usdc(1000));
  const startA = await inspect.balance(a, { kind: 'erc20', token: USDC });
  const startB = await inspect.balance(b, { kind: 'erc20', token: USDC });
  const pageA = await openWallet(browser, 1);
  const pageB = await openWallet(browser, 2);

  await depositUi(pageA, 'Tokens', 'USDC', async () => {
    await expect(pageA.getByText(/In your Ethereum wallet: [\d,]+\.\d\d USDC/)).toBeVisible();
    await pageA.locator('#dep-amount').fill('100');
  });
  expect(await inspect.balance(a, { kind: 'erc20', token: USDC })).toBe(startA + usdc(100));
  await expect(balanceOf(pageA, key20(USDC))).not.toHaveText('…');

  // send 25 to B: confirmed, reflected, and B's open page shows it without a reload
  await opForm(pageA, 'Send', 'USDC', { to: b, amount: '25' });
  await expect(pageA.getByTestId('op-summary')).toHaveText('25.00 USDC');
  await signOpUi(pageA, 'Send');
  const afterB = await waitBalance(b, { kind: 'erc20', token: USDC }, (v) => v === startB + usdc(25), 'recipient');
  await expect(pageB.getByTestId('fee-balance')).toHaveText((Number(afterB) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 }));
  await pageB.locator('.side-nav').getByRole('button', { name: 'Activity' }).click();
  await expect(pageB.locator('[data-act="receive"]').first()).toBeVisible();
  const afterSend = await inspect.balance(a, { kind: 'erc20', token: USDC });
  const fee = startA + usdc(100) - usdc(25) - afterSend;
  expect(fee > 0n && fee < usdc(1), `fee charged: ${fee}`).toBe(true);

  // a rejected signature sends nothing
  await opForm(pageA, 'Send', 'USDC', { to: b, amount: '1' });
  await rejectNext(pageA);
  await pageA.getByRole('button', { name: 'Sign and send' }).click();
  await expect(pageA.getByText('Signature rejected')).toBeVisible();
  expect(await inspect.balance(a, { kind: 'erc20', token: USDC })).toBe(afterSend);

  // withdraw 10: leaves the app, recorded as requested
  await opForm(pageA, 'Withdraw', 'USDC', { amount: '10' });
  await signOpUi(pageA, 'Withdraw');
  await expect(pageA.getByRole('heading', { name: 'Withdrawal requested' })).toBeVisible();
  await pageA.getByRole('button', { name: 'View withdrawals' }).click();
  await expect(pageA.getByTestId('withdrawal').first()).toContainText('Requested');
  await waitBalance(a, { kind: 'erc20', token: USDC }, (v) => v < afterSend - usdc(10) && v > afterSend - usdc(11), 'withdrawal');

  // history survives a reload
  await pageA.reload();
  await expect(pageA.getByTestId('fee-balance')).toBeVisible(); // reconnected by itself
  await pageA.locator('.side-nav').getByRole('button', { name: 'Activity' }).click();
  await expect(pageA.locator('[data-act="send"]')).toHaveCount(1);
  await expect(pageA.locator('[data-act="withdraw"]')).toHaveCount(1);
  await expect(pageA.locator('[data-act="deposit"]')).toHaveCount(1);
});

test('Ether: deposit without approval; no fee token blocks sending', async ({ browser }) => {
  const a = dev(3).address;
  const start = await inspect.balance(a, { kind: 'ether' });
  const page = await openWallet(browser, 3);
  await depositUi(page, 'Ether', null, async () => page.locator('#dep-amount').fill('1.5'));
  expect(await inspect.balance(a, { kind: 'ether' })).toBe(start + 1_500_000_000_000_000_000n);
  await expect(balanceOf(page, 'ether')).toHaveText(/\d/);
  if ((await inspect.balance(a, { kind: 'erc20', token: USDC })) === 0n) {
    await hero(page, 'Send').click();
    await expect(page.getByText('You need some fee token to send or withdraw')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review' })).toBeDisabled();
  }
});

test('ERC-721: deposit and send', async ({ browser }) => {
  const [a, b] = [dev(4).address, dev(5).address];
  const id = unique;
  await mint721(4, id);
  await fundApp(4, USDC, usdc(5));
  const page = await openWallet(browser, 4);
  await depositUi(page, 'NFTs', null, async () => page.locator('#dep-id').fill(id.toString()));
  const asset = { kind: 'erc721' as const, token: NFT, id };
  expect(await inspect.balance(a, asset)).toBe(1n);
  await expect(page.locator(`[data-asset="erc721:${NFT.toLowerCase()}:${id}"]`)).toBeVisible();
  await opForm(page, 'Send', `#${id}`, { to: b });
  await signOpUi(page, 'Send');
  expect(await inspect.balance(b, asset)).toBe(1n);
  expect(await inspect.balance(a, asset)).toBe(0n);
});

test('ERC-1155: single and batch deposit, withdraw, batch send', async ({ browser }) => {
  const [a, b] = [dev(6).address, dev(7).address];
  const [id1, id2] = [unique, unique + 1n];
  await mint1155(6, id1, 12n);
  await mint1155(6, id2, 5n);
  await fundApp(6, USDC, usdc(5));
  const page = await openWallet(browser, 6);
  const bal = (who: `0x${string}`, id: bigint) => inspect.balance(who, { kind: 'erc1155', token: MULTI, id });

  await depositUi(page, 'Multi-tokens', null, async () => {
    await page.locator('#dep-id').fill(id1.toString());
    await page.locator('#dep-amount').fill('6');
  });
  expect(await bal(a, id1)).toBe(6n);
  await depositUi(page, 'Batch', null, async () => {
    await page.getByLabel('Token id, row 1').fill(id1.toString());
    await page.getByLabel('Amount, row 1').fill('2');
    await page.getByRole('button', { name: 'Add row' }).click();
    await page.getByLabel('Token id, row 2').fill(id2.toString());
    await page.getByLabel('Amount, row 2').fill('5');
  });
  expect([await bal(a, id1), await bal(a, id2)]).toEqual([8n, 5n]);

  await opForm(page, 'Withdraw', `#${id1}`, { amount: '1' });
  await signOpUi(page, 'Withdraw');
  expect(await bal(a, id1)).toBe(7n);

  await opForm(page, 'Send', 'batch', { to: b, rows: [[id1.toString(), '2'], [id2.toString(), '1']] });
  await signOpUi(page, 'Send');
  expect([await bal(a, id1), await bal(a, id2), await bal(b, id1), await bal(b, id2)]).toEqual([5n, 4n, 2n, 1n]);
});

test('an op that the ledger refuses shows "no effect", fee charged', async ({ browser }) => {
  const [a, b, c] = [dev(8).address, dev(7).address, dev(5).address];
  await fundApp(8, USDC, usdc(5));
  await fundApp(8, FUN, 50n * 10n ** 18n);
  const fun = { kind: 'erc20' as const, token: FUN };
  const have = await inspect.balance(a, fun);
  const left = 10n * 10n ** 18n;
  const page = await openWallet(browser, 8);
  await opForm(page, 'Send', 'FUN', { to: b, amount: '40' });

  // the page stops hearing from the balance service while another device of the account spends the same funds
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`${cfg.inspectUrl}/**`, async (route) => {
    await held;
    await route.continue();
  });
  await submitUserOp(sequencer, await signOp(8, { kind: 'erc20', token: FUN, amount: have - left }, c));
  await waitBalance(a, fun, (v) => v === left, 'competing op');
  const feeBefore = await inspect.balance(a, { kind: 'erc20', token: USDC });
  await page.getByRole('button', { name: 'Sign and send' }).click();
  await page.waitForTimeout(500);
  release();
  await expect(page.getByTestId('op-done')).toHaveAttribute('data-outcome', 'noeffect', { timeout: 30_000 });
  await expect(page.getByText('Went through, but had no effect')).toBeVisible();
  expect(await inspect.balance(a, fun)).toBe(left);
  expect(await inspect.balance(a, { kind: 'erc20', token: USDC })).toBeLessThan(feeBefore);
  await page.locator('.side-nav').getByRole('button', { name: 'Activity' }).click();
  await expect(page.locator('[data-act="send"]').first()).toContainText('No effect');
});

test('gates: batch submitter refused, wrong network, balance service outage', async ({ browser }) => {
  const submitter = await openWallet(browser, 9, { connect: false });
  await submitter.getByRole('button', { name: 'Connect wallet' }).click();
  await expect(submitter.locator('[data-gate="notAllowed"]')).toBeVisible();

  // connecting asks the wallet for the app's network; here the user changes it afterwards
  const other = await openWallet(browser, 2);
  await other.evaluate(() => (window as unknown as { __wallet: { switchTo: (id: number) => void } }).__wallet.switchTo(1));
  await expect(other.locator('[data-gate="wrongNetwork"]')).toBeVisible();
  await other.getByRole('button', { name: /^Switch to/ }).click();
  await expect(other.getByTestId('fee-balance')).toBeVisible();

  await other.route(`${cfg.inspectUrl}/**`, (route) => route.abort());
  await expect(other.getByText('Balances may be out of date')).toBeVisible({ timeout: 40_000 });
  await other.unroute(`${cfg.inspectUrl}/**`);
  await expect(other.getByText('Balances may be out of date')).toBeHidden({ timeout: 40_000 });
  await home(other);
  await expect(other.locator('.side .live')).toContainText('Up to date');
});

test('sequencer: a replayed op is refused as a bad nonce', async () => {
  await fundApp(2, USDC, usdc(2));
  const op = await signOp(2, { kind: 'erc20', token: USDC, amount: 1n }, dev(1).address);
  await submitUserOp(sequencer, op);
  const again = await sequencer.submit(op).then(() => null, (e: unknown) => e);
  expect(again).toBeInstanceOf(TxError);
  expect((again as TxError).kind).toBe('badNonce');
  expect((again as TxError).expectedNonce).toBe(op.message.nonce + 1);
  expect(await pub.getChainId()).toBe(cfg.chainId);
});
