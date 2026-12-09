// Withdrawals, Activity, Settings and the status reference.
import { useState } from 'react';
import { ClaimError, type ClaimFailure } from '../app/claims';
import { useApp } from '../app/context';
import { dayLabel, shortAddress, timeLabel } from '../lib/format';
import type { StoredAct } from '../lib/store';
import { useTheme } from './theme';
import { Alert, Bars, CHIP_KEYS, Chip, Dot, Icon, LIVE_LABEL, Tech, type LiveKind } from './kit';
import { useFeePhrase } from './Home';
import { ERR_KEYS, errorCopy } from './messages';
import { ActRow } from './rows';

const WD_ORDER = { requested: 0, processing: 1, ready: 2, claimed: 3 } as const;

const CLAIM_ERRORS: Record<ClaimFailure, { title: string; body: string }> = {
  rejected: { title: 'Signature rejected', body: 'You declined the transaction in your wallet. The withdrawal is still ready to claim.' },
  failed: { title: "The claim didn't go through", body: 'Ethereum rejected the transaction or your wallet returned an error. Nothing was lost — the withdrawal is still yours to claim.' },
  notReady: { title: 'Not ready yet', body: "This withdrawal can't be claimed at the moment. Its status updates by itself; try again when it shows Ready to claim." },
};

export function Withdrawals() {
  const { withdrawals, claims, claimWithdrawal, go, toast } = useApp();
  const [failure, setFailure] = useState<{ index: number; kind: ClaimFailure } | null>(null);
  const claim = async (index: number) => {
    setFailure(null);
    try {
      await claimWithdrawal(index);
      toast('Withdrawal claimed — it is in your Ethereum wallet');
    } catch (e) {
      setFailure({ index, kind: e instanceof ClaimError ? e.kind : 'failed' });
    }
  };
  return (
    <>
      <div className="rule-b" style={{ display: 'flex', alignItems: 'end', justifyContent: 'space-between', gap: 'var(--space-3)' }}>
        <h2 style={{ margin: 0 }}>Withdrawals</h2>
        <button className="btn btn-secondary" onClick={() => go({ name: 'form', mode: 'withdraw' })}>
          <Icon name="withdraw" size={14} /> New withdrawal
        </button>
      </div>
      <p className="lede text-muted">
        A withdrawal leaves the app once the sequencer includes it, is then processed on Ethereum, and finally has to be claimed from your wallet. Claiming is a
        separate Ethereum transaction and costs gas.
      </p>
      <div className="wd-steps text-muted">
        <span>1 Requested</span>
        <span>2 Processing on Ethereum</span>
        <span>3 Ready to claim</span>
        <span>4 Claimed</span>
      </div>
      {!claims.enabled && withdrawals.length > 0 && (
        <Alert
          info
          title="Claiming isn't available from this page"
          body="This page isn't connected to a rollups node, so it can't follow withdrawals after they are requested. They still become claimable on Ethereum; claim them with the operator's tools."
        />
      )}
      {claims.enabled && claims.stale && (
        <Alert info title="Withdrawal statuses may be out of date" body="We couldn't reach the node or Ethereum just now. Retrying — your withdrawals are safe." />
      )}
      {claims.enabled && !claims.loaded && !claims.stale && (
        <div aria-busy="true" className="stack gap-2" data-testid="withdrawals-loading">
          <div className="skel" style={{ height: 56 }} />
          <div className="skel" style={{ height: 56 }} />
        </div>
      )}
      <div className="stack">
        {withdrawals.map((w) => (
          <div key={w.id} className="wd-item" data-testid="withdrawal" data-status={w.status} data-index={w.index ?? undefined}>
            <div className="wd-top">
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="row-title" style={{ whiteSpace: 'normal' }}>
                  {w.summary}
                </span>
                <span className="row-sub text-muted">
                  {w.asset}
                  {w.ts !== null ? ` · Requested ${dayLabel(w.ts).toLowerCase()}, ${timeLabel(w.ts)}` : ''}
                </span>
              </span>
              <Chip kind={w.status} />
              {w.status === 'ready' && w.index !== null && (
                <button className="btn btn-primary h44" disabled={claims.claiming !== null} onClick={() => void claim(w.index as number)}>
                  {claims.claiming === w.index ? 'Claiming…' : 'Claim'}
                </button>
              )}
            </div>
            <Bars states={[0, 1, 2, 3].map((k) => (k <= WD_ORDER[w.status] ? (w.status === 'ready' && k === 2 ? 'cur' : 'on') : ''))} />
            {claims.claiming === w.index && w.index !== null && <p className="text-muted small">Confirm the transaction in your wallet, then wait for Ethereum to include it.</p>}
            {failure && failure.index === w.index && <Alert {...CLAIM_ERRORS[failure.kind]} />}
            {w.index !== null && <Tech rows={[{ k: 'Output index', v: String(w.index) }, ...(w.tx ? [{ k: 'Claim tx', v: w.tx }] : [])]} />}
          </div>
        ))}
      </div>
      {withdrawals.length === 0 && (!claims.enabled || claims.loaded) && (
        <section className="empty">
          <div className="icon-box">
            <Icon name="inbox" />
          </div>
          <h3>No withdrawals yet</h3>
          <p className="text-muted">When you move assets back to Ethereum, each withdrawal shows up here until you've claimed it.</p>
        </section>
      )}
    </>
  );
}

export function Activity() {
  const { data } = useApp();
  const groups: { day: string; items: StoredAct[] }[] = [];
  for (const act of data.acts) {
    const day = dayLabel(act.ts);
    const last = groups[groups.length - 1];
    if (last?.day === day) last.items.push(act);
    else groups.push({ day, items: [act] });
  }
  return (
    <>
      <div className="rule-b stack gap-1">
        <h2 style={{ margin: 0 }}>Activity</h2>
        <p className="lede text-muted">
          Every deposit, send, receive and withdrawal made or seen from this browser, newest first. Open a row to see addresses, the fee paid and technical
          details.
        </p>
      </div>
      {groups.map((g) => (
        <section key={g.day} className="stack">
          <h6 className="text-muted" style={{ margin: 0, padding: 'var(--space-2) 0' }}>
            {g.day}
          </h6>
          {g.items.map((a) => (
            <ActRow key={a.id} act={a} top sub="asset" />
          ))}
        </section>
      ))}
      {data.acts.length === 0 && (
        <section className="empty">
          <div className="icon-box">
            <Icon name="activity" />
          </div>
          <h3>Nothing here yet</h3>
          <p className="text-muted">Deposits, sends and withdrawals will appear here as you make them.</p>
        </section>
      )}
      <p className="note text-muted" style={{ paddingTop: 'var(--space-3)', borderTop: '2px solid var(--color-divider)' }}>
        <Icon name="info" size={14} /> History is kept on this device only. Clearing your browser data, or using another browser, starts it fresh.
      </p>
    </>
  );
}

export function Settings() {
  const { env, ledger, sequencerUp, ethereumUp, go, setModal, toast } = useApp();
  const { theme, setTheme } = useTheme();
  const balanceState: [LiveKind, string] =
    ledger.status === 'offline' ? ['offline', 'Unreachable'] : ledger.status === 'reconnecting' ? ['reconnecting', 'Retrying'] : ledger.status === 'updating' ? ['updating', 'Updating'] : ['live', 'Operational'];
  const services: { name: string; desc: string; state: [LiveKind, string] }[] = [
    { name: 'Sequencer', desc: 'Orders and confirms actions in the app', state: sequencerUp ? ['live', 'Operational'] : ['offline', 'Unreachable'] },
    { name: 'Balance service', desc: 'Keeps your balances live', state: balanceState },
    { name: 'Ethereum', desc: 'Deposits, withdrawals and claims', state: ethereumUp ? ['live', 'Operational'] : ['offline', 'Unreachable'] },
  ];
  const copyApp = () =>
    navigator.clipboard?.writeText(env.cfg.app).then(
      () => toast('App address copied'),
      () => toast("Couldn't copy the address"),
    );
  return (
    <>
      <div className="rule-b">
        <h2 style={{ margin: 0 }}>Settings</h2>
      </div>
      <section className="stack">
        <h6 style={{ margin: '0 0 var(--space-2)' }}>Network</h6>
        <div className="kv flat">
          <span className="text-muted">Network</span>
          <span>{env.cfg.chainName}</span>
        </div>
        <div className="kv flat" style={{ alignItems: 'center', borderBottom: '1px solid var(--color-divider)' }}>
          <span className="text-muted">App address</span>
          <span className="num" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }} title={env.cfg.app}>
            {shortAddress(env.cfg.app)}
            <button className="btn btn-icon" onClick={copyApp} aria-label="Copy app address">
              <Icon name="copy" size={14} />
            </button>
          </span>
        </div>
      </section>
      <section className="stack">
        <h6 style={{ margin: '0 0 var(--space-2)' }}>Service status</h6>
        {services.map((s) => (
          <div key={s.name} className="svc" data-service={s.name}>
            <span>
              <span className="row-title">{s.name}</span>
              <span className="row-sub text-muted">{s.desc}</span>
            </span>
            <span className="state">
              <Dot kind={s.state[0]} />
              {s.state[1]}
            </span>
          </div>
        ))}
      </section>
      <section className="stack gap-2">
        <h6 style={{ margin: 0 }}>Theme</h6>
        <div className="seg" style={{ justifySelf: 'start' }}>
          <label className="seg-opt">
            <input type="radio" name="theme" checked={theme === 'light'} onChange={() => setTheme('light')} />
            Light
          </label>
          <label className="seg-opt">
            <input type="radio" name="theme" checked={theme === 'dark'} onChange={() => setTheme('dark')} />
            Dark
          </label>
        </div>
      </section>
      <section className="stack gap-2" style={{ paddingTop: 'var(--space-4)', borderTop: '2px solid var(--color-divider)' }}>
        <h6 style={{ margin: 0 }}>Data on this device</h6>
        <p className="lede text-muted" style={{ maxWidth: '52ch' }}>
          Your activity history and the tokens you've added are stored in this browser. Clearing them doesn't touch your funds.
        </p>
        <button className="btn btn-secondary h44" style={{ justifySelf: 'start' }} onClick={() => setModal({ type: 'clear' })}>
          <Icon name="trash" size={14} /> Clear data stored on this device
        </button>
      </section>
      <button className="btn btn-ghost" style={{ justifySelf: 'start' }} onClick={() => go({ name: 'states' })}>
        Status &amp; message reference <Icon name="right" size={14} />
      </button>
    </>
  );
}

export function States() {
  const { go, feeToken } = useApp();
  const fee = useFeePhrase();
  return (
    <>
      <div className="head">
        <button className="btn btn-icon btn-secondary" onClick={() => go({ name: 'settings' })} aria-label="Back">
          <Icon name="left" />
        </button>
        <h2>Statuses &amp; messages</h2>
      </div>
      <section className="stack gap-3">
        <h6 className="rule-b" style={{ margin: 0, paddingBottom: 'var(--space-2)' }}>
          Status chips
        </h6>
        <div className="btn-row">
          {CHIP_KEYS.map((k) => (
            <Chip key={k} kind={k} />
          ))}
        </div>
      </section>
      <section className="stack gap-3">
        <h6 className="rule-b" style={{ margin: 0, paddingBottom: 'var(--space-2)' }}>
          Live status
        </h6>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
          {(Object.keys(LIVE_LABEL) as LiveKind[]).map((k) => (
            <span key={k} className="live" style={{ fontSize: 14 }}>
              <Dot kind={k} />
              {LIVE_LABEL[k]}
            </span>
          ))}
        </div>
      </section>
      <section className="stack gap-3">
        <h6 className="rule-b" style={{ margin: 0, paddingBottom: 'var(--space-2)' }}>
          Messages
        </h6>
        {ERR_KEYS.map((k) => (
          <Alert key={k} {...errorCopy(k, fee, feeToken.name)} />
        ))}
      </section>
    </>
  );
}
