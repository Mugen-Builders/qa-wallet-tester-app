import { encodeFunctionData, parseAbi, type Address, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { scan } from '../app/claims';
import { NodeClient, decodePayout, isVoucher, outputAbi } from './node';

const APP: Address = '0xC67ff624AFf37128D233cdC44abbA9f3f06DEB5e';
const USER: Address = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const OTHER: Address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const TOKEN: Address = '0xdCA18148a57e1A3891114a418aF219e7cB6e321e';
// output 0 of a devnet run (rollups-node 2.0, 2026-12-04): WithdrawErc20 of 10 TestUsdc by USER
const REAL =
  '0x237a816f000000000000000000000000dca18148a57e1a3891114a418af219e7cb6e321e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044a9059cbb00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8000000000000000000000000000000000000000000000000000000000098968000000000000000000000000000000000000000000000000000000000' as Hex;

const calls = parseAbi([
  'function transfer(address to, uint256 amount)',
  'function safeTransferFrom(address from, address to, uint256 tokenId)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
  'function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] amounts, bytes data)',
  'function approve(address spender, uint256 amount)',
  'function Notice(bytes payload)',
]);
const voucher = (destination: Address, value: bigint, payload: Hex) => encodeFunctionData({ abi: outputAbi, functionName: 'Voucher', args: [destination, value, payload] });

describe('decodePayout', () => {
  it('reads the voucher a real node served', () => {
    expect(isVoucher(REAL)).toBe(true);
    expect(decodePayout(REAL, APP)).toEqual({ to: USER, move: { kind: 'erc20', token: TOKEN, amount: 10_000_000n } });
  });
  it('reads the five withdrawal shapes', () => {
    expect(decodePayout(voucher(USER, 5n, '0x'), APP)).toEqual({ to: USER, move: { kind: 'ether', amount: 5n } });
    const nft = encodeFunctionData({ abi: calls, functionName: 'safeTransferFrom', args: [APP, USER, 7n] });
    expect(decodePayout(voucher(TOKEN, 0n, nft), APP)).toEqual({ to: USER, move: { kind: 'erc721', token: TOKEN, id: 7n } });
    const single = encodeFunctionData({ abi: calls, functionName: 'safeTransferFrom', args: [APP, USER, 3n, 12n, '0x'] });
    expect(decodePayout(voucher(TOKEN, 0n, single), APP)).toEqual({ to: USER, move: { kind: 'erc1155', token: TOKEN, id: 3n, amount: 12n } });
    const batch = encodeFunctionData({ abi: calls, functionName: 'safeBatchTransferFrom', args: [APP, USER, [3n, 4n], [1n, 2n], '0x'] });
    expect(decodePayout(voucher(TOKEN, 0n, batch), APP)).toEqual({ to: USER, move: { kind: 'erc1155Batch', token: TOKEN, ids: [3n, 4n], amounts: [1n, 2n] } });
  });
  it('refuses everything else', () => {
    expect(decodePayout(encodeFunctionData({ abi: calls, functionName: 'Notice', args: ['0x42'] }), APP)).toBeNull();
    expect(decodePayout(voucher(TOKEN, 0n, encodeFunctionData({ abi: calls, functionName: 'approve', args: [USER, 1n] })), APP)).toBeNull();
    expect(decodePayout(voucher(USER, 0n, '0x'), APP)).toBeNull();
    // a transfer out of someone else's holdings is not a withdrawal of this app
    expect(decodePayout(voucher(TOKEN, 0n, encodeFunctionData({ abi: calls, functionName: 'safeTransferFrom', args: [OTHER, USER, 7n] })), APP)).toBeNull();
    expect(decodePayout(voucher(TOKEN, 1n, encodeFunctionData({ abi: calls, functionName: 'transfer', args: [USER, 1n] })), APP)).toBeNull();
    expect(decodePayout('0x237a816f00', APP)).toBeNull();
  });
});

function fakeNode(outputs: Hex[]) {
  const fetcher = (async (_url: unknown, init?: RequestInit) => {
    const { params } = JSON.parse(String(init?.body)) as { params: { offset: number; limit: number } };
    const data = outputs.slice(params.offset, params.offset + params.limit).map((raw, i) => ({ index: `0x${(params.offset + i).toString(16)}`, raw_data: raw, output_hashes_siblings: null }));
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { data, pagination: { total_count: outputs.length, limit: params.limit, offset: params.offset } } }));
  }) as typeof fetch;
  return new NodeClient('http://node.invalid/rpc', APP, fetcher);
}

describe('scan', () => {
  const mine = voucher(TOKEN, 0n, encodeFunctionData({ abi: calls, functionName: 'transfer', args: [USER, 1n] }));
  const theirs = voucher(TOKEN, 0n, encodeFunctionData({ abi: calls, functionName: 'transfer', args: [OTHER, 1n] }));
  const notice = encodeFunctionData({ abi: calls, functionName: 'Notice', args: ['0x42'] });

  it('keeps only the vouchers that pay the account, across pages, and resumes from its cursor', async () => {
    const outputs = [notice, mine, theirs, ...Array.from({ length: 120 }, () => theirs), mine];
    const first = await scan(fakeNode(outputs), APP, USER, { cursor: 0, mine: [] });
    expect(first.cursor).toBe(outputs.length);
    expect(first.mine.map((v) => v.index)).toEqual([1, outputs.length - 1]);
    const second = await scan(fakeNode([...outputs, mine]), APP, USER, first);
    expect(second.mine.map((v) => v.index)).toEqual([1, outputs.length - 1, outputs.length]);
  });
  it('starts over when the node has fewer outputs than were seen (another deployment)', async () => {
    const again = await scan(fakeNode([mine]), APP, USER, { cursor: 9, mine: [{ index: 4, raw: mine, claimed: true, tx: null }] });
    expect(again).toEqual({ cursor: 1, mine: [{ index: 0, raw: mine, claimed: false, tx: null }] });
  });
});
