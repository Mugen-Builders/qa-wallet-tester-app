import type { ReactNode } from 'react';
import { useApp, type Screen } from '../app/context';
import { shortAddress } from '../lib/format';
import { Dot, Icon, LIVE_LABEL, type IconName } from './kit';

type Section = 'home' | 'activity' | 'withdrawals' | 'settings';
const NAV: [Section, string, IconName][] = [
  ['home', 'Home', 'home'],
  ['activity', 'Activity', 'activity'],
  ['withdrawals', 'Withdrawals', 'inbox'],
  ['settings', 'Settings', 'settings'],
];

function sectionOf(screen: Screen): Section {
  switch (screen.name) {
    case 'activity':
    case 'withdrawals':
    case 'settings':
      return screen.name;
    case 'states':
      return 'settings';
    default:
      return 'home';
  }
}

export function Brand({ name = 'QA Wallet' }: { name?: string }) {
  return (
    <div className="brand">
      <span className="brand-mark">
        <Icon name="wallet" size={14} />
      </span>
      <span className="brand-name">{name}</span>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { env, account, ledger, claims, screen, go, toast, disconnect } = useApp();
  const current = sectionOf(screen);
  const ready = claims.readyCount;
  const copy = () => {
    navigator.clipboard?.writeText(account).then(
      () => toast('Address copied'),
      () => toast("Couldn't copy — select the address in Settings instead"),
    );
  };
  return (
    <>
      <div className="shell">
        <aside className="side">
          <Brand />
          <nav className="side-nav" aria-label="Sections">
            {NAV.map(([key, label, icon]) => (
              <button key={key} className="nav-item" aria-current={current === key ? 'page' : undefined} onClick={() => go({ name: key })}>
                <Icon name={icon} size={20} />
                <span className="label">{label}</span>
                {key === 'withdrawals' && ready > 0 && <span className="tag tag-accent">{ready}</span>}
              </button>
            ))}
          </nav>
          <div className="side-foot">
            <div className="live" data-live={ledger.status}>
              <Dot kind={ledger.status} />
              <span>{LIVE_LABEL[ledger.status]}</span>
            </div>
            <div className="text-muted" style={{ fontSize: 12 }}>
              {env.cfg.chainName}
            </div>
          </div>
        </aside>
        <div className="shell-body">
          <header className="topbar">
            <span className="brand-mark narrow-only">
              <Icon name="wallet" size={14} />
            </span>
            <div className="spacer" />
            <div className="live" title={LIVE_LABEL[ledger.status]}>
              <Dot kind={ledger.status} />
              <span className="text-muted wide-only">{LIVE_LABEL[ledger.status]}</span>
            </div>
            <div className="acct">
              <span className="acct-badge" aria-hidden="true">
                {account.slice(2, 4)}
              </span>
              <span className="acct-addr" title={account}>
                {shortAddress(account)}
              </span>
              <button className="btn btn-icon" onClick={copy} aria-label="Copy address" title="Copy address">
                <Icon name="copy" size={14} />
              </button>
              <button className="btn btn-icon" onClick={disconnect} aria-label="Disconnect" title="Disconnect">
                <Icon name="logout" size={14} />
              </button>
            </div>
          </header>
          <main className="main">{children}</main>
        </div>
      </div>
      <nav className="bottom-nav" aria-label="Sections">
        {NAV.map(([key, label, icon]) => (
          <button key={key} className="bottom-item" aria-current={current === key ? 'page' : undefined} onClick={() => go({ name: key })}>
            <Icon name={icon} size={20} />
            {label}
            {key === 'withdrawals' && ready > 0 && <span className="bottom-badge">{ready}</span>}
          </button>
        ))}
      </nav>
    </>
  );
}
