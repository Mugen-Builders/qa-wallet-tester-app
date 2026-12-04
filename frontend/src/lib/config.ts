// The deployment the page talks to, read from VITE_* environment variables: Vite takes them from
// the process environment and from .env files (.env, .env.local, .env.<mode>) when `npm run dev`
// or `npm run build` runs, so they are fixed in the built page. .env.example lists them;
// scripts/dev-stack.sh writes .env.local for the local devnet.
import { getAddress, isAddress, type Address } from 'viem';

export interface AppConfig {
  chainId: number;
  chainName: string;
  rpcUrl: string;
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
  return {
    chainId,
    chainName: read(env, 'VITE_CHAIN_NAME') ?? `Chain ${chainId}`,
    rpcUrl: url('VITE_RPC_URL'),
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

/** The configuration this page was built (or is being served by `npm run dev`) with. */
export function loadConfig(): AppConfig {
  return configFromEnv(import.meta.env);
}
