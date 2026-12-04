import { useApp, useNow } from '../app/context';
import { trackActive } from '../app/deposit';
import { Alert, Icon } from './kit';
import { errorCopy } from './messages';
import { ActRow, TrackCard, nftQty, tokenAmount } from './rows';

export function useFeePhrase(): string {
  const { fee, feeText } = useApp();
  return fee ? `about ${feeText(fee.amount)}` : 'a small fee';
}

export function Home() {
  const { ledger, tokens, nfts, feeToken, fee, data, claims, go, setModal } = useApp();
  const now = useNow(5000);
  const feePhrase = useFeePhrase();
  const isNew = ledger.loaded && !tokens.some((t) => (t.bal ?? 0n) > 0n) && nfts.length === 0;
  const noFee = ledger.loaded && fee !== null && feeToken.bal !== null && feeToken.bal < fee.amount;
  const track = data.track;
  const active: boolean = trackActive(track);
  const showTrack = !!track && (active || !!track.error || (track.doneAt !== null && now - track.doneAt < 20000));
  const ready = claims.readyCount;
  const depositFee = () => go({ name: 'deposit', kind: 'erc20', token: feeToken.address ?? undefined });

  return (
    <>
      {ledger.status === 'offline' && <Alert {...errorCopy('stale', feePhrase, feeToken.name)} />}
      {ledger.status === 'reconnecting' && (
        <Alert info title="Reconnecting…" body="We lost the live connection and are retrying. Balances update as soon as we're back." />
      )}
      {noFee && !isNew && <Alert {...errorCopy('noFee', feePhrase, feeToken.name)} action={{ label: `Deposit ${feeToken.name}`, run: depositFee }} />}

      {!ledger.loaded ? (
        <div aria-busy="true" className="stack gap-4" data-testid="home-loading">
          <div className="skel" style={{ height: 14, width: 120 }} />
          <div className="skel" style={{ height: 56, width: '60%' }} />
          <div className="actions3">
            <div className="skel" style={{ height: 52 }} />
            <div className="skel" style={{ height: 52 }} />
            <div className="skel" style={{ height: 52 }} />
          </div>
          <div style={{ height: 2, background: 'var(--color-divider)' }} />
          {[0, 1, 2].map((i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: '40px 1fr 80px', gap: 'var(--space-3)', alignItems: 'center' }}>
              <div className="skel" style={{ height: 40 }} />
              <div className="skel" style={{ height: 14 }} />
              <div className="skel" style={{ height: 14 }} />
            </div>
          ))}
        </div>
      ) : (
        <>
          {showTrack && track && <TrackCard track={track} />}

          <section className="fee-hero">
            <div className="line">
              <span className="tag tag-neutral">Fee token</span>
              <span className="text-muted small">{feeToken.name}</span>
            </div>
            <div className="amount">
              <span className="big" data-testid="fee-balance">
                {tokenAmount(feeToken, feeToken.bal)}
              </span>
              <span className="sym">{feeToken.symbol}</span>
            </div>
            <p className="lede text-muted">
              {feeToken.name} is the fee token. Every send and withdrawal costs {feePhrase} right now, charged even if the action has no effect. Deposits are free
              in the app; Ethereum gas is paid by your wallet.
            </p>
            <div className="actions3">
              <button className="btn btn-primary taller start" onClick={() => go({ name: 'deposit' })}>
                <Icon name="deposit" /> Deposit
              </button>
              <button className="btn btn-secondary taller start" onClick={() => go({ name: 'form', mode: 'send' })}>
                <Icon name="send" /> Send
              </button>
              <button className="btn btn-secondary taller start" onClick={() => go({ name: 'form', mode: 'withdraw' })}>
                <Icon name="withdraw" /> Withdraw
              </button>
            </div>
          </section>

          {isNew && (
            <section className="empty roomy">
              <div className="icon-box">
                <Icon name="deposit" />
              </div>
              <h3>Your account is empty</h3>
              <p className="text-muted">
                Move assets from your Ethereum wallet into the app. Start with some {feeToken.name} — you'll need it to pay fees.
              </p>
              <button className="btn btn-primary tall w220 between" onClick={depositFee}>
                Make your first deposit <Icon name="right" />
              </button>
            </section>
          )}

          {ready > 0 && (
            <button className="ready-card" onClick={() => go({ name: 'withdrawals' })}>
              <span style={{ color: 'var(--color-accent)' }}>
                <Icon name="inbox" />
              </span>
              <span className="strong" style={{ flex: 1 }}>
                {ready === 1 ? '1 withdrawal ready to claim' : `${ready} withdrawals ready to claim`}
              </span>
              <Icon name="right" size={14} />
            </button>
          )}

          <section className="stack" aria-label="Tokens">
            <div className="list-head">
              <h6>Tokens</h6>
              <button className="btn btn-ghost" onClick={() => setModal({ type: 'token' })}>
                <Icon name="plus" size={14} /> Add token
              </button>
            </div>
            {tokens.map((t) => (
              <button key={t.key} className="row-btn token" onClick={() => go({ name: 'asset', key: t.key })} data-asset={t.key}>
                <span className="mono-box">{(t.symbol || '?').slice(0, 4)}</span>
                <span style={{ minWidth: 0 }}>
                  <span className="row-title" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    {t.name}
                    {t.fee && (
                      <span className="tag tag-neutral" style={{ fontWeight: 400 }}>
                        Fees
                      </span>
                    )}
                  </span>
                  <span className="row-sub text-muted">{t.symbol}</span>
                </span>
                <span className="strong num" style={{ textAlign: 'right' }} data-balance>
                  {tokenAmount(t, t.bal)}
                </span>
                <span className="text-muted">
                  <Icon name="right" size={14} />
                </span>
              </button>
            ))}
          </section>

          <section className="stack gap-3" aria-label="Collectibles">
            <div className="list-head">
              <h6>Collectibles</h6>
              <button className="btn btn-ghost" onClick={() => setModal({ type: 'coll' })}>
                <Icon name="plus" size={14} /> Add collectible
              </button>
            </div>
            <div className="coll-grid">
              {nfts.map((n) => (
                <button key={n.key} className="card coll-card" onClick={() => go({ name: 'asset', key: n.key })} data-asset={n.key}>
                  <span className="coll-face">
                    <span className="coll-kind text-muted">{n.kind === 'erc721' ? 'ERC-721' : 'ERC-1155'}</span>
                    <span className="coll-id">#{n.id.toString()}</span>
                  </span>
                  <span className="coll-foot">
                    <span className="name">{n.coll}</span>
                    <span className="tag tag-neutral" data-balance>
                      {n.qty === 0n ? 'Not in app yet' : nftQty(n, n.qty)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
            {nfts.length === 0 && <p className="text-muted lede">No collectibles in the app yet. Deposit one, or add a collection to watch.</p>}
            <button className="btn btn-ghost" style={{ justifySelf: 'start' }} onClick={() => setModal({ type: 'manage' })}>
              Manage list
            </button>
          </section>
        </>
      )}
    </>
  );
}

export function AssetDetail({ assetKey }: { assetKey: string }) {
  const { tokens, nfts, data, go } = useApp();
  const token = tokens.find((t) => t.key === assetKey);
  const nft = nfts.find((n) => n.key === assetKey);
  const acts = data.acts.filter((a) => a.assetKeys?.includes(assetKey));
  if (!token && !nft) {
    return (
      <section className="empty">
        <h3>This asset is no longer on your list</h3>
        <button className="btn btn-secondary" onClick={() => go({ name: 'home' })}>
          Back to Home
        </button>
      </section>
    );
  }
  const title = token ? token.name : `${nft?.coll} #${nft?.id}`;
  const kindLabel = token ? (token.kind === 'ether' ? 'Ether' : `ERC-20 · ${token.symbol}`) : nft?.kind === 'erc721' ? 'ERC-721' : 'ERC-1155';
  const inApp = token ? `${tokenAmount(token, token.bal)} ${token.symbol}` : nft ? nftQty(nft, nft.qty) : '';
  const inWallet = token ? `${tokenAmount(token, token.wallet)} ${token.symbol}` : nft ? nftQty(nft, nft.walletQty) : '';
  const deposit = () =>
    token
      ? go({ name: 'deposit', kind: token.kind === 'ether' ? 'ether' : 'erc20', token: token.address ?? undefined })
      : nft && go({ name: 'deposit', kind: nft.kind, token: nft.address, id: nft.id });
  return (
    <>
      <div className="crumb">
        <button className="btn btn-icon btn-secondary" onClick={() => go({ name: 'home' })} aria-label="Back">
          <Icon name="left" />
        </button>
        <span className="text-muted">Home</span>
      </div>
      <section className="asset-top">
        <div className="asset-title">
          <span className="mono-box lg">{token ? (token.symbol || '?').slice(0, 4) : `#${nft?.id}`.slice(0, 5)}</span>
          <div>
            <h3>{title}</h3>
            <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
              <span className="tag tag-neutral">{kindLabel}</span>
              {token?.fee && <span className="text-muted small">Pays your fees</span>}
            </div>
          </div>
        </div>
        <div className="split">
          <div>
            <div className="text-muted small">In the app</div>
            <div className="figure" data-testid="asset-in-app">
              {inApp}
            </div>
          </div>
          <div>
            <div className="text-muted small">Still in your Ethereum wallet</div>
            <div className="figure" data-testid="asset-in-wallet">
              {inWallet}
            </div>
          </div>
        </div>
        <div className="actions3">
          <button className="btn btn-primary tall start" onClick={deposit}>
            <Icon name="deposit" /> Deposit
          </button>
          <button className="btn btn-secondary tall start" onClick={() => go({ name: 'form', mode: 'send', pick: assetKey })}>
            <Icon name="send" /> Send
          </button>
          <button className="btn btn-secondary tall start" onClick={() => go({ name: 'form', mode: 'withdraw', pick: assetKey })}>
            <Icon name="withdraw" /> Withdraw
          </button>
        </div>
        <details className="tech">
          <summary className="text-muted">
            Details <Icon name="down" size={14} />
          </summary>
          <div className="tech-body">
            <div>Contract {token ? (token.address ?? 'Native currency') : nft?.address}</div>
            {nft && <div>Token id {nft.id.toString()}</div>}
          </div>
        </details>
      </section>
      <section className="stack">
        <h6 style={{ margin: 0, paddingBottom: 'var(--space-2)', borderBottom: '2px solid var(--color-divider)' }}>Recent activity</h6>
        {acts.slice(0, 20).map((a) => (
          <ActRow key={a.id} act={a} sub="day" />
        ))}
        {acts.length === 0 && (
          <p className="text-muted lede" style={{ marginTop: 'var(--space-3)' }}>
            Nothing yet for this asset.
          </p>
        )}
      </section>
    </>
  );
}
