// The sequencer's public listener (cartesi/sequencer docs/api.md, docs/sequencer.md here):
// GET /domain, /fee, /nonce and POST /tx with an EIP-712 signed UserOp. A 200 from /tx means the
// op is soft-confirmed (ordered), not that the ledger call inside it succeeded.
import { getAddress, isAddress, size, type Address, type Hex } from 'viem';
import { MAX_TX_BODY_BYTES, MAX_USER_OP_DATA_BYTES } from './codec';
import type { AppConfig } from './config';

export type TxFailure =
  | 'badNonce' // another op of this account got in first
  | 'feeRose' // max_fee below the frame's fee
  | 'noFee' // the fee-token balance does not cover the fee
  | 'busy' // 429: queue full
  | 'unavailable' // 503: answered, not taken
  | 'noAnswer' // a network failure or a timeout: the op may or may not have been taken
  | 'tooLarge' // 413, or a payload over the app's limit
  | 'invalid' // 400: the request or its signature was refused
  | 'rejected'; // 422 for any other reason

export class TxError extends Error {
  constructor(
    readonly kind: TxFailure,
    message: string,
    /** For badNonce: the nonce the sequencer expects. */
    readonly expectedNonce: number | null = null,
  ) {
    super(message);
  }
}

export interface Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
}

export interface FeeQuote {
  /** The open frame's fee exponent: what an op submitted now is charged. */
  fee: number;
  /** The max_fee to sign: head-room for the fee moving before the op is included. */
  suggestedMaxFee: number;
}

export interface UserOpMessage {
  nonce: number;
  max_fee: number;
  data: Hex;
}

export interface SignedUserOp {
  message: UserOpMessage;
  signature: Hex;
  sender: Address;
}

export const USER_OP_TYPES = {
  UserOp: [
    { name: 'nonce', type: 'uint32' },
    { name: 'max_fee', type: 'uint16' },
    { name: 'data', type: 'bytes' },
  ],
} as const;

/** The domain this page signs under. It is pinned from the page's configuration, never taken from the server. */
export function pinnedDomain(cfg: Pick<AppConfig, 'chainId' | 'app'>): Domain {
  return { name: 'CartesiAppSequencer', version: '1', chainId: cfg.chainId, verifyingContract: cfg.app };
}

export function sameDomain(a: Domain, b: Domain): boolean {
  return (
    a.name === b.name &&
    a.version === b.version &&
    a.chainId === b.chainId &&
    a.verifyingContract.toLowerCase() === b.verifyingContract.toLowerCase()
  );
}

/** The exact JSON body of POST /tx; throws tooLarge before anything is signed away. */
export function txBody(op: SignedUserOp): string {
  const body = JSON.stringify(op);
  if (size(op.message.data) > MAX_USER_OP_DATA_BYTES || new TextEncoder().encode(body).length > MAX_TX_BODY_BYTES) {
    throw new TxError('tooLarge', 'the action is too large for one request');
  }
  return body;
}

/** Whether `data` fits a user op once signed (the body carries 261 bytes besides the data's hex). */
export function fitsUserOp(data: Hex): boolean {
  const bytes = size(data);
  return bytes <= MAX_USER_OP_DATA_BYTES && 300 + 2 * bytes <= MAX_TX_BODY_BYTES;
}

export function classifyTxError(status: number, code: string, message: string): TxError {
  if (status === 429) return new TxError('busy', message);
  if (status === 503) return new TxError('unavailable', message);
  if (status === 413) return new TxError('tooLarge', message);
  if (status === 422) {
    const nonce = /bad nonce: expected (\d+), got (\d+)/.exec(message);
    if (nonce) return new TxError('badNonce', message, Number(nonce[1]));
    if (/max fee \d+ below base fee \d+/.test(message)) return new TxError('feeRose', message);
    if (/insufficient balance for fee/.test(message)) return new TxError('noFee', message);
    return new TxError('rejected', message);
  }
  if (status === 400) return new TxError(/too large/i.test(message) ? 'tooLarge' : 'invalid', message);
  return new TxError('unavailable', message || `the sequencer answered HTTP ${status} ${code}`);
}

const TIMEOUT_MS = 10000;

export class SequencerClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: typeof fetch = (...args) => fetch(...args),
  ) {}

  private async get(path: string): Promise<{ status: number; body: unknown }> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new TxError('noAnswer', 'the sequencer did not answer');
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      /* judged by status below */
    }
    return { status: response.status, body };
  }

  private failure(status: number, body: unknown): TxError {
    const b = (body ?? {}) as { code?: unknown; message?: unknown };
    return classifyTxError(status, typeof b.code === 'string' ? b.code : '', typeof b.message === 'string' ? b.message : '');
  }

  async domain(): Promise<Domain> {
    const { status, body } = await this.get('/domain');
    if (status !== 200) throw this.failure(status, body);
    const d = body as Partial<Record<keyof Domain, unknown>>;
    if (
      typeof d.name !== 'string' ||
      typeof d.version !== 'string' ||
      typeof d.chainId !== 'number' ||
      typeof d.verifyingContract !== 'string' ||
      !isAddress(d.verifyingContract, { strict: false })
    ) {
      throw new TxError('unavailable', 'the sequencer answered an unknown domain shape');
    }
    return { name: d.name, version: d.version, chainId: d.chainId, verifyingContract: getAddress(d.verifyingContract) };
  }

  /** 503 while no frame is open: a few quick retries before it is reported. */
  async fee(): Promise<FeeQuote> {
    for (let attempt = 0; ; attempt++) {
      const { status, body } = await this.get('/fee');
      const f = body as { fee?: unknown; suggested_max_fee?: unknown };
      if (status === 200 && typeof f?.fee === 'number' && typeof f.suggested_max_fee === 'number') {
        return { fee: f.fee, suggestedMaxFee: f.suggested_max_fee };
      }
      if (status !== 503 || attempt >= 4) throw this.failure(status === 200 ? 502 : status, body);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  /** The next nonce of `sender`, counting soft-confirmed ops. */
  async nonce(sender: Address): Promise<number> {
    const { status, body } = await this.get(`/nonce?sender=${sender}`);
    const n = (body as { next_nonce?: unknown })?.next_nonce;
    if (status !== 200 || typeof n !== 'number') throw this.failure(status === 200 ? 502 : status, body);
    if (n >= 0xffffffff) throw new TxError('rejected', 'this account has used every nonce');
    return n;
  }

  /** One POST /tx attempt of an already signed op. */
  async submit(op: SignedUserOp): Promise<void> {
    const body = txBody(op);
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}/tx`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      // the op may or may not have been taken: the caller resubmits the same signed op
      throw new TxError('noAnswer', 'the sequencer did not answer');
    }
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      /* judged by status below */
    }
    if (response.status === 200 && (parsed as { ok?: unknown })?.ok === true) return;
    throw this.failure(response.status === 200 ? 502 : response.status, parsed);
  }
}

export interface SubmitHooks {
  /** Called when an attempt is being repeated (queue full, or no answer). */
  onRetry?: (reason: 'busy' | 'unavailable' | 'noAnswer') => void;
  sleep?: (ms: number) => Promise<void>;
}

const RETRY_DELAYS_MS = [600, 1200, 2400, 4000];

/**
 * Submits a signed op until the sequencer gives a definite answer. The same signed op is sent
 * again after a timeout or a full queue (never a re-signed one). If an attempt went unanswered
 * and a later one says the nonce is already one ahead, the earlier attempt was the one taken.
 */
export async function submitUserOp(client: SequencerClient, op: SignedUserOp, hooks: SubmitHooks = {}): Promise<void> {
  const sleep = hooks.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let unanswered = false;
  for (let attempt = 0; ; attempt++) {
    try {
      await client.submit(op);
      return;
    } catch (e) {
      if (!(e instanceof TxError)) throw e;
      if (e.kind === 'badNonce' && unanswered && e.expectedNonce === op.message.nonce + 1) return;
      const delay = RETRY_DELAYS_MS[attempt];
      if ((e.kind !== 'busy' && e.kind !== 'unavailable' && e.kind !== 'noAnswer') || delay === undefined) throw e;
      if (e.kind === 'noAnswer') unanswered = true;
      hooks.onRetry?.(e.kind);
      await sleep(delay);
    }
  }
}
