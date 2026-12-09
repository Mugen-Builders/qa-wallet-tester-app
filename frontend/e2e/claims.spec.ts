// Claiming withdrawals needs a rollups node: run against the CLI devnet (`cartesi run -c
// cartesi-seq.toml` with the sequencer image, the sequencer and follower attached to its anvil,
// VITE_NODE_URL set). Skipped on the node-less dev stack.
import { expect, test } from '@playwright/test';
import { parseAbi, type Hex } from 'viem';
import { encodeWithdraw } from '../src/lib/codec';
import { applicationAbi } from '../src/lib/node';
import { USER_OP_TYPES, pinnedDomain, submitUserOp } from '../src/lib/sequencer';
import { MULTI, NFT, USDC, cfg, depositUi, dev, fundApp, mint1155, mint721, openWallet, opForm, pub, rejectNext, sequencer, signOpUi } from './helpers';

const tokens = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function ownerOf(uint256) view returns (address)',
  'function balanceOf(address, uint256) view returns (uint256)',
]);
const unique = BigInt(Date.now() % 1_000_000_000);

test('withdrawals of every asset kind become claimable and are claimed from the page', async ({ browser }) => {
  test.skip(cfg.nodeUrl === null, 'VITE_NODE_URL is not set');
  test.setTimeout(30 * 60_000);
  const me = dev(4);
  const [id, id1, id2] = [unique, unique + 1n, unique + 2n];
  await mint721(4, id);
  await mint1155(4, id1, 12n);
  await mint1155(4, id2, 5n);
  await fundApp(4, USDC, 20_000_000n);

  // a withdrawal made outside this browser (a script, another device): the page must still find it
  const message = { nonce: await sequencer.nonce(me.address), max_fee: (await sequencer.fee()).suggestedMaxFee, data: encodeWithdraw({ kind: 'erc20', token: USDC, amount: 1_000_000n }) as Hex };
  const signature = await me.signTypedData({ domain: pinnedDomain(cfg), types: USER_OP_TYPES, primaryType: 'UserOp', message });
  await submitUserOp(sequencer, { message, signature, sender: me.address });

  const page = await openWallet(browser, 4);
  await depositUi(page, 'Ether', null, async () => page.locator('#dep-amount').fill('1'));
  await depositUi(page, 'NFTs', null, async () => page.locator('#dep-id').fill(id.toString()));
  await depositUi(page, 'Batch', null, async () => {
    await page.getByLabel('Token id, row 1').fill(id1.toString());
    await page.getByLabel('Amount, row 1').fill('6');
    await page.getByRole('button', { name: 'Add row' }).click();
    await page.getByLabel('Token id, row 2').fill(id2.toString());
    await page.getByLabel('Amount, row 2').fill('5');
  });

  const before = {
    usdc: await pub.readContract({ address: USDC, abi: tokens, functionName: 'balanceOf', args: [me.address] }),
    eth: await pub.getBalance({ address: me.address }),
  };
  await opForm(page, 'Withdraw', 'USDC', { amount: '4' });
  await signOpUi(page, 'Withdraw');
  await opForm(page, 'Withdraw', 'Ether', { amount: '0.25' });
  await signOpUi(page, 'Withdraw');
  await opForm(page, 'Withdraw', `#${id}`, {});
  await signOpUi(page, 'Withdraw');
  await opForm(page, 'Withdraw', `#${id1}`, { amount: '2' });
  await signOpUi(page, 'Withdraw');
  await opForm(page, 'Withdraw', 'batch', { rows: [[id1.toString(), '1'], [id2.toString(), '2']] });
  await signOpUi(page, 'Withdraw');

  await page.locator('.side-nav').getByRole('button', { name: 'Withdrawals' }).click();
  const rows = page.getByTestId('withdrawal');
  await expect(rows).toHaveCount(6, { timeout: 60_000 });
  // nothing is claimable before Ethereum accepted the epoch's claim
  await expect(page.locator('[data-testid="withdrawal"][data-status="ready"]')).toHaveCount(6, { timeout: 10 * 60_000 });
  await expect(page.locator('.side-nav .tag-accent')).toHaveText('6');

  // declining in the wallet claims nothing
  await rejectNext(page);
  await page.getByRole('button', { name: 'Claim', exact: true }).first().click();
  await expect(page.getByText('Signature rejected')).toBeVisible();
  await expect(page.locator('[data-testid="withdrawal"][data-status="ready"]')).toHaveCount(6);

  for (let left = 6; left > 0; left--) {
    await page.getByRole('button', { name: 'Claim', exact: true }).first().click();
    await expect(page.locator('[data-testid="withdrawal"][data-status="ready"]')).toHaveCount(left - 1, { timeout: 60_000 });
  }
  await expect(page.locator('[data-testid="withdrawal"][data-status="claimed"]')).toHaveCount(6);
  await expect(page.getByRole('button', { name: 'Claim', exact: true })).toHaveCount(0);

  // the assets are back on Ethereum
  expect(await pub.readContract({ address: USDC, abi: tokens, functionName: 'balanceOf', args: [me.address] })).toBe(before.usdc + 5_000_000n);
  expect(await pub.readContract({ address: NFT, abi: tokens, functionName: 'ownerOf', args: [id] })).toBe(me.address);
  expect(await pub.readContract({ address: MULTI, abi: tokens, functionName: 'balanceOf', args: [me.address, id1] })).toBe(12n - 6n + 3n);
  expect(await pub.readContract({ address: MULTI, abi: tokens, functionName: 'balanceOf', args: [me.address, id2] })).toBe(2n);
  const gained = (await pub.getBalance({ address: me.address })) - before.eth;
  expect(gained > 240_000_000_000_000_000n && gained < 250_000_000_000_000_000n, `ether gained net of gas: ${gained}`).toBe(true);

  await page.locator('.side-nav').getByRole('button', { name: 'Activity' }).click();
  await expect(page.locator('[data-act="claim"]')).toHaveCount(6);

  // another browser of the same account sees them as claimed, from the node and the contract alone
  const fresh = await openWallet(browser, 4);
  await fresh.locator('.side-nav').getByRole('button', { name: 'Withdrawals' }).click();
  await expect(fresh.locator('[data-testid="withdrawal"][data-status="claimed"]')).toHaveCount(6, { timeout: 60_000 });
  const index = Number(await fresh.getByTestId('withdrawal').first().getAttribute('data-index'));
  expect(await pub.readContract({ address: cfg.app, abi: applicationAbi, functionName: 'wasOutputExecuted', args: [BigInt(index)] })).toBe(true);
});
