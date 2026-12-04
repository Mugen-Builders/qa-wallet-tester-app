import '@fontsource/archivo/400.css';
import '@fontsource/archivo/600.css';
import '@fontsource/archivo/800.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { defineChain, http } from 'viem';
import { WagmiProvider, createConfig } from 'wagmi';
import { injected } from 'wagmi/connectors';
import { App } from './App';
import type { Env } from './app/ops';
import { ConfigError, loadConfig, type AppConfig } from './lib/config';
import { InspectClient } from './lib/inspect';
import { L1 } from './lib/l1';
import { SequencerClient } from './lib/sequencer';
import './styles/app.css';
import { ThemeProvider, applyTheme, initialTheme } from './ui/theme';

applyTheme(initialTheme());
const root = createRoot(document.getElementById('root') as HTMLElement);

function fatal(message: string) {
  root.render(
    <div className="app">
      <div className="welcome" data-gate="config">
        <div className="welcome-panel" style={{ gridColumn: '1 / -1' }}>
          <div className="welcome-card">
            <h2>This page isn't set up yet</h2>
            <p>The wallet was built without a complete configuration, so it does not know which app or network to use. Set the VITE_* variables (see .env.example) and build again.</p>
            <p className="text-muted small mono">{message}</p>
            <div className="btn-row">
              <button className="btn btn-primary tall" onClick={() => window.location.reload()}>
                Reload
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
  );
}

function start(cfg: AppConfig) {
  const chain = defineChain({
    id: cfg.chainId,
    name: cfg.chainName,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  });
  const wagmi = createConfig({ chains: [chain], connectors: [injected()], transports: { [chain.id]: http(cfg.rpcUrl) } });
  const env: Env = { cfg, wagmi, l1: new L1(wagmi, cfg), seq: new SequencerClient(cfg.sequencerUrl), inspect: new InspectClient(cfg.inspectUrl, cfg.app) };
  const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });
  root.render(
    <StrictMode>
      <WagmiProvider config={wagmi}>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <App env={env} />
          </ThemeProvider>
        </QueryClientProvider>
      </WagmiProvider>
    </StrictMode>,
  );
}

let cfg: AppConfig | null = null;
try {
  cfg = loadConfig();
} catch (e) {
  fatal(e instanceof ConfigError ? e.message : 'the configuration could not be read');
}
if (cfg) start(cfg);
