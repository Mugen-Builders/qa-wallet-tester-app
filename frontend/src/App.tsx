// The gate in front of the wallet: connect, right network, allowed account, reachable app. Once
// through, the connected account's screens.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useConnection } from 'wagmi';
import { connect, disconnect, getConnectors, switchChain } from 'wagmi/actions';
import { AppProvider, useApp } from './app/context';
import type { Env } from './app/ops';
import { shortAddress } from './lib/format';
import { isUserRejection } from './lib/l1';
import { pinnedDomain, sameDomain } from './lib/sequencer';
import { Deposit, Tracker } from './ui/Deposit';
import { AssetDetail, Home } from './ui/Home';
import { Activity, Settings, States, Withdrawals } from './ui/Lists';
import { Modals } from './ui/Modals';
import { Brand, Shell } from './ui/Shell';
import { Transfer } from './ui/Transfer';
import { Icon, type IconName } from './ui/kit';

interface Gate {
  key: 'welcome' | 'noWallet' | 'wrongNetwork' | 'unreachable' | 'wrongApp' | 'notAllowed';
  icon: IconName;
  title: string;
  body: string;
  primary: string;
  run: () => void | Promise<void>;
  secondary?: { label: string; run: () => void };
  foot: string;
}

function hasInjectedWallet(env: Env): boolean {
  return typeof (window as { ethereum?: unknown }).ethereum !== 'undefined' || getConnectors(env.wagmi).length > 1;
}

function Screens() {
  const { screen } = useApp();
  switch (screen.name) {
    case 'home':
      return <Home />;
    case 'asset':
      return <AssetDetail assetKey={screen.key} />;
    case 'deposit':
      return <Deposit key={`${screen.kind}:${screen.token}:${screen.id}`} preset={screen} />;
    case 'tracker':
      return <Tracker />;
    case 'form':
      return <Transfer key={`${screen.mode}:${screen.pick}`} mode={screen.mode} preset={screen.pick} />;
    case 'withdrawals':
      return <Withdrawals />;
    case 'activity':
      return <Activity />;
    case 'settings':
      return <Settings />;
    case 'states':
      return <States />;
  }
}

export function App({ env }: { env: Env }) {
  const { cfg, wagmi } = env;
  const conn = useConnection();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [walletPresent, setWalletPresent] = useState(() => hasInjectedWallet(env));
  useEffect(() => {
    // wallets announce themselves shortly after the page loads
    const timer = setTimeout(() => setWalletPresent(hasInjectedWallet(env)), 600);
    return () => clearTimeout(timer);
  }, [env]);

  const connected = conn.status === 'connected' && !!conn.address;
  const domain = useQuery({
    queryKey: ['gateDomain', cfg.sequencerUrl],
    queryFn: () => env.seq.domain(),
    enabled: connected,
    retry: 1,
    refetchInterval: (q) => (q.state.status === 'error' ? 5000 : false),
  });

  const attempt = (action: () => Promise<unknown>) => async () => {
    setBusy(true);
    setProblem('');
    try {
      await action();
    } catch (e) {
      if (!isUserRejection(e)) setProblem('Your wallet returned an error. Open it, check for a pending request, and try again.');
    } finally {
      setBusy(false);
    }
  };
  const doConnect = attempt(async () => {
    const connector = getConnectors(wagmi).find((c) => c.type === 'injected') ?? getConnectors(wagmi)[0];
    if (!connector) {
      setWalletPresent(false);
      return;
    }
    await connect(wagmi, { connector, chainId: cfg.chainId });
  });
  const leave = () => void disconnect(wagmi).catch(() => {});

  let gate: Gate | null = null;
  if (!connected) {
    gate = walletPresent
      ? {
          key: 'welcome',
          icon: 'wallet',
          title: 'Connect your wallet',
          body: `Connect the browser wallet (MetaMask or similar) that holds your account, on ${cfg.chainName}. You approve every action in the wallet; this page never sees your keys.`,
          primary: 'Connect wallet',
          run: doConnect,
          foot: 'By connecting you agree that history is stored in this browser.',
        }
      : {
          key: 'noWallet',
          icon: 'wallet',
          title: 'No browser wallet found',
          body: 'You need a browser wallet extension such as MetaMask. Install one, then reload this page.',
          primary: 'Get MetaMask',
          run: () => void window.open('https://metamask.io/download/', '_blank', 'noopener,noreferrer'),
          secondary: { label: 'Reload', run: () => window.location.reload() },
          foot: 'Already installed? Make sure the extension is enabled for this site.',
        };
  } else if (conn.chainId !== cfg.chainId) {
    gate = {
      key: 'wrongNetwork',
      icon: 'alert',
      title: 'Wrong network',
      body: `Your wallet is on another network. This app runs on ${cfg.chainName} — switch networks to continue.`,
      primary: `Switch to ${cfg.chainName}`,
      run: attempt(() => switchChain(wagmi, { chainId: cfg.chainId })),
      secondary: { label: 'Disconnect', run: leave },
      foot: 'Your wallet will ask you to confirm the switch.',
    };
  } else if (conn.address?.toLowerCase() === cfg.batchSubmitter.toLowerCase()) {
    gate = {
      key: 'notAllowed',
      icon: 'x',
      title: "This account isn't allowed",
      body: `${shortAddress(conn.address)} is the app's batch submitter: what it sends is read as sequencer batches, not as wallet actions. Switch accounts in your wallet.`,
      primary: 'Use another account',
      run: leave,
      foot: `Connected as ${shortAddress(conn.address)}`,
    };
  } else if (domain.isError) {
    gate = {
      key: 'unreachable',
      icon: 'offline',
      title: "Can't reach the app",
      body: "The app's services aren't responding. Your funds are safe — try again in a minute.",
      primary: 'Try again',
      run: () => void domain.refetch(),
      secondary: { label: 'Disconnect', run: leave },
      foot: 'This page retries by itself every few seconds.',
    };
  } else if (domain.data && !sameDomain(domain.data, pinnedDomain(cfg))) {
    gate = {
      key: 'wrongApp',
      icon: 'alert',
      title: 'This page is set up for a different app',
      body: "The sequencer it reaches serves another application or network than the one this page was configured for. Nothing can be signed safely. Ask the operator to check the page's configuration.",
      primary: 'Check again',
      run: () => void domain.refetch(),
      secondary: { label: 'Disconnect', run: leave },
      foot: `Configured app ${shortAddress(cfg.app)} on chain ${cfg.chainId}`,
    };
  }

  if (!gate && conn.address) {
    return (
      <div className="app">
        <AppProvider key={conn.address} env={env} account={conn.address} disconnect={leave}>
          <Shell>
            <Screens />
          </Shell>
          <Modals />
        </AppProvider>
      </div>
    );
  }
  if (!gate) return <div className="app" />;
  const waiting = busy || conn.status === 'connecting' || conn.status === 'reconnecting';
  return (
    <div className="app">
      <div className="welcome" data-gate={gate.key}>
        <div className="welcome-info">
          <div className="brand">
            <Brand />
            <span className="tag tag-outline">{cfg.chainName}</span>
          </div>
          <div className="welcome-block">
            <h4 style={{ margin: 0 }}>Wallet for the sequencer rollup</h4>
            <p>
              Move assets from Ethereum into the app, send them to other accounts instantly, and withdraw them back. It connects to your browser wallet, talks to
              the sequencer and the balance service, and submits deposits to Ethereum ({cfg.chainName}).
            </p>
            <p className="text-muted">Every action you take is signed in your wallet and recorded in this browser's history.</p>
          </div>
          <div className="welcome-block">
            <h6 style={{ margin: 0 }}>What you can do</h6>
            <div className="feature-grid">
              <div className="feature">
                <div className="strong">Deposits</div>
                <div className="text-muted">Ether, ERC-20, ERC-721, ERC-1155 and ERC-1155 batches through the portal, with each of the four stages timed.</div>
              </div>
              <div className="feature">
                <div className="strong">Sends</div>
                <div className="text-muted">Transfers between accounts inside the app. The sequencer confirms in under a second; the fee is paid in the fee token.</div>
              </div>
              <div className="feature">
                <div className="strong">Withdrawals</div>
                <div className="text-muted">Requested in the app and confirmed at once, then processed on Ethereum.</div>
              </div>
            </div>
            <p className="note text-muted">
              <Icon name="info" size={14} /> Check the network before you connect: on a test network, use a test account, never one that holds real funds.
            </p>
          </div>
        </div>
        <div className="welcome-panel">
          <div className="welcome-card">
            <div className="icon-box">
              <Icon name={gate.icon} size={22} />
            </div>
            <h2>{gate.title}</h2>
            <p>{gate.body}</p>
            {waiting && (
              <div className="btn-row" style={{ alignItems: 'center' }}>
                <span className="tag tag-outline">
                  <Icon name="clock" size={12} /> Waiting for wallet
                </span>
                <span className="text-muted small">Approve the request in your wallet.</span>
              </div>
            )}
            <div className="btn-row">
              <button className="btn btn-primary tall w220 between" disabled={waiting} onClick={() => void gate.run()}>
                {waiting ? 'Waiting for wallet…' : gate.primary} <Icon name="right" />
              </button>
              {gate.secondary && (
                <button className="btn btn-secondary tall" onClick={gate.secondary.run}>
                  {gate.secondary.label}
                </button>
              )}
            </div>
            {problem && (
              <p className="small" role="alert">
                {problem}
              </p>
            )}
            <p className="text-muted small">{gate.foot}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
