// Dialogs (bottom sheets on a phone): add a token or collectible, manage the list, one activity
// entry, and the confirmation before clearing this browser's data.
import { useEffect, useState, type ReactNode } from 'react';
import type { Address } from 'viem';
import { useApp } from '../app/context';
import { dayLabel, formatAmount, isAddressText, parseWhole, shortAddress, timeLabel } from '../lib/format';
import { Alert, Chip, Icon, Tech } from './kit';
import { useFeePhrase } from './Home';
import { errorCopy } from './messages';

function Dialog({ title, children }: { title: string; children: ReactNode }) {
  const { setModal } = useApp();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setModal(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setModal]);
  return (
    <div className="dialog-backdrop" onClick={() => setModal(null)}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div className="dialog-title">{title}</div>
          <button className="btn btn-icon" onClick={() => setModal(null)} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

interface Preview {
  mono: string;
  name: string;
  detail: string;
  save: () => void;
}

function AddDialog({ collectible }: { collectible: boolean }) {
  const { env, account, lookupToken, lookupCollection, addToken, addCollectible, setModal, toast, feeToken } = useApp();
  const fee = useFeePhrase();
  const [address, setAddress] = useState('');
  const [tid, setTid] = useState('');
  const [phase, setPhase] = useState<'input' | 'looking' | 'found' | 'unknown'>('input');
  const [preview, setPreview] = useState<Preview | null>(null);
  const text = address.trim();
  const valid = isAddressText(text);
  const id = parseWhole(tid);
  const canLook = valid && (!collectible || id !== null);

  const lookup = async () => {
    if (!valid) return;
    setPhase('looking');
    try {
      if (collectible) {
        const meta = await lookupCollection(text);
        if (!meta || id === null) return setPhase('unknown');
        const asset = { kind: meta.kind, token: text as Address, id };
        const [inApp, inWallet] = await Promise.all([env.inspect.balance(account, asset).catch(() => null), env.l1.walletBalance(account, asset).catch(() => null)]);
        const name = meta.name || `Collection ${shortAddress(text)}`;
        setPreview({
          mono: `#${id}`.slice(0, 5),
          name: `${name} #${id}`,
          detail: `${meta.kind === 'erc721' ? 'ERC-721' : 'ERC-1155'} · ${inApp ?? '…'} in the app · ${inWallet ?? '…'} in your wallet`,
          save: () => {
            addCollectible({ kind: meta.kind, address: text as Address, id: id.toString(), name });
            toast('Collectible added');
          },
        });
      } else {
        const meta = await lookupToken(text);
        const asset = { kind: 'erc20' as const, token: text as Address };
        const [inApp, inWallet] = await Promise.all([env.inspect.balance(account, asset).catch(() => null), env.l1.walletBalance(account, asset).catch(() => null)]);
        const show = (v: bigint | null) => (v === null ? '…' : formatAmount(v, meta.decimals));
        setPreview({
          mono: meta.symbol.slice(0, 4),
          name: `${meta.name} (${meta.symbol})`,
          detail: `${show(inApp)} in the app · ${show(inWallet)} in your wallet`,
          save: () => {
            addToken(text as Address);
            toast(`${meta.name} added`);
          },
        });
      }
      setPhase('found');
    } catch {
      setPhase('unknown');
    }
  };

  return (
    <Dialog title={collectible ? 'Add collectible' : 'Add token'}>
      <div className="stack gap-3">
        <div className="field">
          <label htmlFor="add-address">Contract address</label>
          <input id="add-address" className="input h44 mono" placeholder="0x…" spellCheck={false} autoComplete="off" value={address} onChange={(e) => (setAddress(e.target.value), setPhase('input'))} />
        </div>
        {collectible && (
          <div className="field">
            <label htmlFor="add-id">Token id</label>
            <input id="add-id" className="input h44" inputMode="numeric" placeholder="e.g. 12" value={tid} onChange={(e) => (setTid(e.target.value.replace(/\D/g, '')), setPhase('input'))} />
          </div>
        )}
        {phase === 'looking' && (
          <div aria-busy="true" className="preview" style={{ borderColor: 'var(--color-divider)' }}>
            <div className="skel" style={{ height: 40, background: 'var(--color-bg)' }} />
            <div className="stack" style={{ gap: 6 }}>
              <div className="skel" style={{ height: 12, width: '60%', background: 'var(--color-bg)' }} />
              <div className="skel" style={{ height: 10, width: '40%', background: 'var(--color-bg)' }} />
            </div>
          </div>
        )}
        {phase === 'found' && preview && (
          <div className="preview" data-testid="add-preview">
            <span className="mono-box" style={{ background: 'var(--color-bg)' }}>
              {preview.mono}
            </span>
            <span>
              <span className="row-title">{preview.name}</span>
              <span className="row-sub text-muted">{preview.detail}</span>
            </span>
          </div>
        )}
        {phase === 'unknown' && <Alert {...errorCopy('unknownToken', fee, feeToken.name)} />}
        {text.length >= 4 && !valid && <Alert title="Check the address" body="A contract address starts with 0x and is 42 characters long." />}
        <div className="dialog-actions">
          <button className="btn btn-secondary" onClick={() => setModal(null)}>
            Cancel
          </button>
          {phase === 'found' && preview ? (
            <button className="btn btn-primary" onClick={() => (preview.save(), setModal(null))}>
              Save
            </button>
          ) : (
            <button className="btn btn-primary" onClick={lookup} disabled={!canLook || phase === 'looking'}>
              {phase === 'looking' ? 'Looking…' : 'Look up'}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function ManageDialog() {
  const { tokens, nfts, removeEntry } = useApp();
  return (
    <Dialog title="Manage list">
      <div className="stack">
        {tokens.map((t) => (
          <div key={t.key} className="entry">
            <span style={{ flex: 1, minWidth: 0 }}>
              <span className="row-title">{t.name}</span>
              <span className="row-sub text-muted">{t.symbol}</span>
            </span>
            {t.removable ? (
              <button className="btn btn-secondary" onClick={() => removeEntry(t.key)}>
                <Icon name="trash" size={14} /> Remove
              </button>
            ) : (
              <span className="text-muted small">{t.fee ? 'Needed for fees' : 'Always shown'}</span>
            )}
          </div>
        ))}
        {nfts.map((n) => (
          <div key={n.key} className="entry">
            <span style={{ flex: 1, minWidth: 0 }}>
              <span className="row-title">
                {n.coll} #{n.id.toString()}
              </span>
              <span className="row-sub text-muted">{n.kind === 'erc721' ? 'ERC-721' : 'ERC-1155'}</span>
            </span>
            <button className="btn btn-secondary" onClick={() => removeEntry(n.key)}>
              <Icon name="trash" size={14} /> Remove
            </button>
          </div>
        ))}
      </div>
      <p className="text-muted small" style={{ margin: 0 }}>
        Removing an entry only hides it here. Balances are not affected.
      </p>
    </Dialog>
  );
}

function ActDialog({ id }: { id: string }) {
  const { data, feeToken } = useApp();
  const fee = useFeePhrase();
  const a = data.acts.find((x) => x.id === id);
  if (!a) return null;
  return (
    <Dialog title={a.title}>
      <div className="stack gap-3">
        <div className="stack gap-2">
          <span className="figure">{a.amt}</span>
          <span style={{ justifySelf: 'start' }}>
            <Chip kind={a.status} />
          </span>
        </div>
        <div className="stack" style={{ borderTop: '2px solid var(--color-divider)' }}>
          {[
            ['Asset', a.asset],
            ['From', a.from || '—'],
            ['To', a.to || '—'],
            ['Fee paid', a.fee ?? 'None'],
            ['When', `${dayLabel(a.ts)}, ${timeLabel(a.ts)}`],
          ].map(([k, v]) => (
            <div key={k} className="kv2">
              <span className="text-muted">{k}</span>
              <span>{v}</span>
            </div>
          ))}
        </div>
        {a.status === 'noeffect' && <Alert {...errorCopy('noEffect', fee, feeToken.name)} />}
        {a.unverified && a.status !== 'noeffect' && (
          <Alert info title="Effect not confirmed" body="The app accepted this action, but its effect couldn't be told from your balances at the time." />
        )}
        <Tech rows={a.tech ?? []} />
      </div>
    </Dialog>
  );
}

function ClearDialog() {
  const { clearData, setModal, toast } = useApp();
  return (
    <Dialog title="Clear data on this device?">
      <div className="dialog-body">
        This removes your activity history and the tokens and collectibles you added from this browser. Your balances and withdrawals stay safe.
      </div>
      <div className="dialog-actions">
        <button className="btn btn-secondary" onClick={() => setModal(null)}>
          Cancel
        </button>
        <button
          className="btn btn-primary"
          onClick={() => {
            clearData();
            setModal(null);
            toast('Data on this device cleared');
          }}
        >
          Clear data
        </button>
      </div>
    </Dialog>
  );
}

export function Modals() {
  const { modal } = useApp();
  if (!modal) return null;
  switch (modal.type) {
    case 'token':
      return <AddDialog collectible={false} />;
    case 'coll':
      return <AddDialog collectible />;
    case 'manage':
      return <ManageDialog />;
    case 'act':
      return <ActDialog id={modal.id} />;
    case 'clear':
      return <ClearDialog />;
  }
}
