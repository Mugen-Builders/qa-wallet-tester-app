// The rollups node's JSON-RPC (`cartesi_listOutputs`, `cartesi_getOutput`): the vouchers the app
// emitted and, once their epoch's claim is computed, the proof `executeOutput` needs. Only used
// when VITE_NODE_URL is set. What a voucher pays, and to whom, is decoded here from its
// raw bytes (never taken from the node's own decoding) so that the page shows exactly what the
// transaction it asks the wallet to sign will do.
import { decodeFunctionData, getAddress, parseAbi, size, slice, type Address, type Hex } from 'viem';
import type { Move } from './codec';

export const outputAbi = parseAbi(['function Voucher(address destination, uint256 value, bytes payload)']);
const payoutAbi = parseAbi([
  'function transfer(address to, uint256 amount)',
  'function safeTransferFrom(address from, address to, uint256 tokenId)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
  'function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] amounts, bytes data)',
]);
export const applicationAbi = parseAbi([
  'struct OutputValidityProof { uint64 outputIndex; bytes32[] outputHashesSiblings; }',
  'function executeOutput(bytes output, OutputValidityProof proof)',
  'function validateOutput(bytes output, OutputValidityProof proof) view',
  'function wasOutputExecuted(uint256 outputIndex) view returns (bool)',
]);

export interface Payout {
  to: Address;
  move: Move;
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * What a withdrawal voucher of this app pays: one of the five shapes libcma emits (Ether sent
 * with an empty payload; `transfer` / `safeTransferFrom` / `safeBatchTransferFrom` out of the
 * application). Anything else (a notice, a delegate-call voucher, another call) is null.
 */
export function decodePayout(raw: Hex, app: Address): Payout | null {
  try {
    const out = decodeFunctionData({ abi: outputAbi, data: raw });
    const [destination, value, payload] = out.args;
    if (size(payload) === 0) return value > 0n ? { to: getAddress(destination), move: { kind: 'ether', amount: value } } : null;
    if (value !== 0n) return null;
    const call = decodeFunctionData({ abi: payoutAbi, data: payload });
    const token = getAddress(destination);
    if (call.functionName === 'transfer') {
      const [to, amount] = call.args;
      return { to: getAddress(to), move: { kind: 'erc20', token, amount } };
    }
    if (!sameAddress(call.args[0], app)) return null;
    const to = getAddress(call.args[1]);
    if (call.functionName === 'safeBatchTransferFrom') {
      const [, , ids, amounts] = call.args;
      if (ids.length === 0 || ids.length !== amounts.length) return null;
      return { to, move: { kind: 'erc1155Batch', token, ids: [...ids], amounts: [...amounts] } };
    }
    if (call.args.length === 3) return { to, move: { kind: 'erc721', token, id: call.args[2] } };
    return { to, move: { kind: 'erc1155', token, id: call.args[2], amount: call.args[3] } };
  } catch {
    return null;
  }
}

/** The 4-byte tag of a voucher output. */
export const VOUCHER_SELECTOR = '0x237a816f';
export const isVoucher = (raw: Hex) => size(raw) >= 4 && slice(raw, 0, 4) === VOUCHER_SELECTOR;

export class NodeError extends Error {}

export interface NodeOutput {
  index: number;
  raw: Hex;
  /** Present once the epoch's claim was computed; valid on-chain only once it was accepted. */
  siblings: Hex[] | null;
}

const TIMEOUT_MS = 10000;
const isHex = (v: unknown): v is Hex => typeof v === 'string' && /^0x([0-9a-fA-F]{2})*$/.test(v);

function parseOutput(o: unknown): NodeOutput {
  const r = (o ?? {}) as { index?: unknown; raw_data?: unknown; output_hashes_siblings?: unknown };
  const index = typeof r.index === 'string' && /^0x[0-9a-fA-F]+$/.test(r.index) ? Number(BigInt(r.index)) : NaN;
  if (!Number.isSafeInteger(index) || !isHex(r.raw_data)) throw new NodeError('the node answered a malformed output');
  const s = r.output_hashes_siblings;
  if (s != null && !(Array.isArray(s) && s.every((h) => isHex(h) && size(h) === 32))) throw new NodeError('the node answered a malformed proof');
  return { index, raw: r.raw_data, siblings: (s as Hex[] | null | undefined) ?? null };
}

export class NodeClient {
  private id = 0;
  constructor(
    private readonly url: string,
    private readonly app: Address,
    private readonly fetcher: typeof fetch = (...args) => fetch(...args),
  ) {}

  private async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    let body: { result?: unknown; error?: { message?: unknown } };
    try {
      const response = await this.fetcher(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params: { application: this.app, ...params } }),
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      body = await response.json();
    } catch {
      throw new NodeError('the node did not answer');
    }
    if (body?.error || body?.result == null) throw new NodeError(typeof body?.error?.message === 'string' ? body.error.message : 'the node refused the request');
    return body.result;
  }

  /** Outputs in index order, starting `offset` outputs in; `total` is how many the app has emitted. */
  async listOutputs(offset: number, limit: number): Promise<{ outputs: NodeOutput[]; total: number }> {
    const result = (await this.call('cartesi_listOutputs', { offset, limit })) as { data?: unknown; pagination?: { total_count?: unknown } };
    const total = result.pagination?.total_count;
    if (!Array.isArray(result.data) || typeof total !== 'number') throw new NodeError('the node answered an unknown shape');
    return { outputs: result.data.map(parseOutput), total };
  }

  async getOutput(index: number): Promise<NodeOutput> {
    const result = (await this.call('cartesi_getOutput', { output_index: `0x${index.toString(16)}` })) as { data?: unknown };
    const output = parseOutput(result.data);
    if (output.index !== index) throw new NodeError('the node answered another output');
    return output;
  }
}
