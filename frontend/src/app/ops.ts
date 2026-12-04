// A send or a withdrawal: one signed user op to the sequencer, then a check of what it did.
// The sequencer only says the op was ordered; whether the ledger call inside it worked is read
// back from the balances once the balance service has applied it.
import type { Address, Hex } from 'viem';
import type { Config } from 'wagmi';
import { signTypedData } from 'wagmi/actions';
import { accountId, encodeTransfer, encodeWithdraw, moveParts, type Move } from '../lib/codec';
import type { AppConfig } from '../lib/config';
import type { InspectClient } from '../lib/inspect';
import { isUserRejection, type L1 } from '../lib/l1';
import {
  TxError,
  USER_OP_TYPES,
  fitsUserOp,
  pinnedDomain,
  sameDomain,
  submitUserOp,
  type FeeQuote,
  type SequencerClient,
  type SignedUserOp,
} from '../lib/sequencer';

export interface Env {
  cfg: AppConfig;
  wagmi: Config;
  l1: L1;
  seq: SequencerClient;
  inspect: InspectClient;
}

export type ErrKey =
  | 'rejected'
  | 'insufficient'
  | 'noFee'
  | 'feeRose'
  | 'inProgress'
  | 'busy'
  | 'unavailable'
  | 'stale'
  | 'batchLarge'
  | 'tooMuch'
  | 'noEffect'
  | 'unknownToken'
  | 'walletFailed'
  | 'wrongApp'
  | 'refused';

export class OpError extends Error {
  constructor(
    readonly key: ErrKey,
    message = '',
  ) {
    super(message || key);
  }
}

export interface OpRequest {
  mode: 'send' | 'withdraw';
  move: Move;
  /** Transfer target (32-byte account id); null for a withdrawal. */
  to: Hex | null;
}

export type OpPhase = 'wallet' | 'sending' | 'busy';

export interface OpSent {
  nonce: number;
  quote: FeeQuote;
  data: Hex;
  tookMs: number;
  /** In-app balances read just before the op was submitted; null when they could not be read. */
  baseline: { sender: bigint[]; recipient: bigint[] | null } | null;
}

export type OpOutcome = 'ok' | 'noeffect' | 'unverified';

function fromTxError(e: unknown): OpError {
  if (e instanceof OpError) return e;
  if (!(e instanceof TxError)) return new OpError('unavailable', e instanceof Error ? e.message : '');
  const map: Record<TxError['kind'], ErrKey> = {
    badNonce: 'inProgress',
    feeRose: 'feeRose',
    noFee: 'noFee',
    busy: 'busy',
    unavailable: 'unavailable',
    noAnswer: 'unavailable',
    tooLarge: 'batchLarge',
    invalid: 'refused',
    rejected: 'refused',
  };
  return new OpError(map[e.kind], e.message);
}

async function readBaseline(env: Env, me: Address, req: OpRequest): Promise<OpSent['baseline']> {
  const parts = moveParts(req.move);
  try {
    const [sender, recipient] = await Promise.all([
      Promise.all(parts.map((p) => env.inspect.balance(me, p.asset))),
      req.to ? Promise.all(parts.map((p) => env.inspect.balance(req.to as Hex, p.asset))) : null,
    ]);
    return { sender, recipient };
  } catch {
    return null;
  }
}

/** Signs and submits; resolves once the sequencer has soft-confirmed the op. */
export async function sendOp(env: Env, me: Address, req: OpRequest, onPhase: (phase: OpPhase) => void): Promise<OpSent> {
  const data = req.to ? encodeTransfer(req.move, req.to) : encodeWithdraw(req.move);
  if (!fitsUserOp(data)) throw new OpError('batchLarge');
  const domain = pinnedDomain(env.cfg);
  let nonce: number;
  let quote: FeeQuote;
  try {
    // The page signs under its own pinned domain; a sequencer serving another one would only
    // refuse the signature, so say so before the wallet is asked for anything.
    const served = await env.seq.domain();
    if (!sameDomain(served, domain)) throw new OpError('wrongApp');
    [nonce, quote] = await Promise.all([env.seq.nonce(me), env.seq.fee()]);
  } catch (e) {
    throw fromTxError(e);
  }
  const message = { nonce, max_fee: quote.suggestedMaxFee, data };
  onPhase('wallet');
  let signature: Hex;
  try {
    signature = await signTypedData(env.wagmi, { account: me, domain, types: USER_OP_TYPES, primaryType: 'UserOp', message });
  } catch (e) {
    throw new OpError(isUserRejection(e) ? 'rejected' : 'walletFailed', e instanceof Error ? e.message : '');
  }
  const op: SignedUserOp = { message, signature, sender: me };
  const baseline = await readBaseline(env, me, req);
  onPhase('sending');
  const started = performance.now();
  try {
    await submitUserOp(env.seq, op, { onRetry: () => onPhase('busy') });
  } catch (e) {
    throw fromTxError(e);
  }
  return { nonce, quote, data, tookMs: performance.now() - started, baseline };
}

const APPLY_TIMEOUT_MS = 60_000;

/** Waits until the balance service has applied the op, then tells what it did from the balances. */
export async function verifyOp(env: Env, me: Address, req: OpRequest, sent: OpSent, cancelled: () => boolean = () => false): Promise<OpOutcome> {
  const deadline = Date.now() + APPLY_TIMEOUT_MS;
  for (;;) {
    if (cancelled()) return 'unverified';
    const applied = await env.inspect.nonce(me).then(
      (n) => n.nonce > sent.nonce,
      () => false,
    );
    if (applied) break;
    if (Date.now() > deadline) return 'unverified';
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (!sent.baseline) return 'unverified';
  // sending to one's own account moves nothing: there is no effect to look for
  if (req.to && req.to === accountId(me)) return 'unverified';
  const parts = moveParts(req.move);
  let after: OpSent['baseline'];
  let feeCap: bigint;
  try {
    [after, feeCap] = await Promise.all([readBaseline(env, me, req), env.inspect.feeLinear(sent.quote.suggestedMaxFee)]);
  } catch {
    return 'unverified';
  }
  if (!after) return 'unverified';
  const before = sent.baseline;
  const feeToken = env.cfg.feeToken.toLowerCase();
  const left = parts.map((_, i) => (before.sender[i] ?? 0n) - (after.sender[i] ?? 0n));
  const arrived = before.recipient && after.recipient ? parts.map((_, i) => (after.recipient?.[i] ?? 0n) - (before.recipient?.[i] ?? 0n)) : null;
  const allLeft = parts.every((p, i) => (left[i] ?? 0n) >= p.amount);
  const allArrived = arrived !== null && parts.every((p, i) => (arrived[i] ?? 0n) >= p.amount);
  if (allLeft || allArrived) return 'ok';
  // nothing left beyond (at most) the fee, and nothing arrived: the ledger refused the call
  const noneLeft = parts.every((p, i) => {
    const isFee = p.asset.kind === 'erc20' && p.asset.token.toLowerCase() === feeToken;
    return (left[i] ?? 0n) <= (isFee ? feeCap : 0n);
  });
  const noneArrived = arrived === null || arrived.every((a) => a <= 0n);
  return noneLeft && noneArrived ? 'noeffect' : 'unverified';
}
