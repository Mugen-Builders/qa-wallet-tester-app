// Rows and figures several screens share.
import { useApp, useNow, type NftRow, type TokenRow } from '../app/context';
import { trackActive } from '../app/deposit';
import { dayLabel, duration, formatAmount, timeLabel } from '../lib/format';
import type { StoredAct, StoredTrack } from '../lib/store';
import { Bars, Chip, Icon, type IconName } from './kit';

export const STAGES = ['Approve in wallet', 'Deposit sent', 'Confirmed on Ethereum', 'Credited in the app'] as const;

export function tokenAmount(t: TokenRow, value: bigint | null): string {
  return value === null || t.decimals === null ? '…' : formatAmount(value, t.decimals);
}

export function nftQty(n: NftRow, qty: bigint | null): string {
  if (qty === null) return '…';
  if (n.kind === 'erc721') return qty > 0n ? '1 of 1' : '0';
  return `×${qty}`;
}

const ACT_ICON: Record<StoredAct['type'], IconName> = { deposit: 'deposit', send: 'send', receive: 'receive', withdraw: 'withdraw', claim: 'check' };

export function ActRow({ act, top, sub }: { act: StoredAct; top?: boolean; sub: 'asset' | 'day' }) {
  const { setModal } = useApp();
  return (
    <button className={`row-btn act${top ? ' top' : ''}`} onClick={() => setModal({ type: 'act', id: act.id })} data-act={act.type}>
      <span className="act-icon">
        <Icon name={ACT_ICON[act.type]} size={16} />
      </span>
      <span style={{ minWidth: 0 }}>
        <span className="row-title">{act.title}</span>
        <span className="row-sub text-muted">
          {sub === 'asset' ? act.asset : dayLabel(act.ts)} · {timeLabel(act.ts)}
        </span>
      </span>
      <span className="row-end">
        <span className="strong num">{act.amt}</span>
        <Chip kind={act.status} />
      </span>
    </button>
  );
}

/** Which of the four stages is done, current or skipped. */
export function stageStates(t: StoredTrack): ('done' | 'cur' | 'skip' | 'todo')[] {
  return STAGES.map((_, k) => {
    if (k === 0 && t.skipApprove) return 'skip';
    if (k < t.stage) return 'done';
    return k === t.stage && t.stage < 4 ? 'cur' : 'todo';
  });
}

export function TrackCard({ track }: { track: StoredTrack }) {
  const { go } = useApp();
  const now = useNow();
  const active = trackActive(track);
  const done = track.stage === 4;
  return (
    <button className="track-card" onClick={() => go({ name: 'tracker' })} data-testid="track-card">
      <div className="top">
        <span className="strong" style={{ flex: 1 }}>
          {done ? `Deposit credited — ${track.title}` : `Depositing ${track.title}`}
        </span>
        <span className="text-muted small num">
          {done ? `Finished in ${duration((track.doneAt ?? now) - track.startedAt)}` : active ? `${duration(now - track.startedAt)} elapsed` : ''}
        </span>
        <Icon name="right" size={14} />
      </div>
      <Bars states={stageStates(track).map((s) => (s === 'done' || s === 'skip' ? 'on' : s === 'cur' ? 'cur' : ''))} />
      <div className="text-muted small">{track.error ? 'Stopped — open to see why' : done ? 'All done' : `Now: ${STAGES[track.stage as 0 | 1 | 2 | 3]}`}</div>
    </button>
  );
}
