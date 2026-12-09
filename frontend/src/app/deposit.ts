// A portal deposit, tracked through its four stages and kept in the account store so the
// tracker survives leaving the screen or reloading the page:
//   0 approve in wallet (tokens and collectibles)   1 deposit sent (wallet signs it)
//   2 confirmed on Ethereum (mined)                  3 credited in the app (the ledger shows it)
import type { Address } from 'viem';
import { assetKey, moveParts, type Move } from '../lib/codec';
import { isUserRejection } from '../lib/l1';
import type { AccountStore, StoredAct, StoredMove, StoredTrack, TrackError } from '../lib/store';
import { newId } from '../lib/store';
import type { Env } from './ops';

export function toStoredMove(m: Move): StoredMove {
  switch (m.kind) {
    case 'ether':
      return { kind: 'ether', amount: m.amount.toString() };
    case 'erc20':
      return { kind: 'erc20', token: m.token, amount: m.amount.toString() };
    case 'erc721':
      return { kind: 'erc721', token: m.token, id: m.id.toString() };
    case 'erc1155':
      return { kind: 'erc1155', token: m.token, id: m.id.toString(), amount: m.amount.toString() };
    case 'erc1155Batch':
      return { kind: 'erc1155Batch', token: m.token, ids: m.ids.map(String), amounts: m.amounts.map(String) };
  }
}

export function fromStoredMove(m: StoredMove): Move {
  switch (m.kind) {
    case 'ether':
      return { kind: 'ether', amount: BigInt(m.amount) };
    case 'erc20':
      return { kind: 'erc20', token: m.token, amount: BigInt(m.amount) };
    case 'erc721':
      return { kind: 'erc721', token: m.token, id: BigInt(m.id) };
    case 'erc1155':
      return { kind: 'erc1155', token: m.token, id: BigInt(m.id), amount: BigInt(m.amount) };
    case 'erc1155Batch':
      return { kind: 'erc1155Batch', token: m.token, ids: m.ids.map(BigInt), amounts: m.amounts.map(BigInt) };
  }
}

export function trackActive(t: StoredTrack | null): t is StoredTrack {
  return !!t && t.stage < 4 && !t.error;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class DepositRunner {
  private running = false;
  private stopped = false;

  constructor(
    private readonly env: Env,
    private readonly me: Address,
    private readonly store: AccountStore,
    private readonly hooks: { onCredited: (track: StoredTrack) => void; onProgress: () => void },
  ) {}

  /** The account changed or the page is going away: stop touching the store. */
  stop() {
    this.stopped = true;
  }

  private get track(): StoredTrack | null {
    return this.store.get().track;
  }

  private advance(patch: Partial<StoredTrack> = {}) {
    const t = this.track;
    if (!t) return;
    const now = Date.now();
    const times = t.times.slice();
    times[t.stage] = now - t.stageAt;
    const stage = (t.stage + 1) as StoredTrack['stage'];
    this.store.patchTrack({ ...patch, stage, times, stageAt: now, doneAt: stage === 4 ? now : null });
    this.hooks.onProgress();
  }

  private fail(error: TrackError) {
    const t = this.track;
    if (!t) return;
    this.store.patchTrack({ error });
    this.store.patchAct(t.actId, { status: 'failed' });
  }

  /** Starts a new deposit and records its activity entry. The caller has checked that none is in progress. */
  async start(move: Move, title: string, act: StoredAct): Promise<void> {
    const needsApproval = await this.env.l1.approvalNeeded(this.me, move);
    const now = Date.now();
    this.store.update((d) => ({
      acts: [act, ...d.acts],
      track: {
        id: newId('d'),
        actId: act.id,
        move: toStoredMove(move),
        title,
        stage: needsApproval ? 0 : 1,
        skipApprove: needsApproval ? null : move.kind === 'ether' ? 'ether' : 'approved',
        startedAt: now,
        stageAt: now,
        times: [null, null, null, null],
        approveHash: null,
        txHash: null,
        baseline: null,
        error: null,
        doneAt: null,
      },
    }));
    void this.run();
  }

  /** After a reload: go on waiting for what was already sent; never re-open the wallet unasked. */
  resume() {
    // a runner stopped by an unmount is started again by the next mount (React re-mounts in development)
    this.stopped = false;
    const t = this.track;
    if (!trackActive(t)) return;
    if ((t.stage === 0 && !t.approveHash) || t.stage === 1) {
      this.fail('interrupted');
      return;
    }
    void this.run();
  }

  /** "Try again" after a rejection, a revert or an interruption. */
  async retry(): Promise<void> {
    const t = this.track;
    if (!t || !t.error) return;
    const move = fromStoredMove(t.move);
    let needsApproval: boolean;
    try {
      needsApproval = await this.env.l1.approvalNeeded(this.me, move);
    } catch {
      return; // Ethereum unreachable: the error stays on screen
    }
    this.store.patchTrack({
      error: null,
      stage: needsApproval ? 0 : 1,
      skipApprove: needsApproval ? null : move.kind === 'ether' ? 'ether' : 'approved',
      approveHash: null,
      txHash: null,
      baseline: null,
      stageAt: Date.now(),
    });
    this.store.patchAct(t.actId, { status: 'pending' });
    void this.run();
  }

  dismiss() {
    if (!trackActive(this.track)) this.store.update(() => ({ track: null }));
  }

  private async mined(hash: `0x${string}`): Promise<boolean | null> {
    while (!this.stopped) {
      try {
        return await this.env.l1.mined(hash);
      } catch {
        await sleep(3000); // Ethereum unreachable or still waiting: keep watching the same transaction
      }
    }
    return null;
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    try {
      while (!this.stopped) {
        const t = this.track;
        if (!trackActive(t)) return;
        const move = fromStoredMove(t.move);
        const parts = moveParts(move);
        if (t.stage === 0) {
          let hash = t.approveHash;
          if (!hash) {
            hash = await this.env.l1.sendApproval(move);
            this.store.patchTrack({ approveHash: hash });
          }
          const ok = await this.mined(hash);
          if (ok === null) return;
          if (!ok) return this.fail('failed');
          this.advance();
        } else if (t.stage === 1) {
          // Crediting is recognised by the balances rising above what they are now, so they must
          // be readable before anything leaves the wallet.
          let baseline: Record<string, string>;
          try {
            const values = await Promise.all(parts.map((p) => this.env.inspect.balance(this.me, p.asset)));
            baseline = Object.fromEntries(parts.map((p, i) => [assetKey(p.asset), (values[i] ?? 0n).toString()]));
          } catch {
            return this.fail('unavailable');
          }
          const hash = await this.env.l1.sendDeposit(move);
          this.advance({ txHash: hash, baseline });
        } else if (t.stage === 2) {
          if (!t.txHash) return this.fail('interrupted');
          const ok = await this.mined(t.txHash);
          if (ok === null) return;
          if (!ok) return this.fail('failed');
          this.store.patchAct(t.actId, { status: 'l1' });
          this.advance();
        } else {
          const credited = await Promise.all(
            parts.map(async (p) => {
              const base = BigInt(t.baseline?.[assetKey(p.asset)] ?? '0');
              return (await this.env.inspect.balance(this.me, p.asset)) >= base + p.amount;
            }),
          ).then(
            (all) => all.every(Boolean),
            () => false,
          );
          if (credited) {
            this.store.patchAct(t.actId, { status: 'credited' });
            this.advance();
            const done = this.track;
            if (done) this.hooks.onCredited(done);
            return;
          }
          await sleep(1500);
        }
      }
    } catch (e) {
      // only the two wallet requests can throw here
      this.fail(isUserRejection(e) ? 'rejected' : 'failed');
    } finally {
      this.running = false;
    }
  }
}
