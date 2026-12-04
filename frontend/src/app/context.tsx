// Everything a connected account's screens share: the asset lists with their live balances, the
// fee quote, navigation, and the two actions that outlive a screen (a user op being verified, a
// deposit being tracked).
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { getAddress, size, slice, type Address, type Hex } from 'viem';
import { accountId, assetKey, moveParts, type Asset, type Move } from '../lib/codec';
import { formatAmount, shortAddress } from '../lib/format';
import type { CollectionMeta, TokenMeta } from '../lib/l1';
import { AccountStore, newId, type AccountData, type StoredAct, type StoredCollectible } from '../lib/store';
import { ClaimError, useClaims, type Claims } from './claims';
import { DepositRunner, fromStoredMove, toStoredMove, trackActive } from './deposit';
import { useLedger, type Ledger } from './ledger';
import { OpError, sendOp, verifyOp, type Env, type OpPhase, type OpRequest } from './ops';

export type DepKind = 'ether' | 'erc20' | 'erc721' | 'erc1155' | 'batch';

export type Screen =
  | { name: 'home' | 'tracker' | 'withdrawals' | 'activity' | 'settings' | 'states' }
  | { name: 'asset'; key: string }
  | { name: 'deposit'; kind?: DepKind; token?: Address; id?: bigint }
  | { name: 'form'; mode: 'send' | 'withdraw'; pick?: string };

export type Modal = { type: 'token' | 'coll' | 'manage' | 'clear' } | { type: 'act'; id: string } | null;

export interface TokenRow {
  key: string;
  asset: Asset;
  kind: 'ether' | 'erc20';
  address: Address | null;
  name: string;
  symbol: string;
  /** null until the token's metadata has been read from Ethereum. */
  decimals: number | null;
  fee: boolean;
  /** Added by the user (or a configured default they can remove). */
  removable: boolean;
  bal: bigint | null;
  wallet: bigint | null;
}

export interface NftRow {
  key: string;
  asset: Asset;
  kind: 'erc721' | 'erc1155';
  address: Address;
  id: bigint;
  coll: string;
  qty: bigint | null;
  walletQty: bigint | null;
}

export interface CollectionRow {
  kind: 'erc721' | 'erc1155';
  address: Address;
  name: string;
}

export interface FeeInfo {
  /** What an op submitted now is charged, in fee-token units. */
  amount: bigint;
  /** The most it can be charged under the max fee the page signs. */
  max: bigint;
}

export interface SubmitResult {
  actId: string;
  tookMs: number;
}

interface AppState {
  env: Env;
  account: Address;
  data: AccountData;
  store: AccountStore;
  ledger: Ledger;
  tokens: TokenRow[];
  nfts: NftRow[];
  collections: CollectionRow[];
  feeToken: TokenRow;
  fee: FeeInfo | null;
  sequencerUp: boolean;
  ethereumUp: boolean;
  screen: Screen;
  go: (screen: Screen) => void;
  modal: Modal;
  setModal: (modal: Modal) => void;
  toast: (message: string) => void;
  /** Formats `amount` of the fee token with its symbol; "…" until its metadata is known. */
  feeText: (amount: bigint) => string;
  describe: (move: Move) => { summary: string; assetName: string; fungible: boolean };
  lookupToken: (address: Address) => Promise<TokenMeta>;
  lookupCollection: (address: Address) => Promise<CollectionMeta | null>;
  addToken: (address: Address) => void;
  addCollectible: (c: StoredCollectible) => void;
  removeEntry: (key: string) => void;
  clearData: () => void;
  claims: Claims;
  /** Requested withdrawals of this browser and, with a node, every voucher that pays this account. */
  withdrawals: WithdrawalRow[];
  /** Sends the claim transaction of a ready withdrawal; rejects with a ClaimError. */
  claimWithdrawal: (index: number) => Promise<void>;
  submitOp: (req: OpRequest, onPhase: (phase: OpPhase) => void) => Promise<SubmitResult>;
  startDeposit: (move: Move) => Promise<void>;
  retryDeposit: () => void;
  disconnect: () => void;
}

export interface WithdrawalRow {
  id: string;
  summary: string;
  asset: string;
  /** When it was requested, if this browser did it. */
  ts: number | null;
  status: 'requested' | 'processing' | 'ready' | 'claimed';
  /** The voucher's output index, once the node has it. */
  index: number | null;
  tx: string | null;
}

const moveSig = (m: Move) => JSON.stringify(toStoredMove(m)).toLowerCase();

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

const ETHER = { name: 'Ether', symbol: 'ETH', decimals: 18 } as const;

function localStorageOrNull(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function sameAddress(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

export function AppProvider({ env, account, disconnect, children }: { env: Env; account: Address; disconnect: () => void; children: ReactNode }) {
  const { cfg } = env;
  const queryClient = useQueryClient();
  const store = useMemo(() => new AccountStore(cfg.chainId, cfg.app, account, localStorageOrNull()), [cfg, account]);
  const data = useSyncExternalStore(store.subscribe, store.get);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === store.key && store.reload();
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [store]);

  // ---- which assets are listed ----
  const tokenAddresses = useMemo(() => {
    const seen = new Set<string>();
    const out: { address: Address; removable: boolean }[] = [];
    for (const address of [...cfg.tokens.map((t) => t.address), ...data.tokens]) {
      const lower = address.toLowerCase();
      const isFee = sameAddress(address, cfg.feeToken);
      if (seen.has(lower) || (!isFee && data.hidden.includes(`erc20:${lower}`))) continue;
      seen.add(lower);
      out.push({ address, removable: !isFee });
    }
    return out;
  }, [cfg, data.tokens, data.hidden]);

  const tokenMetaQuery = useCallback(
    (address: Address) => ({
      queryKey: ['tokenMeta', cfg.chainId, address.toLowerCase()],
      queryFn: () => env.l1.tokenMeta(address),
      staleTime: Infinity,
      retry: 2,
    }),
    [cfg.chainId, env.l1],
  );
  const collectionMetaQuery = useCallback(
    (address: Address) => ({
      queryKey: ['collectionMeta', cfg.chainId, address.toLowerCase()],
      queryFn: () => env.l1.collectionMeta(address),
      staleTime: Infinity,
      retry: 2,
    }),
    [cfg.chainId, env.l1],
  );
  const metas = useQueries({ queries: tokenAddresses.map((t) => tokenMetaQuery(t.address)) });
  const defaultCollections = useQueries({ queries: cfg.collections.map((c) => collectionMetaQuery(c.address)) });

  const collections = useMemo(() => {
    const out: CollectionRow[] = [];
    const add = (kind: CollectionRow['kind'], address: Address, name: string) => {
      if (!out.some((c) => sameAddress(c.address, address))) out.push({ kind, address, name: name || `Collection ${shortAddress(address)}` });
    };
    cfg.collections.forEach((c, i) => add(c.kind, c.address, defaultCollections[i]?.data?.name ?? ''));
    data.collectibles.forEach((c) => add(c.kind, c.address, c.name));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg, data.collectibles, defaultCollections.map((q) => q.data?.name).join('|')]);

  const collectionName = useCallback(
    (address: Address) => collections.find((c) => sameAddress(c.address, address))?.name ?? `Collection ${shortAddress(address)}`,
    [collections],
  );

  const assets = useMemo<Asset[]>(
    () => [
      { kind: 'ether' },
      ...tokenAddresses.map((t) => ({ kind: 'erc20' as const, token: t.address })),
      ...data.collectibles.map((c) => ({ kind: c.kind, token: c.address, id: BigInt(c.id) })),
    ],
    [tokenAddresses, data.collectibles],
  );
  const ledger = useLedger(env, account, assets);

  const metaKey = metas.map((m) => m.dataUpdatedAt).join('|');
  const tokens = useMemo<TokenRow[]>(() => {
    const value = (m: Record<string, bigint>, key: string) => m[key] ?? null;
    const erc20: TokenRow[] = tokenAddresses.map((t, i) => {
      const asset: Asset = { kind: 'erc20', token: t.address };
      const key = assetKey(asset);
      const meta = metas[i]?.data;
      return {
        key,
        asset,
        kind: 'erc20',
        address: t.address,
        name: meta?.name ?? shortAddress(t.address),
        symbol: meta?.symbol ?? '',
        decimals: meta?.decimals ?? null,
        fee: sameAddress(t.address, cfg.feeToken),
        removable: t.removable,
        bal: ledger.loaded ? value(ledger.balances, key) : null,
        wallet: value(ledger.wallet, key),
      };
    });
    const ether: TokenRow = {
      key: 'ether',
      asset: { kind: 'ether' },
      kind: 'ether',
      address: null,
      ...ETHER,
      fee: false,
      removable: false,
      bal: ledger.loaded ? value(ledger.balances, 'ether') : null,
      wallet: value(ledger.wallet, 'ether'),
    };
    // the fee token leads the list, as in the design; Ether follows
    const fee = erc20.filter((t) => t.fee);
    return [...fee, ether, ...erc20.filter((t) => !t.fee)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenAddresses, metaKey, ledger.balances, ledger.wallet, ledger.loaded, cfg.feeToken]);

  const nfts = useMemo<NftRow[]>(
    () =>
      data.collectibles.map((c) => {
        const asset: Asset = { kind: c.kind, token: c.address, id: BigInt(c.id) };
        const key = assetKey(asset);
        return {
          key,
          asset,
          kind: c.kind,
          address: c.address,
          id: BigInt(c.id),
          coll: c.name || collectionName(c.address),
          qty: ledger.loaded ? (ledger.balances[key] ?? null) : null,
          walletQty: ledger.wallet[key] ?? null,
        };
      }),
    [data.collectibles, ledger.balances, ledger.wallet, ledger.loaded, collectionName],
  );

  const feeToken = tokens[0] as TokenRow;

  // ---- fee, service status ----
  const feeQuery = useQuery({
    queryKey: ['fee', cfg.sequencerUrl, cfg.app],
    queryFn: async (): Promise<FeeInfo> => {
      const quote = await env.seq.fee();
      const [amount, max] = await Promise.all([env.inspect.feeLinear(quote.fee), env.inspect.feeLinear(quote.suggestedMaxFee)]);
      return { amount, max };
    },
    refetchInterval: 5000,
    retry: false,
  });
  const sequencerQuery = useQuery({ queryKey: ['seqUp', cfg.sequencerUrl], queryFn: () => env.seq.domain(), refetchInterval: 10000, retry: false });
  const ethereumQuery = useQuery({
    queryKey: ['l1Up', cfg.rpcUrl, account],
    queryFn: () => env.l1.walletBalance(account, { kind: 'ether' }),
    refetchInterval: 10000,
    retry: false,
  });

  // ---- navigation, toast ----
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const [modal, setModal] = useState<Modal>(null);
  const go = useCallback((next: Screen) => {
    setScreen(next);
    setModal(null);
    window.scrollTo(0, 0);
  }, []);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const toast = useCallback((message: string) => {
    clearTimeout(toastTimer.current);
    setToastMessage(message);
    toastTimer.current = setTimeout(() => setToastMessage(null), 2600);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // ---- labels ----
  const tokenByAddress = useCallback(
    (address: Address) => tokens.find((t) => t.address && sameAddress(t.address, address)) ?? queryToken(queryClient, cfg.chainId, address),
    [tokens, queryClient, cfg.chainId],
  );
  const describe = useCallback(
    (move: Move) => {
      switch (move.kind) {
        case 'ether':
          return { summary: `${formatAmount(move.amount, 18)} ETH`, assetName: ETHER.name, fungible: true };
        case 'erc20': {
          const t = tokenByAddress(move.token);
          const amount = t?.decimals != null ? formatAmount(move.amount, t.decimals) : move.amount.toString();
          return { summary: `${amount} ${t?.symbol ?? ''}`.trim(), assetName: t?.name ?? shortAddress(move.token), fungible: true };
        }
        case 'erc721':
          return { summary: `${collectionName(move.token)} #${move.id}`, assetName: collectionName(move.token), fungible: false };
        case 'erc1155':
          return { summary: `${collectionName(move.token)} #${move.id} ×${move.amount}`, assetName: collectionName(move.token), fungible: false };
        case 'erc1155Batch':
          return {
            summary: `${collectionName(move.token)} · ${move.ids.map((id, i) => `#${id} ×${move.amounts[i]}`).join(', ')}`,
            assetName: collectionName(move.token),
            fungible: false,
          };
      }
    },
    [tokenByAddress, collectionName],
  );
  const feeText = useCallback(
    (amount: bigint) => (feeToken.decimals == null ? '…' : `${formatAmount(amount, feeToken.decimals)} ${feeToken.symbol}`),
    [feeToken.decimals, feeToken.symbol],
  );

  // ---- lists ----
  const lookupToken = useCallback((address: Address) => queryClient.fetchQuery(tokenMetaQuery(address)), [queryClient, tokenMetaQuery]);
  const lookupCollection = useCallback((address: Address) => queryClient.fetchQuery(collectionMetaQuery(address)), [queryClient, collectionMetaQuery]);
  const addToken = useCallback(
    (address: Address) =>
      store.update((d) => ({
        tokens: d.tokens.some((t) => sameAddress(t, address)) ? d.tokens : [...d.tokens, getAddress(address)],
        hidden: d.hidden.filter((k) => k !== `erc20:${address.toLowerCase()}`),
      })),
    [store],
  );
  const addCollectible = useCallback(
    (c: StoredCollectible) =>
      store.update((d) =>
        d.collectibles.some((x) => x.kind === c.kind && sameAddress(x.address, c.address) && x.id === c.id) ? {} : { collectibles: [...d.collectibles, c] },
      ),
    [store],
  );
  const removeEntry = useCallback(
    (key: string) =>
      store.update((d) => {
        const [kind, address, id] = key.split(':');
        if (kind === 'erc20' && address) {
          return { tokens: d.tokens.filter((t) => t.toLowerCase() !== address), hidden: d.hidden.includes(key) ? d.hidden : [...d.hidden, key] };
        }
        return { collectibles: d.collectibles.filter((c) => !(c.kind === kind && c.address.toLowerCase() === address && c.id === id)) };
      }),
    [store],
  );
  // ---- withdrawals: this browser's requests, and the vouchers the node knows ----
  const storage = useMemo(() => localStorageOrNull(), []);
  const claims = useClaims(env, account, store.key, storage);
  const withdrawals = useMemo<WithdrawalRow[]>(() => {
    const local = (w: (typeof data.wds)[number]): WithdrawalRow => ({ id: w.id, summary: w.amt, asset: w.asset, ts: w.ts, status: 'requested', index: null, tx: null });
    if (!claims.enabled || !claims.loaded) return data.wds.map(local);
    // the k-th voucher of a given content is the k-th oldest request of that content
    const requests = new Map<string, typeof data.wds>();
    for (const w of [...data.wds].sort((a, b) => a.ts - b.ts)) {
      if (!w.move) continue;
      const sig = moveSig(fromStoredMove(w.move));
      requests.set(sig, [...(requests.get(sig) ?? []), w]);
    }
    const rows: WithdrawalRow[] = [];
    for (const item of [...claims.items].sort((a, b) => a.index - b.index)) {
      const d = describe(item.move);
      const request = requests.get(moveSig(item.move))?.shift();
      rows.push({ id: `o${item.index}`, summary: d.summary, asset: d.assetName, ts: request?.ts ?? null, status: item.status, index: item.index, tx: item.tx });
    }
    const pending = [...requests.values()].flat().sort((a, b) => b.ts - a.ts).map(local);
    return [...pending, ...rows.reverse()];
  }, [data.wds, claims.enabled, claims.loaded, claims.items, describe]);
  const claimsReset = claims.reset;
  const clearData = useCallback(() => {
    store.update(() => ({ acts: [], tokens: [], hidden: [], collectibles: [] }));
    claimsReset();
  }, [store, claimsReset]);
  const claimFn = claims.claim;
  const claimWithdrawal = useCallback(
    async (index: number) => {
      const item = claims.items.find((i) => i.index === index);
      if (!item || item.status !== 'ready') throw new ClaimError('notReady');
      const d = describe(item.move);
      const hash = await claimFn(index);
      store.addAct({
        id: newId('a'),
        type: 'claim',
        title: 'Withdrawal claimed',
        asset: d.assetName,
        assetKeys: moveParts(item.move).map((p) => assetKey(p.asset)),
        amt: d.fungible ? `+${d.summary}` : d.summary,
        ts: Date.now(),
        status: 'claimed',
        from: 'The app, on Ethereum',
        to: account,
        fee: null,
        tech: [
          { k: 'Output index', v: String(index) },
          { k: 'Tx', v: hash },
        ],
      });
      void ledger.refreshWallet();
    },
    [claims.items, claimFn, describe, store, account, ledger],
  );

  // ---- sends and withdrawals ----
  const opLock = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, [store]);
  const submitOp = useCallback(
    async (req: OpRequest, onPhase: (phase: OpPhase) => void): Promise<SubmitResult> => {
      // one op at a time per account: the next one's baseline is only meaningful once this one is applied
      if (opLock.current) throw new OpError('inProgress');
      opLock.current = true;
      try {
        const sent = await sendOp(env, account, req, onPhase);
        const d = describe(req.move);
        const withdraw = req.mode === 'withdraw';
        const feeAmount = await env.inspect.feeLinear(sent.quote.fee).catch(() => null);
        const actId = newId('a');
        const wid = withdraw ? newId('w') : undefined;
        const toText = !req.to ? account : slice(req.to, 0, 12) === `0x${'00'.repeat(12)}` ? getAddress(slice(req.to, 12)) : req.to;
        const act: StoredAct = {
          id: actId,
          type: withdraw ? 'withdraw' : 'send',
          title: withdraw ? 'Withdrawal to Ethereum' : `Sent to ${shortAddress(toText)}`,
          asset: d.assetName,
          assetKeys: moveParts(req.move).map((p) => assetKey(p.asset)),
          amt: d.fungible ? `−${d.summary}` : d.summary,
          ts: Date.now(),
          status: withdraw ? 'requested' : 'instant',
          from: 'Your app account',
          to: toText,
          fee: feeAmount === null ? null : `About ${feeText(feeAmount)}`,
          tech: [
            { k: 'Nonce', v: String(sent.nonce) },
            { k: 'Max fee exponent', v: String(sent.quote.suggestedMaxFee) },
            { k: 'Selector', v: slice(sent.data, 0, 4) },
            { k: 'Payload', v: `${size(sent.data)} bytes` },
            { k: 'Account id', v: accountId(account) },
          ],
          reflected: false,
          wid,
        };
        store.update((s) => ({
          acts: [act, ...s.acts],
          wds: wid ? [{ id: wid, asset: d.assetName, amt: d.summary, ts: act.ts, status: 'requested' as const, actId, move: toStoredMove(req.move) }, ...s.wds] : s.wds,
        }));
        ledger.refresh();
        void verifyOp(env, account, req, sent, () => !alive.current)
          .then((outcome) => {
            if (outcome === 'noeffect') {
              store.update((s) => ({
                acts: s.acts.map((a) => (a.id === actId ? { ...a, status: 'noeffect' as const, reflected: true } : a)),
                wds: s.wds.filter((w) => w.id !== wid),
              }));
            } else {
              store.patchAct(actId, { reflected: true, unverified: outcome === 'unverified' });
            }
          })
          .finally(() => {
            opLock.current = false;
            ledger.refresh();
          });
        return { actId, tookMs: sent.tookMs };
      } catch (e) {
        opLock.current = false;
        throw e;
      }
    },
    [env, account, describe, feeText, store, ledger],
  );

  // ---- deposits ----
  const callbacks = useRef({ toast, refresh: ledger.refresh, refreshWallet: ledger.refreshWallet });
  callbacks.current = { toast, refresh: ledger.refresh, refreshWallet: ledger.refreshWallet };
  const runner = useMemo(
    () =>
      new DepositRunner(env, account, store, {
        onCredited: (track) => callbacks.current.toast(`Deposit credited — ${track.title}`),
        onProgress: () => {
          callbacks.current.refresh();
          callbacks.current.refreshWallet();
        },
      }),
    [env, account, store],
  );
  useEffect(() => {
    runner.resume();
    return () => runner.stop();
  }, [runner]);
  const startDeposit = useCallback(
    async (move: Move) => {
      if (trackActive(store.get().track)) throw new OpError('inProgress');
      const d = describe(move);
      // what is deposited belongs on the lists, so its balance shows as soon as it is credited
      if (move.kind === 'erc20') addToken(move.token);
      if (move.kind === 'erc721' || move.kind === 'erc1155' || move.kind === 'erc1155Batch') {
        const kind = move.kind === 'erc721' ? 'erc721' : 'erc1155';
        const ids = move.kind === 'erc1155Batch' ? move.ids : [move.id];
        ids.forEach((id) => addCollectible({ kind, address: move.token, id: id.toString(), name: collectionName(move.token) }));
      }
      const act: StoredAct = {
        id: newId('a'),
        type: 'deposit',
        title: 'Deposit from Ethereum',
        asset: d.assetName,
        assetKeys: moveParts(move).map((p) => assetKey(p.asset)),
        amt: d.fungible ? `+${d.summary}` : d.summary,
        ts: Date.now(),
        status: 'pending',
        from: account,
        to: 'Your app account',
        fee: null,
        tech: [{ k: 'Account id', v: accountId(account) }],
      };
      try {
        await runner.start(move, d.summary, act);
      } catch {
        throw new OpError('unavailable');
      }
    },
    [store, describe, addToken, addCollectible, collectionName, account, runner],
  );
  const retryDeposit = useCallback(() => void runner.retry(), [runner]);

  // the deposit's transaction hashes belong under its activity entry's technical details
  const track = data.track;
  useEffect(() => {
    if (!track?.txHash) return;
    const act = store.get().acts.find((a) => a.id === track.actId);
    if (!act || act.tech.some((t) => t.k === 'Tx')) return;
    store.patchAct(track.actId, { tech: [{ k: 'Tx', v: track.txHash }, ...act.tech] });
  }, [track?.txHash, track?.actId, store]);

  // ---- receives: a balance that rose without this page having deposited it ----
  const seen = useRef<{ store: AccountStore; balances: Record<string, bigint>; resyncs: number } | null>(null);
  useEffect(() => {
    if (!ledger.loaded) return;
    const prev = seen.current;
    seen.current = { store, balances: ledger.balances, resyncs: ledger.resyncs };
    if (!prev || prev.store !== store || prev.resyncs !== ledger.resyncs) return;
    const depositing = new Set<string>();
    const t = store.get().track;
    if (t && (t.stage >= 2 || (t.doneAt !== null && Date.now() - t.doneAt < 30000))) {
      moveParts(fromStoredMove(t.move)).forEach((p) => depositing.add(assetKey(p.asset)));
    }
    for (const [key, now] of Object.entries(ledger.balances)) {
      const before = prev.balances[key];
      if (before === undefined || now <= before || depositing.has(key)) continue;
      const gained = now - before;
      const token = tokens.find((x) => x.key === key);
      const nft = nfts.find((x) => x.key === key);
      const amt = token
        ? `+${token.decimals == null ? gained : formatAmount(gained, token.decimals)} ${token.symbol}`.trim()
        : nft
          ? `${nft.coll} #${nft.id}${nft.kind === 'erc1155' ? ` ×${gained}` : ''}`
          : `+${gained}`;
      const name = token?.name ?? nft?.coll ?? key;
      store.addAct({
        id: newId('a'),
        type: 'receive',
        title: `Received ${name}`,
        asset: name,
        assetKeys: [key],
        amt,
        ts: Date.now(),
        status: 'instant',
        from: 'Another account, or a deposit made elsewhere',
        to: 'Your app account',
        fee: null,
        tech: [{ k: 'Account id', v: accountId(account) }],
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger.balances, ledger.loaded, ledger.resyncs, store]);

  const value: AppState = {
    env,
    account,
    data,
    store,
    ledger,
    tokens,
    nfts,
    collections,
    feeToken,
    fee: feeQuery.data ?? null,
    sequencerUp: !sequencerQuery.isError,
    ethereumUp: !ethereumQuery.isError,
    screen,
    go,
    modal,
    setModal,
    toast,
    feeText,
    describe,
    lookupToken,
    lookupCollection,
    addToken,
    addCollectible,
    removeEntry,
    clearData,
    claims,
    withdrawals,
    claimWithdrawal,
    submitOp,
    startDeposit,
    retryDeposit,
    disconnect,
  };
  return (
    <Ctx.Provider value={value}>
      {children}
      {toastMessage && (
        <div role="status" className="toast">
          <svg className="ic" width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="square" aria-hidden="true">
            <path d="M20 6 9 17l-5-5" />
          </svg>
          {toastMessage}
        </div>
      )}
    </Ctx.Provider>
  );
}

/** A token that is not on the lists but whose metadata was looked up (a pasted address). */
function queryToken(queryClient: ReturnType<typeof useQueryClient>, chainId: number, address: Address) {
  const meta = queryClient.getQueryData<TokenMeta>(['tokenMeta', chainId, address.toLowerCase()]);
  return meta ? { address, ...meta } : null;
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** What a hex string is, for display: an address when it is a padded wallet account id. */
export function displayTarget(to: Hex): string {
  return size(to) === 32 && slice(to, 0, 12) === `0x${'00'.repeat(12)}` ? getAddress(slice(to, 12)) : to;
}
