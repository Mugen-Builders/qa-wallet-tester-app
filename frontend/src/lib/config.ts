// The deployment the page talks to, read from VITE_* variables. Two sources, the second wins:
//   - build time: Vite takes them from the process environment and from .env files (.env,
//     .env.local, .env.<mode>) when `npm run dev` or `npm run build` runs, and fixes them in the page;
//   - start time: the page fetches config.env from where it is served, a plain KEY=VALUE file
//     that the server of a released build provides, so one build serves any deployment.
// .env.example lists the variables; scripts/dev-stack.sh writes .env.local for the local devnet.
import { defineChain, getAddress, isAddress, type Address, type Chain } from 'viem';
import * as viemChains from 'viem/chains';

export interface AppConfig {
  chainId: number;
  chainName: string;
  /** Where the page reads Ethereum: VITE_RPC_URL, or the default endpoint viem has for the chain. */
  rpcUrl: string;
  /** viem's definition of the chain when it has one, with the name and endpoint above. */
  chain: Chain;
  /** The sequencer's public listener: POST /tx, GET /fee, /nonce, /domain. */
  sequencerUrl: string;
  /** qa-wallet-inspect, started with --cors-origins for this page's origin. */
  inspectUrl: string;
  /** Rollups node (outputs and proofs). null: withdrawals cannot be claimed from the page. */
  nodeUrl: string | null;
  app: Address;
  inputBox: Address;
  /** Its L1 inputs are parsed as batches: it must never be used as a wallet user. */
  batchSubmitter: Address;
  /** The accounts-drive token: user ops pay their fee in it and its balances are uint96. */
  feeToken: Address;
  portals: { ether: Address; erc20: Address; erc721: Address; erc1155Single: Address; erc1155Batch: Address };
  tokens: { kind: 'erc20'; address: Address }[];
  collections: { kind: 'erc721' | 'erc1155'; address: Address }[];
}

export class ConfigError extends Error {}

export type Env = Record<string, unknown>;

function fail(name: string, what: string): never {
  throw new ConfigError(`${name} ${what}`);
}

/** The variable's value, trimmed; undefined when unset or empty. */
function read(env: Env, name: string): string | undefined {
  const v = env[name];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

function required(env: Env, name: string): string {
  return read(env, name) ?? fail(name, 'is not set');
}

function toAddress(v: string, name: string): Address {
  if (!isAddress(v, { strict: false })) fail(name, 'must be an address');
  return getAddress(v);
}

function toUrl(v: string, name: string): string {
  let parsed: URL;
  try {
    parsed = new URL(v);
  } catch {
    fail(name, 'must be a URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') fail(name, 'must be http(s)');
  return v.replace(/\/+$/, '');
}

/** A comma-separated list of addresses; unset is an empty list. */
function addresses(env: Env, name: string): Address[] {
  const seen = new Set<string>();
  return (read(env, name) ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => toAddress(part, name))
    .filter((a) => !seen.has(a) && !!seen.add(a));
}

/** viem's own definition of a chain (currency, explorers, default RPC), if it has one. */
export function knownChain(chainId: number): Chain | undefined {
  // several definitions can share an id (31337: Anvil, Foundry, Hardhat): the first one is as good
  return (Object.values(viemChains) as unknown[]).find(
    (c): c is Chain => typeof c === 'object' && c !== null && (c as Chain).id === chainId && !!(c as Chain).rpcUrls?.default?.http?.[0],
  );
}

export function configFromEnv(env: Env): AppConfig {
  const address = (name: string) => toAddress(required(env, name), name);
  const url = (name: string) => toUrl(required(env, name), name);
  const chainText = required(env, 'VITE_CHAIN_ID');
  const chainId = Number(chainText);
  // EIP-712 chainId travels as a JSON number through the wallet: keep it exactly representable
  if (!/^[1-9]\d*$/.test(chainText) || !Number.isSafeInteger(chainId)) fail('VITE_CHAIN_ID', 'must be a positive integer');
  const feeToken = address('VITE_FEE_TOKEN_ADDRESS');
  const tokens = addresses(env, 'VITE_ERC20_TOKENS').filter((a) => a !== feeToken);
  const node = read(env, 'VITE_NODE_URL');
  const known = knownChain(chainId);
  const chainName = read(env, 'VITE_CHAIN_NAME') ?? known?.name ?? `Chain ${chainId}`;
  const rpcOverride = read(env, 'VITE_RPC_URL');
  const rpcUrl =
    rpcOverride !== undefined
      ? toUrl(rpcOverride, 'VITE_RPC_URL')
      : (known?.rpcUrls.default.http[0] ?? fail('VITE_RPC_URL', `is not set, and chain ${chainId} has no default endpoint`));
  const rpcUrls = { default: { http: [rpcUrl] } };
  const chain = known
    ? { ...known, name: chainName, rpcUrls }
    : defineChain({ id: chainId, name: chainName, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls });
  return {
    chainId,
    chainName,
    rpcUrl,
    chain,
    sequencerUrl: url('VITE_SEQUENCER_URL'),
    inspectUrl: url('VITE_INSPECT_URL'),
    nodeUrl: node === undefined ? null : toUrl(node, 'VITE_NODE_URL'),
    app: address('VITE_APP_ADDRESS'),
    inputBox: address('VITE_INPUT_BOX_ADDRESS'),
    batchSubmitter: address('VITE_BATCH_SUBMITTER_ADDRESS'),
    feeToken,
    portals: {
      ether: address('VITE_ETHER_PORTAL_ADDRESS'),
      erc20: address('VITE_ERC20_PORTAL_ADDRESS'),
      erc721: address('VITE_ERC721_PORTAL_ADDRESS'),
      erc1155Single: address('VITE_ERC1155_SINGLE_PORTAL_ADDRESS'),
      erc1155Batch: address('VITE_ERC1155_BATCH_PORTAL_ADDRESS'),
    },
    tokens: [feeToken, ...tokens].map((a) => ({ kind: 'erc20' as const, address: a })),
    collections: [
      ...addresses(env, 'VITE_ERC721_COLLECTIONS').map((a) => ({ kind: 'erc721' as const, address: a })),
      ...addresses(env, 'VITE_ERC1155_COLLECTIONS').map((a) => ({ kind: 'erc1155' as const, address: a })),
    ],
  };
}

/**
 * The VITE_* assignments of an env file: `NAME=value` lines, optionally after `export`, the value
 * bare or in single or double quotes; a bare value ends at " #". Anything else is skipped, so a
 * server that answers a missing file with its HTML page yields nothing.
 */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?(VITE_[A-Za-z0-9_]+)\s*=(.*)$/.exec(raw);
    if (!m) continue;
    const name = m[1] as string;
    const rest = (m[2] as string).trim();
    const quoted = /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(rest);
    out[name] = quoted ? (quoted[2] as string) : rest.replace(/\s+#.*$/, '').trim();
  }
  return out;
}

/** Build-time values overlaid with the ones read at start; an empty value overrides nothing. */
export function mergeEnv(built: Env, runtime: Record<string, string>): Env {
  const merged: Env = { ...built };
  for (const [name, value] of Object.entries(runtime)) {
    if (name.startsWith('VITE_') && value.trim() !== '') merged[name] = value;
  }
  return merged;
}

/** config.env next to the page; absent or unreadable: no values. */
async function fetchEnvFile(): Promise<Record<string, string>> {
  try {
    const res = await fetch(new URL('config.env', document.baseURI), { cache: 'no-store' });
    return res.ok ? parseEnvFile(await res.text()) : {};
  } catch {
    return {};
  }
}

/** The configuration of this page: what it was built with, overridden by config.env. */
export async function loadConfig(): Promise<AppConfig> {
  return configFromEnv(mergeEnv(import.meta.env, await fetchEnvFile()));
}
