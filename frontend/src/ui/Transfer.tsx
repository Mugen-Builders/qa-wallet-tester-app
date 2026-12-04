// Send (to another account in the app) and Withdraw (back to the user's own Ethereum address):
// the same form, review, wallet signature and result.
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import type { Address, Hex } from 'viem';
import { useApp, type NftRow, type TokenRow } from '../app/context';
import { OpError, type ErrKey, type OpPhase } from '../app/ops';
import { accountId, parseAccountId, type Move } from '../lib/codec';
import { formatAmount, inputAmount, isAddressText, parseAmount, parseWhole, shortAddress } from '../lib/format';
import { Alert, Chip, Dot, Icon, Msg, Tech } from './kit';
import { useFeePhrase } from './Home';
import { MAX_BATCH_ROWS, errorCopy } from './messages';

type Option =
  | { id: string; kind: 'token'; label: string; sub: string; token: TokenRow }
  | { id: string; kind: 'nft'; label: string; sub: string; nft: NftRow }
  | { id: string; kind: 'batch'; label: string; sub: string; address: Address; held: NftRow[] };

export function Transfer({ mode, preset }: { mode: 'send' | 'withdraw'; preset?: string }) {
  const { account, tokens, nfts, feeToken, fee, feeText, data, go, describe, submitOp } = useApp();
  const queryClient = useQueryClient();
  const feePhrase = useFeePhrase();
  const withdraw = mode === 'withdraw';
  const [step, setStep] = useState<'form' | 'review' | 'signing' | 'done'>('form');
  const [to, setTo] = useState('');
  const [adv, setAdv] = useState(false);
  const [pick, setPick] = useState<string | null>(preset ?? null);
  const [amount, setAmount] = useState('');
  const [rows, setRows] = useState([{ id: '', amt: '' }]);
  const [err, setErr] = useState<ErrKey | null>(null);
  const [phase, setPhase] = useState<OpPhase>('wallet');
  const [result, setResult] = useState<{ actId: string; tookMs: number; summary: string; toText: string } | null>(null);

  const options = useMemo<Option[]>(() => {
    const out: Option[] = [];
    for (const t of tokens) {
      if ((t.bal ?? 0n) > 0n && t.decimals !== null) out.push({ id: t.key, kind: 'token', label: t.name, sub: `${formatAmount(t.bal as bigint, t.decimals)} ${t.symbol}`, token: t });
    }
    const held = nfts.filter((n) => (n.qty ?? 0n) > 0n);
    for (const n of held) out.push({ id: n.key, kind: 'nft', label: `${n.coll} #${n.id}`, sub: n.kind === 'erc721' ? '1 of 1' : `×${n.qty}`, nft: n });
    const multi = new Map<string, NftRow[]>();
    for (const n of held) if (n.kind === 'erc1155') multi.set(n.address.toLowerCase(), [...(multi.get(n.address.toLowerCase()) ?? []), n]);
    for (const [address, list] of multi) {
      if (list.length > 1) out.push({ id: `batch:${address}`, kind: 'batch', label: `${list[0]?.coll} · batch`, sub: 'Several ids at once', address: list[0]?.address as Address, held: list });
    }
    return out;
  }, [tokens, nfts]);
  const opt = options.find((o) => o.id === pick) ?? options[0] ?? null;

  // ---- validation: builds the op, or says why not ----
  const recipientText = to.trim();
  let target: Hex | null = null;
  let toMsg = '';
  let self = false;
  if (!withdraw && recipientText) {
    if (adv) {
      target = parseAccountId(recipientText);
      if (!target) toMsg = 'An account id is 0x followed by 64 characters.';
    } else if (isAddressText(recipientText)) {
      target = accountId(recipientText);
    } else {
      toMsg = "That doesn't look like an address. It starts with 0x and is 42 characters long.";
    }
    if (target && target === accountId(account)) self = true;
  }
  let move: Move | null = null;
  let amtMsg = '';
  const rowMsgs: string[] = [];
  let tooManyRows = false;
  let spendsFeeToken = 0n;
  if (opt?.kind === 'token') {
    const t = opt.token;
    const decimals = t.decimals as number;
    const a = parseAmount(amount, decimals);
    if (amount.trim() && a === null) amtMsg = `Enter an amount with at most ${decimals} decimals.`;
    else if (a !== null && a > 0n) {
      if (a > (t.bal as bigint)) amtMsg = `Not enough balance — you have ${formatAmount(t.bal as bigint, decimals)} ${t.symbol} in the app.`;
      else {
        move = t.kind === 'ether' ? { kind: 'ether', amount: a } : { kind: 'erc20', token: t.address as Address, amount: a };
        if (t.fee) spendsFeeToken = a;
      }
    }
  } else if (opt?.kind === 'nft') {
    const n = opt.nft;
    if (n.kind === 'erc721') move = { kind: 'erc721', token: n.address, id: n.id };
    else {
      const a = parseWhole(amount);
      if (amount.trim() && a === null) amtMsg = 'Enter a whole number.';
      else if (a !== null && a > 0n) {
        if (a > (n.qty as bigint)) amtMsg = `Not enough balance — you have ${n.qty} in the app.`;
        else move = { kind: 'erc1155', token: n.address, id: n.id, amount: a };
      }
    }
  } else if (opt?.kind === 'batch') {
    let ok = rows.length > 0;
    const seen = new Set<string>();
    const ids: bigint[] = [];
    const amounts: bigint[] = [];
    rows.forEach((row, k) => {
      const id = parseWhole(row.id);
      const a = parseWhole(row.amt);
      const have = id === null ? undefined : opt.held.find((n) => n.id === id);
      let m = '';
      if (!row.id.trim()) m = 'Enter a token id.';
      else if (id === null) m = 'A token id is a whole number.';
      else if (seen.has(id.toString())) m = `#${id} is listed twice — combine the rows.`;
      else if (!have) m = `You don't hold #${id} in the app.`;
      else if (row.amt.trim() && a === null) m = 'Enter a whole number.';
      else if (a !== null && a > (have.qty as bigint)) m = `Only ${have.qty} of #${id} available.`;
      if (id !== null) seen.add(id.toString());
      if (m || id === null || a === null || a <= 0n) ok = false;
      else (ids.push(id), amounts.push(a));
      rowMsgs[k] = m;
    });
    if (rows.length > MAX_BATCH_ROWS) {
      tooManyRows = true;
      ok = false;
    }
    if (ok) move = { kind: 'erc1155Batch', token: opt.address, ids, amounts };
  }
  // the fee is taken first, from the fee token, whatever is being moved
  const feeBal = feeToken.bal;
  const noFee = fee !== null && feeBal !== null && feeBal < fee.amount;
  if (move && spendsFeeToken > 0n && fee !== null && feeBal !== null && spendsFeeToken + fee.max > feeBal && !noFee) {
    const most = feeBal > fee.max ? feeBal - fee.max : 0n;
    amtMsg = `Leave ${feeText(fee.max)} for the fee — at most ${feeText(most)}.`;
    move = null;
  }
  const ready = !!move && !noFee && (withdraw || !!target);

  const max = () => {
    if (opt?.kind === 'token') {
      const t = opt.token;
      const bal = t.bal as bigint;
      const value = t.fee && fee ? (bal > fee.max ? bal - fee.max : 0n) : bal;
      setAmount(inputAmount(value, t.decimals as number));
    } else if (opt?.kind === 'nft') setAmount((opt.nft.qty as bigint).toString());
  };
  const setRow = (k: number, patch: Partial<{ id: string; amt: string }>) => setRows((rs) => rs.map((r, j) => (j === k ? { ...r, ...patch } : r)));
  const paste = () => navigator.clipboard?.readText().then((text) => setTo(text.trim()), () => {});
  const summary = move ? describe(move).summary : '';
  const toText = withdraw ? account : adv ? recipientText.toLowerCase() : recipientText;

  const sign = async () => {
    if (!move || (!withdraw && !target)) return;
    setErr(null);
    setPhase('wallet');
    setStep('signing');
    try {
      const r = await submitOp({ mode, move, to: withdraw ? null : target }, setPhase);
      setResult({ ...r, summary, toText });
      setStep('done');
    } catch (e) {
      const key = e instanceof OpError ? e.key : 'unavailable';
      if (key === 'feeRose' || key === 'noFee') void queryClient.invalidateQueries({ queryKey: ['fee'] });
      setErr(key);
      setStep('review');
    }
  };

  const title = withdraw ? 'Withdraw' : 'Send';
  const act = result ? data.acts.find((a) => a.id === result.actId) : undefined;
  const noEffect = act?.status === 'noeffect';
  const reflected = !!act?.reflected;

  return (
    <>
      <div className="head">
        <button className="btn btn-icon btn-secondary" onClick={() => (step === 'review' ? (setStep('form'), setErr(null)) : go({ name: 'home' }))} aria-label="Back">
          <Icon name="left" />
        </button>
        <h2>{title}</h2>
      </div>
      <p className="lede text-muted" style={{ marginTop: 'calc(var(--space-2) * -1)' }}>
        {withdraw
          ? `Moves assets from the app back to your own Ethereum address. The request is confirmed in the app right away; the assets become claimable on Ethereum later. Fee: ${feePhrase}.`
          : `Transfers assets to another account inside the app. The sequencer confirms it in under a second and both balances update straight away. Fee: ${feePhrase}.`}
      </p>

      {step === 'form' && (
        <section className="stack gap-4">
          {!withdraw && (
            <div className="field">
              <label htmlFor="fm-to">{adv ? 'Recipient account id (32 bytes)' : 'Recipient address'}</label>
              <div className="field-row">
                <input id="fm-to" className="input h44 mono" placeholder="0x…" spellCheck={false} autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} />
                <button className="btn btn-secondary h44" onClick={paste}>
                  <Icon name="paste" size={14} /> Paste
                </button>
              </div>
              {toMsg && <Msg>{toMsg}</Msg>}
              {self && <Msg>This is your own {adv ? 'account' : 'address'} — you'd be sending to yourself.</Msg>}
              {target && !self && <Msg warn={false}>Valid {adv ? 'account id' : 'address'}</Msg>}
              <label className="check-line">
                <input type="checkbox" checked={adv} onChange={(e) => setAdv(e.target.checked)} />
                Advanced: send to a 32-byte account id
              </label>
            </div>
          )}
          {withdraw && (
            <div className="field">
              <label>To</label>
              <div className="dest">
                <Icon name="wallet" />
                <span style={{ flex: 1 }}>
                  <span className="row-title">Your Ethereum address</span>
                  <span className="row-sub text-muted num">{shortAddress(account)}</span>
                </span>
              </div>
              <div className="hint text-muted">Withdrawals always go back to the wallet you're connected with.</div>
            </div>
          )}
          <div className="field">
            <label>Asset</label>
            <div className="pick-list">
              {options.map((o) => (
                <label key={o.id} className="radio pick asset">
                  <input type="radio" name="fmpick" checked={opt?.id === o.id} onChange={() => (setPick(o.id), setAmount(''))} />
                  <span className="dot" />
                  <span className="strong">{o.label}</span>
                  <span className="text-muted small num" style={{ textAlign: 'right' }}>
                    {o.sub}
                  </span>
                </label>
              ))}
              {options.length === 0 && (
                <p className="text-muted lede" style={{ padding: 'var(--space-3) 0' }}>
                  Nothing in the app to {withdraw ? 'withdraw' : 'send'} yet. Deposit something first.
                </p>
              )}
            </div>
          </div>
          {opt && (opt.kind === 'token' || (opt.kind === 'nft' && opt.nft.kind === 'erc1155')) && (
            <div className="field">
              <label htmlFor="fm-amount">{opt.kind === 'token' ? `Amount (${opt.token.symbol})` : `Amount of ${opt.label}`}</label>
              <div className="field-row">
                <input id="fm-amount" className="input amount" inputMode="decimal" placeholder="0" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,]/g, ''))} />
                <button className="btn btn-secondary h56" onClick={max}>
                  Max
                </button>
              </div>
              <div className="hint text-muted">Available in the app: {opt.sub}</div>
              {amtMsg && <Msg>{amtMsg}</Msg>}
            </div>
          )}
          {opt?.kind === 'nft' && opt.nft.kind === 'erc721' && (
            <div className="nft-one">
              <span className="id">#{opt.nft.id.toString()}</span>
              <span className="text-muted" style={{ fontSize: 14 }}>
                One of a kind — the whole token is {withdraw ? 'withdrawn' : 'sent'}.
              </span>
            </div>
          )}
          {opt?.kind === 'batch' && (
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
                  {rows.length} of {MAX_BATCH_ROWS} rows · held {opt.held.map((n) => `#${n.id} ×${n.qty}`).join(', ')}
                </span>
              </div>
            </div>
          )}
          <div className="fee-line">
            <span>
              <span className="row-title">Fee</span>
              <span className="row-sub text-muted">
                Paid in {feeToken.name} · you have {feeBal === null ? '…' : feeText(feeBal)}
              </span>
            </span>
            <span className="strong num" data-testid="fee">
              {fee ? `About ${feeText(fee.amount)}` : '…'}
            </span>
          </div>
          {tooManyRows && <Alert {...errorCopy('batchLarge', feePhrase, feeToken.name)} />}
          {noFee && (
            <Alert
              {...errorCopy('noFee', feePhrase, feeToken.name)}
              action={{ label: `Deposit ${feeToken.name}`, run: () => go({ name: 'deposit', kind: 'erc20', token: feeToken.address ?? undefined }) }}
            />
          )}
          {self && <Alert info title="Sending to yourself" body="This moves nothing anywhere useful and still costs the fee. Double-check the address." />}
          <button className="btn btn-primary taller between" onClick={() => (setErr(null), setStep('review'))} disabled={!ready}>
            Review <Icon name="right" />
          </button>
        </section>
      )}

      {step === 'review' && (
        <section className="stack gap-4">
          <div className="card review">
            <div className="review-top">
              <div className="text-muted small">{withdraw ? 'You withdraw' : 'You send'}</div>
              <div className="figure" data-testid="op-summary">
                {summary}
              </div>
            </div>
            {[
              ...(withdraw
                ? [
                    ['To', `Your Ethereum address · ${shortAddress(account)}`],
                    ['Arrives', 'Claimable on Ethereum later'],
                  ]
                : [
                    ['To', toText],
                    ['Arrives', 'Instantly'],
                  ]),
              ['Fee', fee ? `About ${feeText(fee.amount)} (at most ${feeText(fee.max)})` : 'Shown by your wallet'],
              ...(spendsFeeToken > 0n && fee ? [[`Total from your ${feeToken.symbol}`, `About ${feeText(spendsFeeToken + fee.amount)}`]] : []),
            ].map(([k, v]) => (
              <div key={k} className="kv">
                <span className="text-muted">{k}</span>
                <span style={{ wordBreak: 'break-all' }}>{v}</span>
              </div>
            ))}
          </div>
          {err && <Alert {...errorCopy(err, feePhrase, feeToken.name)} />}
          <div className="two">
            <button className="btn btn-secondary taller" onClick={() => (setStep('form'), setErr(null))}>
              Edit
            </button>
            <button className="btn btn-primary taller between" onClick={sign} disabled={!ready}>
              {withdraw ? 'Sign and withdraw' : 'Sign and send'} <Icon name="right" />
            </button>
          </div>
        </section>
      )}

      {step === 'signing' && (
        <section className="signing" data-phase={phase}>
          <div className="icon-box lg">
            <Icon name="wallet" />
          </div>
          <h3>{phase === 'wallet' ? 'Confirm in your wallet' : 'Sending…'}</h3>
          <Chip kind={phase === 'wallet' ? 'wallet' : 'pending'} />
          <p className="text-muted">
            {phase === 'wallet'
              ? 'Your wallet shows a signature request. Nothing moves until you approve it.'
              : phase === 'busy'
                ? errorCopy('busy', feePhrase, feeToken.name).body
                : 'Signed. Handing it to the sequencer.'}
          </p>
        </section>
      )}

      {step === 'done' && result && (
        <section className="stack gap-4" style={{ paddingTop: 'var(--space-4)' }} data-testid="op-done" data-outcome={noEffect ? 'noeffect' : reflected ? 'reflected' : 'sent'}>
          <div className={`icon-box lg solid${noEffect ? ' warn' : ''}`}>
            <Icon name={noEffect ? 'alert' : 'check'} size={26} />
          </div>
          <div>
            <h3 style={{ margin: '0 0 var(--space-1)' }}>{noEffect ? 'No effect' : withdraw ? 'Withdrawal requested' : 'Sent'}</h3>
            <p style={{ margin: 0, fontSize: 15, overflowWrap: 'anywhere' }}>
              {noEffect ? `${result.summary} did not move` : withdraw ? `${result.summary} on its way back to Ethereum` : `${result.summary} to ${shortAddress(result.toText)}`}
            </p>
          </div>
          <ol className="stages ruled">
            <DoneStep done label={noEffect ? 'Accepted by the app' : withdraw ? 'Withdrawal requested' : 'Sent · confirmed instantly'} time={`${(result.tookMs / 1000).toFixed(1)} s`} />
            {noEffect ? (
              <DoneStep done label={`Fee charged${act?.fee ? ` · ${act.fee.toLowerCase()}` : ''}`} />
            ) : (
              <DoneStep done={reflected} label={reflected ? 'Reflected in balance' : 'Updating balance…'} />
            )}
            {withdraw && !noEffect && <DoneStep label="Processing on Ethereum" time="Next" />}
          </ol>
          {noEffect && <Alert {...errorCopy('noEffect', feePhrase, feeToken.name)} />}
          {act?.unverified && !noEffect && (
            <Alert info title="We couldn't confirm the effect from your balances" body="The app accepted the action, but something else moved the same balance at the same moment, or the balance service was slow. Check your balances and Activity." />
          )}
          {withdraw && !noEffect && (
            <p className="lede" style={{ maxWidth: '56ch' }}>
              Your withdrawal is queued. Once it's processed on Ethereum it becomes claimable there. Claiming is one more transaction in your wallet, with a small
              Ethereum network fee.
            </p>
          )}
          <Tech rows={act?.tech ?? []} />
          <div className="half">
            {withdraw ? (
              <button className="btn btn-primary taller between" onClick={() => go({ name: 'withdrawals' })}>
                View withdrawals <Icon name="right" />
              </button>
            ) : (
              <button
                className="btn btn-primary taller between"
                onClick={() => {
                  setStep('form');
                  setAmount('');
                  setTo('');
                  setResult(null);
                }}
              >
                Send another <Icon name="right" />
              </button>
            )}
            <button className="btn btn-secondary taller" onClick={() => go({ name: 'home' })}>
              Done
            </button>
          </div>
        </section>
      )}
    </>
  );
}

function DoneStep({ done, label, time }: { done?: boolean; label: string; time?: string }) {
  const pending = done === false;
  return (
    <li className="stage center">
      <span className={`mark${done ? ' done' : pending ? ' cur' : ''}`}>{done ? <Icon name="check" size={14} /> : pending ? <Dot kind="updating" /> : null}</span>
      <span className="strong">{label}</span>
      <span className="text-muted small num">{time}</span>
    </li>
  );
}
