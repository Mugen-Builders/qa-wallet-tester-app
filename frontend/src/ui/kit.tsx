// Small pieces shared by every screen: icons, status chips, alerts, the live dot.
import type { ReactNode } from 'react';
import type { ChipKey } from '../lib/store';

// Lucide paths, as drawn in the design (square caps, mitred joins).
const PATHS = {
  home: ['m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M9 22V12h6v10'],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'],
  settings: ['M21 4h-7', 'M10 4H3', 'M21 12h-9', 'M8 12H3', 'M21 20h-5', 'M12 20H3', 'M14 2v4', 'M8 10v4', 'M16 18v4'],
  deposit: ['M12 17V3', 'm6 11 6 6 6-6', 'M19 21H5'],
  withdraw: ['m18 9-6-6-6 6', 'M12 3v14', 'M5 21h14'],
  send: ['M7 7h10v10', 'M7 17 17 7'],
  receive: ['M17 7 7 17', 'M17 17H7V7'],
  copy: ['M8 8h12v12H8z', 'M4 16V4h12'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
  check: ['M20 6 9 17l-5-5'],
  x: ['M18 6 6 18', 'm6 6 12 12'],
  right: ['m9 18 6-6-6-6'],
  left: ['m15 18-6-6 6-6'],
  down: ['m6 9 6 6 6-6'],
  plus: ['M5 12h14', 'M12 5v14'],
  trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
  alert: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'],
  info: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 16v-4', 'M12 8h.01'],
  clock: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
  wallet: ['M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1', 'M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4'],
  paste: ['M9 2h6v4H9z', 'M15 4h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3'],
  offline: ['M2 2l20 20', 'M8.5 16.5a5 5 0 0 1 7 0', 'M5 12.86a10 10 0 0 1 5.17-2.69', 'M12 20h.01'],
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg className="ic" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true">
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

export type LiveKind = 'live' | 'updating' | 'reconnecting' | 'offline';
export const LIVE_LABEL: Record<LiveKind, string> = { live: 'Up to date', updating: 'Updating…', reconnecting: 'Reconnecting…', offline: 'Offline' };

export function Dot({ kind }: { kind: LiveKind }) {
  return <span aria-hidden="true" className={`dot${kind === 'live' ? '' : kind === 'offline' ? ' hollow' : ' pulse'}`} />;
}

const CHIPS: Record<ChipKey, [label: string, cls: string, icon: IconName]> = {
  wallet: ['Waiting for wallet', 'tag-outline', 'clock'],
  pending: ['Pending', 'tag-outline', 'clock'],
  requested: ['Requested', 'tag-outline', 'clock'],
  processing: ['Processing on Ethereum', 'tag-outline', 'clock'],
  instant: ['Confirmed instantly', 'tag-neutral', 'check'],
  l1: ['Confirmed on Ethereum', 'tag-neutral', 'check'],
  credited: ['Credited', 'tag-neutral', 'check'],
  ready: ['Ready to claim', 'tag-accent', 'deposit'],
  claimed: ['Claimed', 'tag-neutral', 'check'],
  failed: ['Failed', 'tag-accent', 'x'],
  noeffect: ['No effect · fee charged', 'tag-accent', 'alert'],
};
export const CHIP_KEYS = Object.keys(CHIPS) as ChipKey[];

export function Chip({ kind }: { kind: ChipKey }) {
  const [label, cls, icon] = CHIPS[kind];
  return (
    <span className={`tag ${cls}`} data-chip={kind}>
      <Icon name={icon} size={12} />
      {label}
    </span>
  );
}

export interface AlertAction {
  label: string;
  run: () => void;
}

export function Alert({ title, body, info, action }: { title: string; body: ReactNode; info?: boolean; action?: AlertAction }) {
  return (
    <div role="alert" className={`alert${info ? '' : ' warn'}`}>
      <Icon name={info ? 'info' : 'alert'} />
      <div>
        <div className="strong">{title}</div>
        <div className="text-muted">{body}</div>
        {action && (
          <button className="btn btn-ghost flush" onClick={action.run}>
            {action.label} <Icon name="right" size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

export function Msg({ children, warn = true }: { children: ReactNode; warn?: boolean }) {
  return (
    <div className={`msg${warn ? ' warn' : ' text-muted'}`}>
      <Icon name={warn ? 'alert' : 'check'} size={14} />
      <span>{children}</span>
    </div>
  );
}

export function Tech({ label = 'Technical details', rows }: { label?: string; rows: { k: string; v: string }[] }) {
  if (rows.length === 0) return null;
  return (
    <details className="tech">
      <summary className="text-muted">
        {label} <Icon name="down" size={14} />
      </summary>
      <div className="tech-body">
        {rows.map((r) => (
          <div key={r.k}>
            <span className="text-muted">{r.k}</span> {r.v}
          </div>
        ))}
      </div>
    </details>
  );
}

export function Bars({ states }: { states: ('on' | 'cur' | '')[] }) {
  return (
    <div className={`bars n${states.length}`}>
      {states.map((s, i) => (
        <div key={i} className={s} />
      ))}
    </div>
  );
}
