// The app's wire formats: libcma ledger calldata (the `data` of a user op, executed exactly like
// a direct input from the signer), inspect queries and their reports. Signatures are those of
// third-party/machine-asset-tools/include/libcma/parser.h; the trailing `bytes` is decoded and
// ignored by the app, so it is always empty here.
import { encodeFunctionData, hexToBigInt, hexToString, pad, parseAbi, size, type Address, type Hex } from 'viem';

export const ledgerAbi = parseAbi([
  'function WithdrawEther(uint256 amount, bytes execLayerData)',
  'function WithdrawErc20(address token, uint256 amount, bytes execLayerData)',
  'function WithdrawErc721(address token, uint256 tokenId, bytes execLayerData)',
  'function WithdrawErc1155Single(address token, uint256 tokenId, uint256 amount, bytes execLayerData)',
  'function WithdrawErc1155Batch(address token, uint256[] tokenIds, uint256[] amounts, bytes execLayerData)',
  'function TransferEther(bytes32 to, uint256 amount, bytes execLayerData)',
  'function TransferErc20(address token, bytes32 to, uint256 amount, bytes execLayerData)',
  'function TransferErc721(address token, bytes32 to, uint256 tokenId, bytes execLayerData)',
  'function TransferErc1155Single(address token, bytes32 to, uint256 tokenId, uint256 amount, bytes execLayerData)',
  'function TransferErc1155Batch(address token, bytes32 to, uint256[] tokenIds, uint256[] amounts, bytes execLayerData)',
]);

/** One balance of the ledger. An ERC-721 is a balance of 0 or 1 under its token id. */
export type Asset =
  | { kind: 'ether' }
  | { kind: 'erc20'; token: Address }
  | { kind: 'erc721'; token: Address; id: bigint }
  | { kind: 'erc1155'; token: Address; id: bigint };

/** What one deposit, transfer or withdrawal moves. */
export type Move =
  | { kind: 'ether'; amount: bigint }
  | { kind: 'erc20'; token: Address; amount: bigint }
  | { kind: 'erc721'; token: Address; id: bigint }
  | { kind: 'erc1155'; token: Address; id: bigint; amount: bigint }
  | { kind: 'erc1155Batch'; token: Address; ids: bigint[]; amounts: bigint[] };

export const UINT256_MAX = (1n << 256n) - 1n;
/** Balances of the accounts-drive (fee) token are uint96 records. */
export const UINT96_MAX = (1n << 96n) - 1n;
/** application_engine_max_method_payload_bytes (src/lib/app_engine.cpp). */
export const MAX_USER_OP_DATA_BYTES = 2048;
/** The sequencer refuses a larger POST /tx body; it binds before the data limit does. */
export const MAX_TX_BODY_BYTES = 4096;

/** The ledger account of a wallet: its address left-padded to 32 bytes. */
export function accountId(address: Address): Hex {
  return pad(address.toLowerCase() as Hex, { size: 32 });
}

/** A 32-byte account id as typed by the user ("advanced" recipient), or null. */
export function parseAccountId(text: string): Hex | null {
  const t = text.trim();
  return /^0x[0-9a-fA-F]{64}$/.test(t) ? (t.toLowerCase() as Hex) : null;
}

export function encodeTransfer(move: Move, target: Hex): Hex {
  if (size(target) !== 32) throw new Error('a transfer target is a 32-byte account id');
  const to = target.toLowerCase() as Hex;
  switch (move.kind) {
    case 'ether':
      return encodeFunctionData({ abi: ledgerAbi, functionName: 'TransferEther', args: [to, move.amount, '0x'] });
    case 'erc20':
      return encodeFunctionData({ abi: ledgerAbi, functionName: 'TransferErc20', args: [move.token, to, move.amount, '0x'] });
    case 'erc721':
      return encodeFunctionData({ abi: ledgerAbi, functionName: 'TransferErc721', args: [move.token, to, move.id, '0x'] });
    case 'erc1155':
      return encodeFunctionData({
        abi: ledgerAbi,
        functionName: 'TransferErc1155Single',
        args: [move.token, to, move.id, move.amount, '0x'],
      });
    case 'erc1155Batch':
      checkBatch(move);
      return encodeFunctionData({
        abi: ledgerAbi,
        functionName: 'TransferErc1155Batch',
        args: [move.token, to, move.ids, move.amounts, '0x'],
      });
  }
}

export function encodeWithdraw(move: Move): Hex {
  switch (move.kind) {
    case 'ether':
      return encodeFunctionData({ abi: ledgerAbi, functionName: 'WithdrawEther', args: [move.amount, '0x'] });
    case 'erc20':
      return encodeFunctionData({ abi: ledgerAbi, functionName: 'WithdrawErc20', args: [move.token, move.amount, '0x'] });
    case 'erc721':
      return encodeFunctionData({ abi: ledgerAbi, functionName: 'WithdrawErc721', args: [move.token, move.id, '0x'] });
    case 'erc1155':
      return encodeFunctionData({
        abi: ledgerAbi,
        functionName: 'WithdrawErc1155Single',
        args: [move.token, move.id, move.amount, '0x'],
      });
    case 'erc1155Batch':
      checkBatch(move);
      return encodeFunctionData({
        abi: ledgerAbi,
        functionName: 'WithdrawErc1155Batch',
        args: [move.token, move.ids, move.amounts, '0x'],
      });
  }
}

function checkBatch(move: Extract<Move, { kind: 'erc1155Batch' }>) {
  if (move.ids.length === 0 || move.ids.length !== move.amounts.length) throw new Error('a batch needs one amount per token id');
}

/** The balances a move changes, with the amount of each. */
export function moveParts(move: Move): { asset: Asset; amount: bigint }[] {
  switch (move.kind) {
    case 'ether':
      return [{ asset: { kind: 'ether' }, amount: move.amount }];
    case 'erc20':
      return [{ asset: { kind: 'erc20', token: move.token }, amount: move.amount }];
    case 'erc721':
      return [{ asset: { kind: 'erc721', token: move.token, id: move.id }, amount: 1n }];
    case 'erc1155':
      return [{ asset: { kind: 'erc1155', token: move.token, id: move.id }, amount: move.amount }];
    case 'erc1155Batch': {
      // the same id twice in a batch is one balance moved twice
      const merged = new Map<bigint, bigint>();
      move.ids.forEach((id, i) => merged.set(id, (merged.get(id) ?? 0n) + (move.amounts[i] ?? 0n)));
      return [...merged].map(([id, amount]) => ({ asset: { kind: 'erc1155', token: move.token, id }, amount }));
    }
  }
}

export function assetKey(asset: Asset): string {
  switch (asset.kind) {
    case 'ether':
      return 'ether';
    case 'erc20':
      return `erc20:${asset.token.toLowerCase()}`;
    default:
      return `${asset.kind}:${asset.token.toLowerCase()}:${asset.id}`;
  }
}

// ---- inspect ----

function idHex(id: bigint): string {
  if (id < 0n || id > UINT256_MAX) throw new Error('token id out of range');
  return `0x${id.toString(16)}`;
}

/** `ledger_getBalance`: every param is a string; 1 = Ether, 2 = ERC-20, 3 = ERC-721 / ERC-1155. */
export function balanceQuery(account: Address | Hex, asset: Asset): string {
  const params: string[] = [account.toLowerCase()];
  if (asset.kind !== 'ether') params.push(asset.token.toLowerCase());
  if (asset.kind === 'erc721' || asset.kind === 'erc1155') params.push(idHex(asset.id));
  return JSON.stringify({ method: 'ledger_getBalance', params });
}

export function nonceQuery(address: Address): string {
  return JSON.stringify({ method: 'ledger_getNonce', params: [address.toLowerCase()] });
}

/** `qa_fee`: a fee exponent to token units. */
export function feeQuery(exponent: number): string {
  return JSON.stringify({ method: 'qa_fee', params: [exponent] });
}

export type Report = { ok: true; value: bigint } | { ok: false; error: string; code: number | null };

/**
 * A query's report: 32 big-endian bytes, or `{"error":…}` (the follower always answers
 * `Accepted`, a refused query is told by its report).
 */
export function decodeReport(payload: Hex): Report {
  if (size(payload) === 32) return { ok: true, value: hexToBigInt(payload) };
  let text: string;
  try {
    text = hexToString(payload);
  } catch {
    return { ok: false, error: 'unreadable report', code: null };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
      const { error, code } = parsed as { error: unknown; code?: unknown };
      return { ok: false, error: String(error), code: typeof code === 'number' ? code : null };
    }
  } catch {
    /* not JSON */
  }
  return { ok: false, error: `unexpected report: ${text.slice(0, 120)}`, code: null };
}

/** libcma answers a balance of something the ledger has never seen with an error, not zero. */
export function isNotFound(report: Report): boolean {
  return !report.ok && /not found/i.test(report.error);
}
