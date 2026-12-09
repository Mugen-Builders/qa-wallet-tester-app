// Deposit: choose the asset, enter what to move, review, then hand over to the tracker.
import { useQueries } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { parseEther, type Address } from 'viem';
import { useApp, useNow, type DepKind } from '../app/context';
import { trackActive } from '../app/deposit';
import { OpError, type ErrKey } from '../app/ops';
import { UINT96_MAX, type Asset, type Move } from '../lib/codec';
import { duration, formatAmount, inputAmount, isAddressText, parseAmount, parseWhole, shortAddress } from '../lib/format';
import type { StoredTrack } from '../lib/store';
import { Alert, Bars, Chip, Dot, Icon, Msg, Tech } from './kit';
import { useFeePhrase } from './Home';
import { MAX_BATCH_ROWS, errorCopy } from './messages';
import { STAGES, stageStates } from './rows';

const KINDS: [DepKind, string][] = [
  ['ether', 'Ether'],
  ['erc20', 'Tokens'],
  ['erc721', 'NFTs'],
  ['erc1155', 'Multi-tokens'],
  ['batch', 'Batch'],
];
const KIND_LABEL: Record<DepKind, string> = { ether: 'Ether', erc20: 'ERC-20 token', erc721: 'ERC-721 NFT', erc1155: 'ERC-1155 token', batch: 'ERC-1155 batch' };
/** Left in the wallet by "Max" so the deposit's own gas can be paid. */
const ETHER_RESERVE = parseEther('0.01');

interface Custom {
  kind: 'erc20' | 'erc721' | 'erc1155';
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
}

interface Option {
  id: string;
  address: Address | null;
  name: string;
  mono: string;
  sub: string;
  walletText: string;
  symbol: string;
  decimals: number | null;
  wallet: bigint | null;
  fee: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const collectionKind = (kind: DepKind) => (kind === 'erc721' ? 'erc721' : 'erc1155');

/** What the wallet holds of `ids` in one collection; undefined while a read is pending. */
function useWalletQty(kind: 'erc721' | 'erc1155', token: Address | null, ids: (bigint | null)[]): (bigint | undefined)[] {
  const { env, account } = useApp();
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['walletQty', env.cfg.chainId, account, kind, token?.toLowerCase(), id?.toString()],
      queryFn: () => env.l1.walletBalance(account, { kind, token: token as Address, id: id as bigint } as Asset),
      enabled: token !== null && id !== null,
      staleTime: 5000,
    })),
  });
  return results.map((r) => r.data);
}

export function Deposit({ preset }: { preset: { kind?: DepKind; token?: Address; id?: bigint } }) {
  const app = useApp();
  const { tokens, nfts, collections, feeToken, data, go, lookupToken, lookupCollection, startDeposit } = app;
  const feePhrase = useFeePhrase();
  const [step, setStep] = useState<1 | 2 | 3>(preset.token || preset.kind === 'ether' ? 2 : 1);
  const [kind, setKind] = useState<DepKind>(preset.kind ?? 'ether');
  const [pick, setPick] = useState<string | null>(preset.token?.toLowerCase() ?? null);
  const [amount, setAmount] = useState('');
  const [idText, setIdText] = useState(preset.id?.toString() ?? '');
  const [rows, setRows] = useState([{ id: '', amt: '' }]);
  const [paste, setPaste] = useState('');
  const [look, setLook] = useState<null | 'looking' | 'unknown' | 'found' | 'wrongKind'>(null);
  const [custom, setCustom] = useState<Custom | null>(null);
  const [err, setErr] = useState<ErrKey | null>(null);
  const [starting, setStarting] = useState(false);

  const options = useMemo<Option[]>(() => {
    if (kind === 'ether') {
      const eth = tokens.find((t) => t.kind === 'ether');
      return eth
        ? [{ id: 'ether', address: null, name: eth.name, mono: 'ETH', sub: 'ETH', walletText: eth.wallet === null ? '…' : `${formatAmount(eth.wallet, 18)} ETH`, symbol: 'ETH', decimals: 18, wallet: eth.wallet, fee: false }]
        : [];
    }
    if (kind === 'erc20') {
      const list: Option[] = tokens
        .filter((t) => t.kind === 'erc20' && t.address)
        .map((t) => ({
          id: (t.address as Address).toLowerCase(),
          address: t.address,
          name: t.name,
          mono: (t.symbol || '?').slice(0, 4),
          sub: t.fee ? `${t.symbol} · fee token` : t.symbol,
          walletText: t.wallet === null || t.decimals === null ? '…' : `${formatAmount(t.wallet, t.decimals)} ${t.symbol}`,
          symbol: t.symbol,
          decimals: t.decimals,
          wallet: t.wallet,
          fee: t.fee,
        }));
      if (custom?.kind === 'erc20' && !list.some((o) => o.id === custom.address.toLowerCase())) {
        list.push({ id: custom.address.toLowerCase(), address: custom.address, name: custom.name, mono: custom.symbol.slice(0, 4), sub: custom.symbol, walletText: '', symbol: custom.symbol, decimals: custom.decimals, wallet: null, fee: false });
      }
      return list;
    }
    const want = collectionKind(kind);
    const list = collections.filter((c) => c.kind === want).map((c) => ({ address: c.address, name: c.name }));
    if (custom?.kind === want && !list.some((c) => same(c.address, custom.address))) list.push({ address: custom.address, name: custom.name });
    return list.map((c) => {
      const held = nfts.filter((n) => same(n.address, c.address) && (n.walletQty ?? 0n) > 0n);
      return {
        id: c.address.toLowerCase(),
        address: c.address,
        name: c.name,
        mono: want === 'erc721' ? 'NFT' : 'MULT',
        sub: held.length ? `${held.length} known ${held.length === 1 ? 'id' : 'ids'} in wallet` : shortAddress(c.address),
        walletText: held.map((n) => `#${n.id}`).join(' '),
        symbol: '',
        decimals: null,
        wallet: null,
        fee: false,
      };
    });
  }, [kind, tokens, nfts, collections, custom]);
  const opt = options.find((o) => o.id === pick) ?? options[0] ?? null;

  // what the wallet holds of the ids being entered
  const single = kind === 'erc721' || kind === 'erc1155';
  const wantedIds = kind === 'batch' ? rows.map((r) => parseWhole(r.id)) : single ? [parseWhole(idText)] : [];
  const walletQty = useWalletQty(collectionKind(kind), opt?.address ?? null, wantedIds);
  const knownIds = opt?.address ? nfts.filter((n) => same(n.address, opt.address as Address) && (n.walletQty ?? 0n) > 0n) : [];
  // an ERC-20 pasted here is not on the lists yet: read its wallet balance too
  const customWallet = useQueries({
    queries: [
      {
        queryKey: ['customWallet', custom?.address, kind],
        queryFn: () => app.env.l1.walletBalance(app.account, { kind: 'erc20', token: (custom as Custom).address }),
        enabled: custom?.kind === 'erc20' && kind === 'erc20',
        staleTime: 5000,
      },
    ],
  })[0]?.data;
  const walletBal = opt?.wallet ?? (custom && opt?.id === custom.address.toLowerCase() ? (customWallet ?? null) : null);

  // ---- validation: builds the move, or says why not ----
  let move: Move | null = null;
  let amtMsg = '';
  let idMsg = '';
  const rowMsgs: string[] = [];
  let tooManyRows = false;
  if (opt) {
    if (kind === 'ether' || kind === 'erc20') {
      const a = opt.decimals === null ? null : parseAmount(amount, opt.decimals);
      if (amount.trim() && a === null) amtMsg = opt.decimals === null ? 'Still reading this token — try again in a moment.' : `Enter an amount with at most ${opt.decimals} decimals.`;
      else if (a !== null && a > 0n) {
        if (walletBal !== null && a > walletBal) amtMsg = `Not enough balance — your wallet has ${formatAmount(walletBal, opt.decimals ?? 0)} ${opt.symbol}.`;
        else if (opt.fee && (feeToken.bal ?? 0n) + a > UINT96_MAX) amtMsg = errorCopy('tooMuch', feePhrase, feeToken.name).body;
        else if (walletBal !== null) move = kind === 'ether' ? { kind: 'ether', amount: a } : { kind: 'erc20', token: opt.address as Address, amount: a };
      }
    } else if (single) {
      const id = wantedIds[0] ?? null;
      const have = walletQty[0];
      if (idText.trim() && id === null) idMsg = 'A token id is a whole number.';
      else if (id !== null && have === 0n) idMsg = `Your wallet doesn't hold #${id} of this collection.`;
      if (kind === 'erc721') {
        if (id !== null && have !== undefined && have > 0n) move = { kind: 'erc721', token: opt.address as Address, id };
      } else {
        const a = parseWhole(amount);
        if (amount.trim() && a === null) amtMsg = 'Enter a whole number.';
        else if (a !== null && a > 0n && id !== null && have !== undefined && have > 0n) {
          if (a > have) amtMsg = `Not enough balance — your wallet has ${have} of #${id}.`;
          else move = { kind: 'erc1155', token: opt.address as Address, id, amount: a };
        }
      }
    } else {
      let ok = rows.length > 0;
      const seen = new Set<string>();
      rows.forEach((row, k) => {
        const id = wantedIds[k] ?? null;
        const a = parseWhole(row.amt);
        const have = walletQty[k];
        let m = '';
        if (!row.id.trim()) m = 'Enter a token id.';
        else if (id === null) m = 'A token id is a whole number.';
        else if (seen.has(id.toString())) m = `#${id} is listed twice — combine the rows.`;
        else if (have === 0n) m = `Your wallet doesn't hold #${id}.`;
        else if (row.amt.trim() && a === null) m = 'Enter a whole number.';
        else if (a !== null && have !== undefined && a > have) m = `Only ${have} of #${id} in your wallet.`;
        if (id !== null) seen.add(id.toString());
        if (m || a === null || a <= 0n || have === undefined) ok = false;
        rowMsgs[k] = m;
      });
      if (rows.length > MAX_BATCH_ROWS) {
        tooManyRows = true;
        ok = false;
      }
      if (ok) move = { kind: 'erc1155Batch', token: opt.address as Address, ids: wantedIds as bigint[], amounts: rows.map((r) => parseWhole(r.amt) as bigint) };
    }
  }

  const changeKind = (k: DepKind) => {
    setKind(k);
    setPick(null);
    setAmount('');
    setIdText('');
    setLook(null);
    setErr(null);
  };
  const lookup = async () => {
    const address = paste.trim();
    if (!isAddressText(address)) return setLook('unknown');
    setLook('looking');
    try {
      if (kind === 'erc20') {
        const meta = await lookupToken(address);
        setCustom({ kind: 'erc20', address, ...meta });
      } else {
        const meta = await lookupCollection(address);
        if (!meta) return setLook('unknown');
        if (meta.kind !== collectionKind(kind)) return setLook('wrongKind');
        setCustom({ kind: meta.kind, address, name: meta.name || `Collection ${shortAddress(address)}`, symbol: '', decimals: 0 });
      }
      setPick(address.toLowerCase());
      setLook('found');
    } catch {
      setLook('unknown');
    }
  };
  const max = () => {
    if (!opt || walletBal === null) return;
    if (kind === 'erc1155') return setAmount((walletQty[0] ?? 0n).toString());
    const value = kind === 'ether' ? (walletBal > ETHER_RESERVE ? walletBal - ETHER_RESERVE : 0n) : walletBal;
    setAmount(inputAmount(value, opt.decimals ?? 0));
  };
  const setRow = (k: number, patch: Partial<{ id: string; amt: string }>) => setRows((rs) => rs.map((r, j) => (j === k ? { ...r, ...patch } : r)));
  const confirm = async () => {
    if (!move || starting) return;
    setStarting(true);
    setErr(null);
    try {
      await startDeposit(move);
      go({ name: 'tracker' });
    } catch (e) {
      setErr(e instanceof OpError ? e.key : 'unavailable');
      setStarting(false);
    }
  };
  const back = () => (step > 1 ? (setStep((step - 1) as 1 | 2), setErr(null)) : go({ name: 'home' }));
  const summary = move ? app.describe(move).summary : '';

  return (
    <>
      <div className="head">
        <button className="btn btn-icon btn-secondary" onClick={back} aria-label="Back">
          <Icon name="left" />
        </button>
        <h2>Deposit</h2>
        <span className="text-muted small">Step {step} of 3</span>
      </div>
      <div style={{ marginTop: 'calc(var(--space-4) * -1)' }}>
        <Bars states={[1, 2, 3].map((k) => (k <= step ? 'cur' : ''))} />
      </div>

      {step === 1 && (
        <section className="stack gap-4">
          <div className="stack gap-1">
            <h4 style={{ margin: 0 }}>What do you want to deposit?</h4>
            <p className="lede text-muted">
              Deposits go from your Ethereum wallet through the rollup portal contract. Tokens and collectibles need an approval transaction first; Ether
              doesn't. Once Ethereum confirms the deposit, the app credits it to your account.
            </p>
          </div>
          <div className="seg-scroll">
            <div className="seg" role="radiogroup" aria-label="Asset type">
              {KINDS.map(([k, label]) => (
                <label key={k} className="seg-opt">
                  <input type="radio" name="depkind" checked={kind === k} onChange={() => changeKind(k)} />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <div className="pick-list">
            {options.map((o) => (
              <label key={o.id} className="radio pick dep">
                <input type="radio" name="deppick" checked={opt?.id === o.id} onChange={() => (setPick(o.id), setAmount(''))} />
                <span className="dot" />
                <span className="mono-box">{o.mono}</span>
                <span style={{ minWidth: 0 }}>
                  <span className="row-title">{o.name}</span>
                  <span className="row-sub text-muted">{o.sub}</span>
                </span>
                <span className="end">
                  {o.walletText && <span className="cap text-muted">In wallet</span>}
                  {o.walletText}
                </span>
              </label>
            ))}
            {options.length === 0 && (
              <p className="text-muted lede" style={{ padding: 'var(--space-3) 0' }}>
                No {kind === 'erc721' ? 'NFT collections' : 'collections'} on your list yet. Paste a contract address below.
              </p>
            )}
          </div>
          {kind !== 'ether' && (
            <div className="field">
              <label htmlFor="dep-paste">Not listed? Paste a contract address</label>
              <div className="field-row">
                <input id="dep-paste" className="input h44 mono" placeholder="0x…" spellCheck={false} autoComplete="off" value={paste} onChange={(e) => (setPaste(e.target.value), setLook(null))} />
                <button className="btn btn-secondary h44" onClick={lookup} disabled={!paste.trim() || look === 'looking'}>
                  {look === 'looking' ? 'Looking…' : 'Look up'}
                </button>
              </div>
            </div>
          )}
          {look === 'unknown' && <Alert {...errorCopy('unknownToken', feePhrase, feeToken.name)} />}
          {look === 'wrongKind' && (
            <Alert title="That's a different kind of collection" body={`This contract isn't ${kind === 'erc721' ? 'an ERC-721 NFT collection' : 'an ERC-1155 collection'}. Pick the matching type above and look it up again.`} />
          )}
          {look === 'found' && custom && <Alert info title={kind === 'erc20' ? 'Token found' : 'Collection found'} body={`We found ${custom.name}${custom.symbol ? ` (${custom.symbol})` : ''} and selected it above.`} />}
          <button className="btn btn-primary taller between" onClick={() => setStep(2)} disabled={!opt}>
            Continue <Icon name="right" />
          </button>
        </section>
      )}

      {step === 2 && opt && (
        <section className="stack gap-4">
          <div className="head">
            <span className="mono-box">{opt.mono}</span>
            <div>
              <div className="strong">{opt.name}</div>
              <div className="text-muted small">{KIND_LABEL[kind]}</div>
            </div>
          </div>
          {single && (
            <div className="field">
              <label htmlFor="dep-id">Token id</label>
              <input id="dep-id" className="input h44" inputMode="numeric" placeholder="e.g. 12" value={idText} onChange={(e) => (setIdText(e.target.value.replace(/\D/g, '')), setAmount(''))} />
              {knownIds.length > 0 && (
                <div className="btn-row" style={{ marginTop: 'var(--space-2)' }}>
                  {knownIds.map((n) => (
                    <button key={n.key} className="id-chip" aria-pressed={idText === n.id.toString()} onClick={() => (setIdText(n.id.toString()), setAmount(''))}>
                      #{n.id.toString()}
                      {kind === 'erc1155' ? ` ×${n.walletQty}` : ''}
                    </button>
                  ))}
                </div>
              )}
              {idMsg && <Msg>{idMsg}</Msg>}
            </div>
          )}
          {kind !== 'erc721' && kind !== 'batch' && (
            <div className="field">
              <label htmlFor="dep-amount">{kind === 'erc1155' ? `Amount${idText ? ` of #${idText}` : ''}` : `Amount (${opt.symbol})`}</label>
              <div className="field-row">
                <input id="dep-amount" className="input amount" inputMode="decimal" placeholder="0" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,]/g, ''))} />
                <button className="btn btn-secondary h56" onClick={max}>
                  Max
                </button>
              </div>
              <div className="hint text-muted">
                {kind === 'erc1155'
                  ? `In your wallet: ${walletQty[0] ?? '…'}`
                  : `In your Ethereum wallet: ${walletBal === null || opt.decimals === null ? '…' : formatAmount(walletBal, opt.decimals)} ${opt.symbol}${kind === 'ether' ? ' · keep a little for network fees' : ''}`}
              </div>
              {amtMsg && <Msg>{amtMsg}</Msg>}
            </div>
          )}
          {kind === 'batch' && (
            <div className="stack gap-2">
              <div className="rows-head text-muted">
                <span>Token id</span>
                <span>Amount</span>
                <span />
              </div>
              {rows.map((r, k) => (
                <div key={k} className="stack" style={{ gap: 4 }}>
                  <div className="rows-line">
                    <input className="input h44" inputMode="numeric" placeholder="id" aria-label={`Token id, row ${k + 1}`} value={r.id} onChange={(e) => setRow(k, { id: e.target.value.replace(/\D/g, '') })} />
                    <input className="input h44" inputMode="numeric" placeholder="0" aria-label={`Amount, row ${k + 1}`} value={r.amt} onChange={(e) => setRow(k, { amt: e.target.value.replace(/\D/g, '') })} />
                    <button className="btn btn-icon btn-secondary" onClick={() => setRows((rs) => rs.filter((_, j) => j !== k))} aria-label="Remove row">
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                  {rowMsgs[k] && <Msg>{rowMsgs[k]}</Msg>}
                </div>
              ))}
              <div className="rows-foot">
                <button className="btn btn-secondary h44" onClick={() => setRows((rs) => [...rs, { id: '', amt: '' }])}>
                  <Icon name="plus" size={14} /> Add row
                </button>
                <span className="text-muted small">
                  {rows.length} of {MAX_BATCH_ROWS} rows{knownIds.length ? ` · in wallet ${knownIds.map((n) => `#${n.id} ×${n.walletQty}`).join(', ')}` : ''}
                </span>
              </div>
            </div>
          )}
          {tooManyRows && <Alert {...errorCopy('batchLarge', feePhrase, feeToken.name)} />}
          <button className="btn btn-primary taller between" onClick={() => setStep(3)} disabled={!move}>
            Review <Icon name="right" />
          </button>
        </section>
      )}

      {step === 3 && move && (
        <section className="stack gap-4">
          <h4 style={{ margin: 0 }}>Review your deposit</h4>
          <div className="card review">
            <div className="review-top">
              <div className="text-muted small">You deposit</div>
              <div className="figure" data-testid="deposit-summary">
                {summary}
              </div>
            </div>
            {[
              ['From', `Your Ethereum wallet · ${shortAddress(app.account)}`],
              ['To', 'Your app account'],
              ['Wallet steps', kind === 'ether' ? '1 — sign the deposit' : 'Up to 2 — approve if needed, then deposit'],
              ['App fee', 'None'],
              ['Ethereum network fee', 'Paid in ETH by your wallet'],
              ['Time', 'Usually a few minutes'],
            ].map(([k, v]) => (
              <div key={k} className="kv">
                <span className="text-muted">{k}</span>
                <span>{v}</span>
              </div>
            ))}
          </div>
          {err === 'inProgress' && trackActive(data.track) && (
            <Alert {...errorCopy('inProgress', feePhrase, feeToken.name)} action={{ label: 'See the deposit in progress', run: () => go({ name: 'tracker' }) }} />
          )}
          {err && !(err === 'inProgress' && trackActive(data.track)) && <Alert {...errorCopy(err, feePhrase, feeToken.name)} />}
          <div className="two">
            <button className="btn btn-secondary taller" onClick={back}>
              Edit
            </button>
            <button className="btn btn-primary taller between" onClick={confirm} disabled={starting}>
              {starting ? 'Starting…' : kind === 'ether' ? 'Deposit' : 'Approve and deposit'} <Icon name="right" />
            </button>
          </div>
        </section>
      )}
    </>
  );
}

const HINTS = ['Let the app move this asset from your wallet', 'Sign the deposit in your wallet', 'Waiting for Ethereum to include it', 'The app credits it once Ethereum has settled the block'];
const SLOW_MS = 10 * 60_000;

function trackError(t: StoredTrack): { title: string; body: string } {
  switch (t.error) {
    case 'rejected':
      return { title: 'Signature rejected', body: 'You declined the request in your wallet. Nothing left your wallet.' };
    case 'interrupted':
      return { title: 'The page was closed before your wallet answered', body: "We can't tell whether the transaction was sent. Check your wallet's activity before trying again, so you don't deposit twice." };
    case 'unavailable':
      return { title: 'Service unavailable', body: "We couldn't read your balance, so nothing was sent to your wallet. Try again in a moment." };
    default:
      return { title: "The transaction didn't go through", body: 'Ethereum rejected it or your wallet returned an error. Nothing was deposited.' };
  }
}

export function Tracker() {
  const { data, env, go, retryDeposit } = useApp();
  const now = useNow();
  const t = data.track;
  if (!t) {
    return (
      <section className="empty">
        <h3>No deposit in progress</h3>
        <button className="btn btn-secondary" onClick={() => go({ name: 'home' })}>
          Back to Home
        </button>
      </section>
    );
  }
  const states = stageStates(t);
  const done = t.stage === 4;
  const portal = { ether: env.cfg.portals.ether, erc20: env.cfg.portals.erc20, erc721: env.cfg.portals.erc721, erc1155: env.cfg.portals.erc1155Single, erc1155Batch: env.cfg.portals.erc1155Batch }[t.move.kind];
  return (
    <>
      <div className="crumb">
        <button className="btn btn-icon btn-secondary" onClick={() => go({ name: 'home' })} aria-label="Back">
          <Icon name="left" />
        </button>
        <span className="text-muted">Home</span>
      </div>
      <section className="stack gap-2" style={{ paddingBottom: 'var(--space-4)', borderBottom: '2px solid var(--color-divider)' }}>
        <span className="text-muted small">Deposit</span>
        <h2 style={{ margin: 0, overflowWrap: 'anywhere' }}>{t.title}</h2>
        <div className="btn-row" style={{ alignItems: 'center' }} data-testid="tracker-status">
          <Chip kind={t.error ? 'failed' : done ? 'credited' : t.stage <= 1 ? 'wallet' : 'pending'} />
          <span className="text-muted small num">{done ? `Finished in ${duration((t.doneAt ?? now) - t.startedAt)}` : t.error ? '' : `${duration(now - t.startedAt)} elapsed`}</span>
        </div>
      </section>
      <ol className="stages">
        {STAGES.map((label, k) => {
          const s = states[k];
          const cur = s === 'cur';
          return (
            <li key={label} className="stage" data-stage={s}>
              <span className={`mark ${s === 'done' ? 'done' : cur ? 'cur' : s === 'skip' ? 'skip' : ''}`}>
                {s === 'done' ? <Icon name="check" size={14} /> : cur ? t.error ? <Icon name="x" size={14} /> : <Dot kind="updating" /> : null}
              </span>
              <span>
                <span style={{ display: 'block', fontWeight: cur ? 600 : 400, opacity: s === 'skip' ? 0.5 : 1 }}>{label}</span>
                <span className="text-muted small" style={{ display: 'block' }}>
                  {s === 'skip' ? (t.skipApprove === 'ether' ? 'Not needed for Ether' : 'Already approved') : HINTS[k]}
                </span>
              </span>
              <span className="stage-end">
                {cur && <Chip kind={t.error ? 'failed' : k <= 1 ? 'wallet' : 'pending'} />}
                <span className="text-muted">
                  {s === 'skip' ? 'Skipped' : s === 'done' ? (t.times[k] != null ? `Took ${duration(t.times[k] as number)}` : 'Done') : cur && !t.error ? `Waiting ${duration(now - t.stageAt)}` : ''}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      {t.error && <Alert {...trackError(t)} action={{ label: 'Try again', run: retryDeposit }} />}
      {!t.error && t.stage === 3 && now - t.stageAt > SLOW_MS && (
        <Alert info title="This is taking longer than usual" body="Ethereum confirmed your deposit, so it is safe. The app credits it when the sequencer picks it up; if it stays like this, the app may be catching up." />
      )}
      <p className="lede text-muted" style={{ maxWidth: '52ch' }}>
        You can leave this screen. The deposit keeps going on Ethereum, and its progress stays on Home until it's credited.
      </p>
      <Tech rows={[{ k: 'Portal', v: portal }, ...(t.approveHash ? [{ k: 'Approval tx', v: t.approveHash }] : []), ...(t.txHash ? [{ k: 'Tx', v: t.txHash }] : [])]} />
      <button className="btn btn-secondary taller between" onClick={() => go({ name: 'home' })}>
        Back to Home <Icon name="right" />
      </button>
    </>
  );
}
