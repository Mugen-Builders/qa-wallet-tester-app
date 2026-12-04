// What the page keeps in this browser, per network + app + account: the tokens and collectibles
// the user added, the activity it made or saw, requested withdrawals and the deposit in progress.
// Nothing here is authoritative: balances always come from the services.
import type { Address, Hex } from 'viem';

export type ChipKey =
  | 'wallet'
  | 'pending'
  | 'requested'
  | 'processing'
  | 'instant'
  | 'l1'
  | 'credited'
  | 'ready'
  | 'claimed'
  | 'failed'
  | 'noeffect';

export type ActType = 'deposit' | 'send' | 'receive' | 'withdraw' | 'claim';

export interface StoredAct {
  id: string;
  type: ActType;
  title: string;
  /** Display name of the asset, and the balances it touched (asset keys) for per-asset history. */
  asset: string;
  assetKeys: string[];
  amt: string;
  ts: number;
  status: ChipKey;
  from: string;
  to: string;
  fee: string | null;
  /** Shown under "Technical details". */
  tech: { k: string; v: string }[];
  /** Sends and withdrawals: the balance service has applied the op and the balances moved. */
  reflected?: boolean;
  /** The effect could not be told from the balances (something else moved them at the same time). */
  unverified?: boolean;
  wid?: string;
}

export interface StoredWithdrawal {
  id: string;
  asset: string;
  amt: string;
  ts: number;
  status: 'requested' | 'processing' | 'ready' | 'claimed';
  actId: string;
  /** What was withdrawn: matches the record to its voucher once the node has it. */
  move?: StoredMove;
}

/** A Move with its bigints as decimal strings. */
export type StoredMove =
  | { kind: 'ether'; amount: string }
  | { kind: 'erc20'; token: Address; amount: string }
  | { kind: 'erc721'; token: Address; id: string }
  | { kind: 'erc1155'; token: Address; id: string; amount: string }
  | { kind: 'erc1155Batch'; token: Address; ids: string[]; amounts: string[] };

export type TrackError = 'rejected' | 'failed' | 'interrupted' | 'unavailable';

export interface StoredTrack {
  id: string;
  actId: string;
  move: StoredMove;
  title: string;
  /** 0 approve, 1 deposit sent, 2 confirmed on Ethereum, 3 credited in the app, 4 done. */
  stage: 0 | 1 | 2 | 3 | 4;
  skipApprove: 'ether' | 'approved' | null;
  startedAt: number;
  stageAt: number;
  /** How long each finished stage took, in ms. */
  times: (number | null)[];
  approveHash: Hex | null;
  txHash: Hex | null;
  /** In-app balances (decimal strings, by asset key) right before the deposit was sent. */
  baseline: Record<string, string> | null;
  error: TrackError | null;
  doneAt: number | null;
}

export interface StoredCollectible {
  kind: 'erc721' | 'erc1155';
  address: Address;
  id: string;
  /** Collection name as read when it was added. */
  name: string;
}

export interface AccountData {
  tokens: Address[];
  /** Asset keys of configured defaults the user removed from the list. */
  hidden: string[];
  collectibles: StoredCollectible[];
  acts: StoredAct[];
  wds: StoredWithdrawal[];
  track: StoredTrack | null;
}

const VERSION = 1;
const MAX_ACTS = 500;

export function emptyAccountData(): AccountData {
  return { tokens: [], hidden: [], collectibles: [], acts: [], wds: [], track: null };
}

function sane(raw: unknown): AccountData {
  const d = emptyAccountData();
  if (typeof raw !== 'object' || raw === null) return d;
  const r = raw as Partial<Record<keyof AccountData, unknown>>;
  if (Array.isArray(r.tokens)) d.tokens = r.tokens.filter((t): t is Address => typeof t === 'string');
  if (Array.isArray(r.hidden)) d.hidden = r.hidden.filter((t): t is string => typeof t === 'string');
  if (Array.isArray(r.collectibles)) d.collectibles = r.collectibles.filter((c) => c && typeof c === 'object') as StoredCollectible[];
  if (Array.isArray(r.acts)) d.acts = r.acts.filter((c) => c && typeof c === 'object') as StoredAct[];
  if (Array.isArray(r.wds)) d.wds = r.wds.filter((c) => c && typeof c === 'object') as StoredWithdrawal[];
  if (r.track && typeof r.track === 'object') d.track = r.track as StoredTrack;
  return d;
}

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** One account's data, kept in memory and written through to localStorage. */
export class AccountStore {
  private data: AccountData;
  private listeners = new Set<() => void>();
  readonly key: string;

  constructor(
    chainId: number,
    app: Address,
    account: Address,
    private readonly storage: KeyValue | null,
  ) {
    this.key = `qaw:v${VERSION}:${chainId}:${app.toLowerCase()}:${account.toLowerCase()}`;
    this.data = this.read();
  }

  private read(): AccountData {
    try {
      const text = this.storage?.getItem(this.key);
      return text ? sane(JSON.parse(text)) : emptyAccountData();
    } catch {
      return emptyAccountData();
    }
  }

  get = (): AccountData => this.data;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Another tab wrote this account's data. */
  reload() {
    this.data = this.read();
    this.listeners.forEach((l) => l());
  }

  update(change: (data: AccountData) => Partial<AccountData>) {
    const next = { ...this.data, ...change(this.data) };
    if (next.acts.length > MAX_ACTS) next.acts = next.acts.slice(0, MAX_ACTS);
    this.data = next;
    try {
      this.storage?.setItem(this.key, JSON.stringify(next));
    } catch {
      /* storage full or unavailable: the session goes on in memory */
    }
    this.listeners.forEach((l) => l());
  }

  addAct(act: StoredAct) {
    this.update((d) => ({ acts: [act, ...d.acts] }));
  }

  patchAct(id: string, patch: Partial<StoredAct>) {
    this.update((d) => ({ acts: d.acts.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
  }

  patchTrack(patch: Partial<StoredTrack>) {
    this.update((d) => (d.track ? { track: { ...d.track, ...patch } } : {}));
  }
}

let counter = 0;
export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;
}
