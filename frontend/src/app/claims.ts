// Withdrawals as the rollups node and Ethereum see them: every voucher of the app that pays the
// connected address, whether it can be executed yet, and the transaction that executes it.
// Enabled by VITE_NODE_URL. The node is only trusted for *finding* vouchers and proofs:
// what a voucher pays is decoded from its bytes, and "ready" / "claimed" are read from the
// application contract (a wrong proof or a wrong output cannot pass `validateOutput`).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import type { Address, Hex } from 'viem';
import { readContract, waitForTransactionReceipt, writeContract } from 'wagmi/actions';
import type { Move } from '../lib/codec';
import { isUserRejection } from '../lib/l1';
import { NodeClient, applicationAbi, decodePayout, isVoucher } from '../lib/node';
import type { KeyValue } from '../lib/store';
import type { Env } from './ops';

export type ClaimStatus = 'processing' | 'ready' | 'claimed';

export interface ClaimItem {
  index: number;
  move: Move;
  status: ClaimStatus;
  /** The claim transaction, when this browser sent it. */
  tx: Hex | null;
}

export type ClaimFailure = 'rejected' | 'failed' | 'notReady';

export interface Claims {
  /** False when the page has no node to ask: withdrawals can only be shown as requested. */
  enabled: boolean;
  items: ClaimItem[];
  /** The first scan of the node has finished. */
  loaded: boolean;
  /** The node or Ethereum could not be read on the last try: statuses may be old. */
  stale: boolean;
  readyCount: number;
  /** The output being claimed right now, or null. */
  claiming: number | null;
  claim: (index: number) => Promise<Hex>;
  /** Forgets what this browser cached; the next scan starts over. */
  reset: () => void;
}

export class ClaimError extends Error {
  constructor(readonly kind: ClaimFailure) {
    super(kind);
  }
}

interface Cached {
  /** How many of the app's outputs were looked at. */
  cursor: number;
  mine: { index: number; raw: Hex; claimed: boolean; tx: Hex | null }[];
}

const PAGE = 50;
const MAX_PAGES_PER_SCAN = 20;
const POLL_MS = 8000;

function load(storage: KeyValue | null, key: string): Cached {
  try {
    const c = JSON.parse(storage?.getItem(key) ?? 'null') as Cached | null;
    if (c && Number.isSafeInteger(c.cursor) && c.cursor >= 0 && Array.isArray(c.mine)) return c;
  } catch {
    /* start over */
  }
  return { cursor: 0, mine: [] };
}

function save(storage: KeyValue | null, key: string, c: Cached) {
  try {
    storage?.setItem(key, JSON.stringify(c));
  } catch {
    /* kept for this visit only */
  }
}

export function claimsKey(storeKey: string) {
  return `${storeKey}:claims`;
}

/** Reads the outputs not seen yet and keeps the vouchers that pay `account`. */
export async function scan(node: NodeClient, app: Address, account: Address, cached: Cached): Promise<Cached> {
  let { cursor } = cached;
  let mine = cached.mine;
  for (let page = 0; page < MAX_PAGES_PER_SCAN; page++) {
    const { outputs, total } = await node.listOutputs(cursor, PAGE);
    if (total < cursor) {
      // fewer outputs than already seen: another deployment behind the same address (a devnet reset)
      cursor = 0;
      mine = [];
      continue;
    }
    outputs.forEach((o, i) => {
      if (o.index !== cursor + i) throw new Error('the node listed outputs out of order');
    });
    const found = outputs.flatMap((o) => {
      const payout = isVoucher(o.raw) ? decodePayout(o.raw, app) : null;
      return payout && payout.to.toLowerCase() === account.toLowerCase() ? [{ index: o.index, raw: o.raw, claimed: false, tx: null }] : [];
    });
    if (found.length) mine = [...mine, ...found];
    cursor += outputs.length;
    if (cursor >= total || outputs.length === 0) break;
  }
  return { cursor, mine };
}

export function useClaims(env: Env, account: Address, storeKey: string, storage: KeyValue | null): Claims {
  const { cfg, wagmi } = env;
  const queryClient = useQueryClient();
  const node = useMemo(() => (cfg.nodeUrl ? new NodeClient(cfg.nodeUrl, cfg.app) : null), [cfg.nodeUrl, cfg.app]);
  const key = claimsKey(storeKey);
  const queryKey = useMemo(() => ['claims', key], [key]);
  const [claiming, setClaiming] = useState<number | null>(null);
  const contract = useMemo(() => ({ address: cfg.app, abi: applicationAbi, chainId: cfg.chainId }) as const, [cfg.app, cfg.chainId]);

  const query = useQuery({
    queryKey,
    enabled: node !== null,
    refetchInterval: POLL_MS,
    retry: false,
    queryFn: async (): Promise<ClaimItem[]> => {
      const cached = await scan(node as NodeClient, cfg.app, account, load(storage, key));
      save(storage, key, cached);
      const items: ClaimItem[] = [];
      let changed = false;
      for (const v of cached.mine) {
        const payout = decodePayout(v.raw, cfg.app);
        if (!payout) continue;
        let status: ClaimStatus = 'processing';
        if (v.claimed) status = 'claimed';
        else if (await readContract(wagmi, { ...contract, functionName: 'wasOutputExecuted', args: [BigInt(v.index)] })) {
          v.claimed = true;
          changed = true;
          status = 'claimed';
        } else {
          const { siblings, raw } = await (node as NodeClient).getOutput(v.index);
          if (siblings && raw.toLowerCase() === v.raw.toLowerCase()) {
            // the proof exists before its claim is accepted on Ethereum: only the contract says "ready"
            const valid = await readContract(wagmi, { ...contract, functionName: 'validateOutput', args: [v.raw, { outputIndex: BigInt(v.index), outputHashesSiblings: siblings }] }).then(
              () => true,
              () => false,
            );
            if (valid) status = 'ready';
          }
        }
        items.push({ index: v.index, move: payout.move, status, tx: v.tx });
      }
      if (changed) save(storage, key, cached);
      return items.reverse();
    },
  });

  const claim = useCallback(
    async (index: number): Promise<Hex> => {
      if (!node || claiming !== null) throw new ClaimError('notReady');
      setClaiming(index);
      try {
        const cached = load(storage, key);
        const entry = cached.mine.find((v) => v.index === index);
        const output = entry ? await node.getOutput(index).catch(() => null) : null;
        if (!entry || !output?.siblings || output.raw.toLowerCase() !== entry.raw.toLowerCase()) throw new ClaimError('notReady');
        let hash: Hex;
        try {
          hash = await writeContract(wagmi, { ...contract, functionName: 'executeOutput', args: [entry.raw, { outputIndex: BigInt(index), outputHashesSiblings: output.siblings }] });
        } catch (e) {
          throw new ClaimError(isUserRejection(e) ? 'rejected' : 'failed');
        }
        const receipt = await waitForTransactionReceipt(wagmi, { hash, chainId: cfg.chainId }).catch(() => null);
        if (receipt?.status !== 'success') throw new ClaimError('failed');
        const now = load(storage, key);
        save(storage, key, { ...now, mine: now.mine.map((v) => (v.index === index ? { ...v, claimed: true, tx: hash } : v)) });
        return hash;
      } finally {
        setClaiming(null);
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    [node, claiming, storage, key, wagmi, contract, cfg.chainId, queryClient, queryKey],
  );

  const reset = useCallback(() => {
    save(storage, key, { cursor: 0, mine: [] });
    void queryClient.invalidateQueries({ queryKey });
  }, [storage, key, queryClient, queryKey]);

  const items = query.data ?? [];
  return {
    enabled: node !== null,
    items,
    loaded: query.data !== undefined,
    stale: query.isError,
    readyCount: items.filter((i) => i.status === 'ready').length,
    claiming,
    claim,
    reset,
  };
}
