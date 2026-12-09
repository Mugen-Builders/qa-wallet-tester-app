// Live balances by polling: one cheap inspect per second tells whether the follower applied
// anything new (`processed_input_count`), and only then are the tracked balances read again.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Address } from 'viem';
import { assetKey, type Asset } from '../lib/codec';
import type { LiveKind } from '../ui/kit';
import type { Env } from './ops';

export interface Ledger {
  status: LiveKind;
  /** False until the first full read of the in-app balances. */
  loaded: boolean;
  /** In-app balances by asset key. */
  balances: Record<string, bigint>;
  /** What the wallet holds on Ethereum, by asset key; missing while unknown. */
  wallet: Record<string, bigint>;
  /** Counts the times the follower's input count went down (it re-synced: balances may jump). */
  resyncs: number;
  refresh: () => void;
  refreshWallet: () => void;
}

const POLL_MS = 1000;
const WALLET_POLL_MS = 15000;

export function useLedger(env: Env, account: Address, assets: Asset[]): Ledger {
  const [state, setState] = useState({ status: 'updating' as LiveKind, loaded: false, balances: {} as Record<string, bigint>, resyncs: 0 });
  const [wallet, setWallet] = useState<Record<string, bigint>>({});
  const [walletTick, setWalletTick] = useState(0);
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  const dirty = useRef(true);
  const kick = useRef<() => void>(() => {});
  const assetsKey = assets.map(assetKey).join('|');

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let failures = 0;
    let lastCount: number | null = null;
    dirty.current = true;
    setState({ status: 'updating', loaded: false, balances: {}, resyncs: 0 });

    const tick = async () => {
      if (stopped || busy) return;
      busy = true;
      let reading = false;
      try {
        if (document.visibilityState === 'hidden' && !dirty.current) return;
        const { count } = await env.inspect.nonce(account);
        if (stopped) return;
        if (count !== lastCount || dirty.current) {
          const wentDown = lastCount !== null && count < lastCount;
          dirty.current = false;
          reading = true;
          setState((s) => ({ ...s, status: 'updating' }));
          const list = assetsRef.current;
          const values = await Promise.all(list.map((a) => env.inspect.balance(account, a)));
          if (stopped) return;
          lastCount = count;
          const balances = Object.fromEntries(list.map((a, i) => [assetKey(a), values[i] ?? 0n]));
          setState((s) => ({ status: 'live', loaded: true, balances, resyncs: s.resyncs + (wentDown ? 1 : 0) }));
        } else {
          setState((s) => (s.status === 'live' ? s : { ...s, status: 'live' }));
        }
        failures = 0;
      } catch {
        if (stopped) return;
        failures++;
        if (reading) dirty.current = true;
        const status: LiveKind = failures >= 6 || !navigator.onLine ? 'offline' : 'reconnecting';
        if (failures >= 2 || status === 'offline') setState((s) => (s.status === status ? s : { ...s, status }));
      } finally {
        busy = false;
        if (!stopped) timer = setTimeout(tick, failures ? Math.min(5000, POLL_MS * failures) : POLL_MS);
      }
    };
    kick.current = () => {
      clearTimeout(timer);
      void tick();
    };
    const onVisible = () => document.visibilityState === 'visible' && kick.current();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', kick.current);
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', kick.current);
    };
  }, [env, account]);

  // the set of tracked assets changed: read everything again
  useEffect(() => {
    dirty.current = true;
    kick.current();
  }, [assetsKey]);

  useEffect(() => {
    let stopped = false;
    const read = async () => {
      if (document.visibilityState === 'hidden') return;
      const list = assetsRef.current;
      const settled = await Promise.allSettled(list.map((a) => env.l1.walletBalance(account, a)));
      if (stopped) return;
      setWallet((prev) => {
        const next: Record<string, bigint> = {};
        list.forEach((a, i) => {
          const r = settled[i];
          const key = assetKey(a);
          const value = r?.status === 'fulfilled' ? r.value : prev[key];
          if (value !== undefined) next[key] = value;
        });
        return next;
      });
    };
    void read();
    const timer = setInterval(read, WALLET_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [env, account, assetsKey, walletTick]);

  const refresh = useCallback(() => {
    dirty.current = true;
    kick.current();
  }, []);
  const refreshWallet = useCallback(() => setWalletTick((n) => n + 1), []);

  return { ...state, wallet, refresh, refreshWallet };
}
