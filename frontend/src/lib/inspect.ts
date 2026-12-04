// Reads from qa-wallet-inspect (docs/sequencer.md): the soft-confirmed state, polled. The server
// holds at most 16 inspects at once (429 above), so this client never has more than a few open.
import type { Address, Hex } from 'viem';
import { balanceQuery, decodeReport, feeQuery, isNotFound, nonceQuery, type Asset } from './codec';

export type InspectFailure = 'syncing' | 'busy' | 'unreachable' | 'unexpected';

export class InspectError extends Error {
  constructor(
    readonly kind: InspectFailure,
    message: string,
  ) {
    super(message);
  }
}

export interface InspectAnswer {
  reports: Hex[];
  /** The follower's input count behind the answer; it can go down when the follower re-syncs. */
  count: number;
}

const MAX_CONCURRENT = 4;
const TIMEOUT_MS = 8000;
const RETRY_DELAYS_MS = [250, 750];

export class InspectClient {
  private active = 0;
  private waiting: (() => void)[] = [];
  private feeCache = new Map<number, bigint>();

  constructor(
    private readonly baseUrl: string,
    private readonly app: Address,
    private readonly fetcher: typeof fetch = (...args) => fetch(...args),
  ) {}

  private async slot<T>(run: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_CONCURRENT) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
    try {
      return await run();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  private async once(payload: string): Promise<InspectAnswer> {
    let response: Response;
    try {
      // text/plain keeps this a "simple" request: no preflight per poll
      response = await this.fetcher(`${this.baseUrl}/inspect/${this.app}`, {
        method: 'POST',
        body: payload,
        headers: { 'content-type': 'text/plain' },
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new InspectError('unreachable', 'the balance service did not answer');
    }
    if (response.status === 503) throw new InspectError('syncing', 'the balance service is catching up');
    if (response.status === 429) throw new InspectError('busy', 'the balance service is busy');
    if (!response.ok) throw new InspectError('unexpected', `the balance service answered HTTP ${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new InspectError('unexpected', 'the balance service answered something that is not JSON');
    }
    const b = body as { reports?: unknown; processed_input_count?: unknown };
    if (!Array.isArray(b.reports) || typeof b.processed_input_count !== 'number') {
      throw new InspectError('unexpected', 'the balance service answered an unknown shape');
    }
    const reports = b.reports.map((r) => (r as { payload?: unknown })?.payload);
    if (!reports.every((p): p is Hex => typeof p === 'string' && /^0x([0-9a-fA-F]{2})*$/.test(p))) {
      throw new InspectError('unexpected', 'the balance service answered a malformed report');
    }
    return { reports, count: b.processed_input_count };
  }

  /** One inspect; a busy or catching-up answer is retried briefly before it is reported. */
  query(payload: string, retries = RETRY_DELAYS_MS.length): Promise<InspectAnswer> {
    return this.slot(async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.once(payload);
        } catch (e) {
          const retryable = e instanceof InspectError && (e.kind === 'busy' || e.kind === 'syncing');
          const delay = RETRY_DELAYS_MS[attempt];
          if (!retryable || attempt >= retries || delay === undefined) throw e;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    });
  }

  private async value(payload: string, zeroIfNotFound: boolean): Promise<{ value: bigint; count: number }> {
    const { reports, count } = await this.query(payload);
    const first = reports[0];
    if (first === undefined) throw new InspectError('unexpected', 'the balance service answered no report');
    const report = decodeReport(first);
    if (report.ok) return { value: report.value, count };
    if (zeroIfNotFound && isNotFound(report)) return { value: 0n, count };
    throw new InspectError('unexpected', report.error);
  }

  /** A balance of the soft-confirmed ledger; an account or asset the ledger never saw is 0. */
  async balance(account: Address | Hex, asset: Asset): Promise<bigint> {
    return (await this.value(balanceQuery(account, asset), true)).value;
  }

  /** The user-op nonce the app expects from `address`, with the follower's input count. */
  async nonce(address: Address): Promise<{ nonce: number; count: number }> {
    const { value, count } = await this.value(nonceQuery(address), false);
    return { nonce: Number(value), count };
  }

  /** `fee::to_linear(exponent)`: what a user op costs in fee-token units at that fee exponent. */
  async feeLinear(exponent: number): Promise<bigint> {
    const cached = this.feeCache.get(exponent);
    if (cached !== undefined) return cached;
    const { value } = await this.value(feeQuery(exponent), false);
    this.feeCache.set(exponent, value);
    return value;
  }
}
