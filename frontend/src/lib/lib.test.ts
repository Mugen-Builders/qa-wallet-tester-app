import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { stringToHex, type Address, type Hex } from 'viem';
import {
  accountId,
  assetKey,
  balanceQuery,
  decodeReport,
  encodeTransfer,
  encodeWithdraw,
  feeQuery,
  isNotFound,
  moveParts,
  nonceQuery,
  parseAccountId,
} from './codec';
import { configFromEnv, mergeEnv, parseEnvFile } from './config';
import { dayLabel, duration, formatAmount, parseAmount, parseWhole } from './format';
import { InspectClient, InspectError } from './inspect';
import {
  SequencerClient,
  TxError,
  USER_OP_TYPES,
  classifyTxError,
  fitsUserOp,
  pinnedDomain,
  sameDomain,
  submitUserOp,
  txBody,
  type SignedUserOp,
} from './sequencer';
import { AccountStore, emptyAccountData } from './store';
import vectors from './vectors.json';

const token = vectors.token as Address;
const to = vectors.to as Hex;

describe('ledger calldata equals cast calldata', () => {
  const c = vectors.calldata;
  it('withdrawals', () => {
    expect(encodeWithdraw({ kind: 'ether', amount: 5n })).toBe(c.withdrawEther);
    expect(encodeWithdraw({ kind: 'erc20', token, amount: 50000n })).toBe(c.withdrawErc20);
    expect(encodeWithdraw({ kind: 'erc721', token, id: 7n })).toBe(c.withdrawErc721);
    expect(encodeWithdraw({ kind: 'erc1155', token, id: 3n, amount: 12n })).toBe(c.withdrawErc1155);
    expect(encodeWithdraw({ kind: 'erc1155Batch', token, ids: [3n, 5n], amounts: [2n, 1n] })).toBe(c.withdrawBatch);
  });
  it('transfers', () => {
    expect(encodeTransfer({ kind: 'ether', amount: 10n ** 18n }, vectors.virtual as Hex)).toBe(c.transferEther);
    expect(encodeTransfer({ kind: 'erc20', token, amount: 100000n }, to)).toBe(c.transferErc20);
    expect(encodeTransfer({ kind: 'erc721', token, id: 7n }, to)).toBe(c.transferErc721);
    expect(encodeTransfer({ kind: 'erc1155', token, id: 3n, amount: 12n }, to)).toBe(c.transferErc1155);
    expect(encodeTransfer({ kind: 'erc1155Batch', token, ids: [3n, 5n], amounts: [2n, 1n] }, to)).toBe(c.transferBatch);
  });
  it('refuses malformed targets and batches', () => {
    expect(() => encodeTransfer({ kind: 'ether', amount: 1n }, '0x1234')).toThrow();
    expect(() => encodeWithdraw({ kind: 'erc1155Batch', token, ids: [1n], amounts: [] })).toThrow();
    expect(() => encodeWithdraw({ kind: 'erc1155Batch', token, ids: [], amounts: [] })).toThrow();
  });
  it('account ids', () => {
    expect(accountId('0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC')).toBe(to.toLowerCase());
    expect(parseAccountId(` ${vectors.virtual} `)).toBe(vectors.virtual);
    expect(parseAccountId('0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC')).toBeNull();
  });
  it('a batch that names an id twice moves that balance twice', () => {
    expect(moveParts({ kind: 'erc1155Batch', token, ids: [3n, 5n, 3n], amounts: [2n, 1n, 4n] })).toEqual([
      { asset: { kind: 'erc1155', token, id: 3n }, amount: 6n },
      { asset: { kind: 'erc1155', token, id: 5n }, amount: 1n },
    ]);
    expect(moveParts({ kind: 'erc721', token, id: 9n })[0]?.amount).toBe(1n);
    expect(assetKey({ kind: 'erc1155', token, id: 3n })).toBe(`erc1155:${token.toLowerCase()}:3`);
  });
});

describe('inspect queries and reports', () => {
  it('builds string-only params', () => {
    const me = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
    expect(JSON.parse(balanceQuery(me, { kind: 'ether' }))).toEqual({ method: 'ledger_getBalance', params: [me.toLowerCase()] });
    expect(JSON.parse(balanceQuery(me, { kind: 'erc20', token })).params).toEqual([me.toLowerCase(), token.toLowerCase()]);
    expect(JSON.parse(balanceQuery(me, { kind: 'erc1155', token, id: 255n })).params[2]).toBe('0xff');
    expect(JSON.parse(nonceQuery(me))).toEqual({ method: 'ledger_getNonce', params: [me.toLowerCase()] });
    expect(JSON.parse(feeQuery(1356))).toEqual({ method: 'qa_fee', params: [1356] });
  });
  it('decodes values and error reports', () => {
    expect(decodeReport(`0x${'00'.repeat(31)}2a`)).toEqual({ ok: true, value: 42n });
    const notFound = decodeReport(stringToHex('{"error":"retrieve account: Account not found","code":-1004}'));
    expect(notFound).toEqual({ ok: false, error: 'retrieve account: Account not found', code: -1004 });
    expect(isNotFound(notFound)).toBe(true);
    const other = decodeReport(stringToHex('{"error":"invalid json: x"}'));
    expect(isNotFound(other)).toBe(false);
    expect(decodeReport('0x70696e67').ok).toBe(false);
  });
});

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('inspect client', () => {
  const app = vectors.app as Address;
  const value = (n: bigint) => ({ status: 'Accepted', reports: [{ payload: `0x${n.toString(16).padStart(64, '0')}` }], processed_input_count: 9 });
  it('reads balances, with never-seen accounts as zero', async () => {
    const calls: string[] = [];
    const client = new InspectClient('http://inspect', app, async (url, init) => {
      calls.push(`${String(url)} ${String(init?.body)}`);
      return calls.length === 1
        ? answer(200, value(823448n))
        : answer(200, { reports: [{ payload: stringToHex('{"error":"retrieve account: Account not found","code":-1004}') }], processed_input_count: 9 });
    });
    expect(await client.balance(app, { kind: 'erc20', token })).toBe(823448n);
    expect(await client.balance(app, { kind: 'ether' })).toBe(0n);
    expect(calls[0]).toContain(`http://inspect/inspect/${app} {"method":"ledger_getBalance"`);
  });
  it('retries a catching-up follower, then reports it', async () => {
    let n = 0;
    const client = new InspectClient('http://inspect', app, async () => (++n < 3 ? answer(503, { error: 'x' }) : answer(200, value(1n))));
    expect((await client.nonce(app)).nonce).toBe(1);
    const down = new InspectClient('http://inspect', app, async () => answer(503, { error: 'x' }));
    await expect(down.nonce(app)).rejects.toMatchObject({ kind: 'syncing' });
    const dead = new InspectClient('http://inspect', app, async () => {
      throw new TypeError('fetch failed');
    });
    await expect(dead.nonce(app)).rejects.toBeInstanceOf(InspectError);
  });
  it('does not turn a real error into a balance', async () => {
    const client = new InspectClient('http://inspect', app, async () =>
      answer(200, { reports: [{ payload: stringToHex('{"error":"invalid json: bad"}') }], processed_input_count: 1 }),
    );
    await expect(client.balance(app, { kind: 'ether' })).rejects.toMatchObject({ kind: 'unexpected' });
    const malformed = new InspectClient('http://inspect', app, async () => answer(200, { reports: [{ payload: 'zz' }], processed_input_count: 1 }));
    await expect(malformed.balance(app, { kind: 'ether' })).rejects.toMatchObject({ kind: 'unexpected' });
  });
  it('caches fee conversions and keeps at most four requests open', async () => {
    let open = 0;
    let peak = 0;
    let calls = 0;
    const client = new InspectClient('http://inspect', app, async () => {
      calls++;
      peak = Math.max(peak, ++open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return answer(200, value(38276n));
    });
    await Promise.all(Array.from({ length: 12 }, (_, i) => client.balance(app, { kind: 'erc1155', token, id: BigInt(i) })));
    expect(peak).toBe(4);
    calls = 0;
    expect(await client.feeLinear(1356)).toBe(38276n);
    expect(await client.feeLinear(1356)).toBe(38276n);
    expect(calls).toBe(1);
  });
});

describe('user ops', () => {
  const cfg = { chainId: 31337, app: vectors.app as Address };
  const op = vectors.userOp;
  it('signs exactly what cast signs', async () => {
    const account = privateKeyToAccount(vectors.privateKey as Hex);
    const signature = await account.signTypedData({
      domain: pinnedDomain(cfg),
      types: USER_OP_TYPES,
      primaryType: 'UserOp',
      message: { nonce: op.nonce, max_fee: op.max_fee, data: op.data as Hex },
    });
    expect(signature).toBe(op.signature);
  });
  it('compares domains strictly', () => {
    const d = pinnedDomain(cfg);
    expect(sameDomain(d, { ...d, verifyingContract: d.verifyingContract.toLowerCase() as Address })).toBe(true);
    expect(sameDomain(d, { ...d, chainId: 1 })).toBe(false);
    expect(sameDomain(d, { ...d, verifyingContract: token })).toBe(false);
    expect(sameDomain(d, { ...d, name: 'Other' })).toBe(false);
  });
  it('maps sequencer refusals', () => {
    expect(classifyTxError(422, 'EXECUTION_REJECTED', 'bad nonce: expected 7, got 6')).toMatchObject({ kind: 'badNonce', expectedNonce: 7 });
    expect(classifyTxError(422, 'EXECUTION_REJECTED', 'max fee 10 below base fee 1356').kind).toBe('feeRose');
    expect(classifyTxError(422, 'EXECUTION_REJECTED', 'insufficient balance for fee: required 38276, available 0').kind).toBe('noFee');
    expect(classifyTxError(422, 'EXECUTION_REJECTED', 'something else').kind).toBe('rejected');
    expect(classifyTxError(429, 'OVERLOADED', 'queue full').kind).toBe('busy');
    expect(classifyTxError(503, 'UNAVAILABLE', '').kind).toBe('unavailable');
    expect(classifyTxError(413, 'PAYLOAD_TOO_LARGE', '').kind).toBe('tooLarge');
    expect(classifyTxError(400, 'INVALID_SIGNATURE', 'sender mismatch').kind).toBe('invalid');
    expect(classifyTxError(500, '', '').kind).toBe('unavailable');
  });
  it('refuses an op over the request limits before sending it', () => {
    const signed = (bytes: number): SignedUserOp => ({
      message: { nonce: 0, max_fee: 1, data: `0x${'ab'.repeat(bytes)}` },
      signature: `0x${'11'.repeat(65)}`,
      sender: token,
    });
    expect(() => txBody(signed(1800))).not.toThrow();
    expect(() => txBody(signed(2000))).toThrow(TxError);
    expect(fitsUserOp(`0x${'ab'.repeat(1800)}`)).toBe(true);
    expect(fitsUserOp(`0x${'ab'.repeat(1950)}`)).toBe(false);
    // a 10-row batch transfer, the most the form allows, fits with room to spare
    const rows = Array.from({ length: 10 }, (_, i) => BigInt(i));
    expect(fitsUserOp(encodeTransfer({ kind: 'erc1155Batch', token, ids: rows, amounts: rows }, to))).toBe(true);
  });

  const signed: SignedUserOp = { message: { nonce: 6, max_fee: 1409, data: '0x42' }, signature: `0x${'11'.repeat(65)}`, sender: token };
  const run = async (answers: (() => Response)[]) => {
    const bodies: string[] = [];
    const retries: string[] = [];
    const client = new SequencerClient('http://seq', async (_url, init) => {
      bodies.push(String(init?.body));
      const next = answers.shift();
      if (!next) throw new Error('unexpected request');
      return next();
    });
    const result = await submitUserOp(client, signed, { onRetry: (r) => retries.push(r), sleep: async () => {} }).then(
      () => 'accepted',
      (e: TxError) => e.kind,
    );
    return { result, bodies, retries };
  };
  const ok = () => answer(200, { ok: true, sender: token, nonce: 6 });
  const refused = (status: number, message: string) => () => answer(status, { ok: false, code: 'X', message });
  const silent = () => {
    throw new TypeError('fetch failed');
  };

  it('resubmits the same signed op after silence or a full queue', async () => {
    const r = await run([silent, refused(429, 'queue full'), ok]);
    expect(r.result).toBe('accepted');
    expect(r.retries).toEqual(['noAnswer', 'busy']);
    expect(new Set(r.bodies).size).toBe(1);
    expect(JSON.parse(r.bodies[0] ?? '')).toEqual(signed);
  });
  it('treats "nonce already one ahead" after silence as the first attempt having landed', async () => {
    expect((await run([silent, refused(422, 'bad nonce: expected 7, got 6')])).result).toBe('accepted');
  });
  it('does not when the first answer was a definite refusal, or the nonce is elsewhere', async () => {
    expect((await run([refused(422, 'bad nonce: expected 7, got 6')])).result).toBe('badNonce');
    expect((await run([refused(503, 'shutting down'), refused(422, 'bad nonce: expected 7, got 6')])).result).toBe('badNonce');
    expect((await run([silent, refused(422, 'bad nonce: expected 9, got 6')])).result).toBe('badNonce');
  });
  it('gives up after the retries and never retries a definite refusal', async () => {
    expect((await run([silent, silent, silent, silent, silent])).result).toBe('noAnswer');
    const fee = await run([refused(422, 'max fee 1 below base fee 2')]);
    expect([fee.result, fee.bodies.length]).toEqual(['feeRose', 1]);
  });
  it('reads fee, nonce and domain, retrying a closed frame', async () => {
    const queue = [() => answer(503, { ok: false, code: 'UNAVAILABLE', message: 'no open frame' }), () => answer(200, { fee: 1356, recommended_fee: 1356, suggested_max_fee: 1409 })];
    const client = new SequencerClient('http://seq', async () => (queue.shift() ?? ok)());
    expect(await client.fee()).toEqual({ fee: 1356, suggestedMaxFee: 1409 });
    const n = new SequencerClient('http://seq', async () => answer(200, { sender: token, next_nonce: 4294967295 }));
    await expect(n.nonce(token)).rejects.toMatchObject({ kind: 'rejected' });
    const d = new SequencerClient('http://seq', async () => answer(200, { name: 'CartesiAppSequencer', version: '1', chainId: 31337, verifyingContract: vectors.app }));
    expect(sameDomain(await d.domain(), pinnedDomain(cfg))).toBe(true);
    const bad = new SequencerClient('http://seq', async () => answer(200, { name: 'x' }));
    await expect(bad.domain()).rejects.toBeInstanceOf(TxError);
  });
});

describe('amounts', () => {
  it('formats without rounding up', () => {
    expect(formatAmount(1250000000n, 6)).toBe('1,250.00');
    expect(formatAmount(823448n, 6)).toBe('0.823448');
    expect(formatAmount(38276n, 6)).toBe('0.038276');
    expect(formatAmount(750000000000000000n, 18)).toBe('0.75');
    expect(formatAmount(1999999999999999999n, 18)).toBe('1.999999');
    expect(formatAmount(1n, 18)).toBe('0.000000000000000001');
    expect(formatAmount(0n, 6)).toBe('0.00');
    expect(formatAmount(12n, 0)).toBe('12');
    expect(formatAmount(1234567n, 0)).toBe('1,234,567');
  });
  it('parses what a person types and nothing else', () => {
    expect(parseAmount('1,250.5', 6)).toBe(1250500000n);
    expect(parseAmount(' .5 ', 6)).toBe(500000n);
    expect(parseAmount('3.', 6)).toBe(3000000n);
    expect(parseAmount('0.0000001', 6)).toBeNull();
    for (const bad of ['', '.', 'abc', '1e5', '-1', '1.2.3', '0x10', '1 000']) expect(parseAmount(bad, 6)).toBeNull();
    expect(parseWhole('12')).toBe(12n);
    expect(parseWhole('1.5')).toBeNull();
    expect(parseWhole('9'.repeat(78))).toBeNull();
    expect(parseWhole(((1n << 256n) - 1n).toString())).toBe((1n << 256n) - 1n);
  });
  it('labels time', () => {
    expect(duration(125_000)).toBe('2:05');
    const now = new Date(2026, 11, 4, 12).getTime();
    expect(dayLabel(now - 3_600_000, now)).toBe('Today');
    expect(dayLabel(now - 86_400_000, now)).toBe('Yesterday');
    expect(dayLabel(new Date(2026, 10, 30, 9).getTime(), now)).toBe('Nov 30');
  });
});

describe('config', () => {
  const good = {
    VITE_CHAIN_ID: '31337',
    VITE_RPC_URL: 'http://127.0.0.1:8545',
    VITE_SEQUENCER_URL: 'http://127.0.0.1:3000/',
    VITE_INSPECT_URL: 'http://127.0.0.1:3002',
    VITE_NODE_URL: '',
    VITE_APP_ADDRESS: vectors.app.toLowerCase(),
    VITE_INPUT_BOX_ADDRESS: token,
    VITE_BATCH_SUBMITTER_ADDRESS: token,
    VITE_FEE_TOKEN_ADDRESS: token,
    VITE_ETHER_PORTAL_ADDRESS: token,
    VITE_ERC20_PORTAL_ADDRESS: token,
    VITE_ERC721_PORTAL_ADDRESS: token,
    VITE_ERC1155_SINGLE_PORTAL_ADDRESS: token,
    VITE_ERC1155_BATCH_PORTAL_ADDRESS: token,
    VITE_ERC721_COLLECTIONS: ` ${token} , ${token.toLowerCase()},`,
  };
  it('normalises a good environment', () => {
    const c = configFromEnv(good);
    expect(c.app).toBe(vectors.app);
    expect(c.sequencerUrl).toBe('http://127.0.0.1:3000');
    expect(c.nodeUrl).toBeNull();
    expect(c.tokens).toEqual([{ kind: 'erc20', address: token }]);
    expect(c.collections).toEqual([{ kind: 'erc721', address: token }]);
    expect(c.chainName).toBe('Anvil');
    expect(c.chain.id).toBe(31337);
    expect(c.chain.rpcUrls.default.http).toEqual(['http://127.0.0.1:8545']);
    const more = configFromEnv({ ...good, VITE_NODE_URL: 'https://node.example/rpc/', VITE_CHAIN_NAME: 'Sepolia', VITE_ERC20_TOKENS: `${vectors.app},${token}`, VITE_ERC1155_COLLECTIONS: vectors.app });
    expect(more.nodeUrl).toBe('https://node.example/rpc');
    expect(more.chainName).toBe('Sepolia');
    expect(more.tokens.map((t) => t.address)).toEqual([token, vectors.app]);
    expect(more.collections[1]).toEqual({ kind: 'erc1155', address: vectors.app });
  });
  it('falls back to the default endpoint of a chain viem knows', () => {
    const { VITE_RPC_URL: _unused, ...noRpc } = good;
    const sepolia = configFromEnv({ ...noRpc, VITE_CHAIN_ID: '11155111' });
    expect(sepolia.chainName).toBe('Sepolia');
    expect(sepolia.rpcUrl).toMatch(/^https:\/\//);
    expect(sepolia.chain.rpcUrls.default.http).toEqual([sepolia.rpcUrl]);
    expect(sepolia.chain.blockExplorers?.default.url).toContain('etherscan');
    // an explicit endpoint and name win, on a known chain too
    const own = configFromEnv({ ...noRpc, VITE_CHAIN_ID: '11155111', VITE_RPC_URL: 'https://rpc.example/x/', VITE_CHAIN_NAME: 'Mine' });
    expect(own.rpcUrl).toBe('https://rpc.example/x');
    expect(own.chain.rpcUrls.default.http).toEqual(['https://rpc.example/x']);
    expect(own.chain.name).toBe('Mine');
    // a chain viem does not know needs the endpoint
    expect(() => configFromEnv({ ...noRpc, VITE_CHAIN_ID: '987654321' })).toThrow('VITE_RPC_URL');
    const custom = configFromEnv({ ...good, VITE_CHAIN_ID: '987654321' });
    expect(custom.chainName).toBe('Chain 987654321');
    expect(custom.chain.nativeCurrency.symbol).toBe('ETH');
  });
  it('refuses a bad one and names the variable', () => {
    for (const [name, value] of [
      ['VITE_APP_ADDRESS', '0x1234'],
      ['VITE_APP_ADDRESS', undefined],
      ['VITE_CHAIN_ID', String(2 ** 53)],
      ['VITE_CHAIN_ID', '0x7a69'],
      ['VITE_CHAIN_ID', ''],
      ['VITE_SEQUENCER_URL', 'ftp://x'],
      ['VITE_INSPECT_URL', 'javascript:alert(1)'],
      ['VITE_NODE_URL', 'not a url'],
      ['VITE_RPC_URL', 'ws://x'],
      ['VITE_ERC721_PORTAL_ADDRESS', undefined],
      ['VITE_ERC20_TOKENS', `${token},nope`],
    ] as const) {
      expect(() => configFromEnv({ ...good, [name]: value }), `${name}=${value}`).toThrow(name);
    }
  });
  it('lets the values read at start override the built ones', () => {
    const built = { ...good, VITE_CHAIN_NAME: 'Built', MODE: 'production' };
    const merged = mergeEnv(built, { VITE_CHAIN_ID: '11155111', VITE_CHAIN_NAME: '  ', VITE_NODE_URL: '', MODE: 'x', OTHER: 'y' });
    expect(merged).toEqual({ ...built, VITE_CHAIN_ID: '11155111' });
    expect(configFromEnv(merged).chainId).toBe(11155111);
    expect(built.VITE_CHAIN_ID).toBe('31337');
    expect(mergeEnv(built, {})).toEqual(built);
    // a page built without any value is configured entirely at start
    const file = Object.entries(good).map(([k, v]) => `${k}=${v}`).join('\n');
    expect(configFromEnv(mergeEnv({ MODE: 'production' }, parseEnvFile(file))).app).toBe(vectors.app);
  });
  it('reads an env file', () => {
    const text = [
      '# a comment',
      '',
      'VITE_CHAIN_ID=31337',
      'VITE_CHAIN_NAME="Anvil devnet"  # quoted',
      "export VITE_RPC_URL='http://127.0.0.1:8545'",
      'VITE_SEQUENCER_URL = http://127.0.0.1:3000 # bare, with a comment',
      'VITE_INSPECT_URL=http://host/path#fragment\r',
      'VITE_NODE_URL=',
      'VITE_OTHER=Chain of two words',
      'PATH=/usr/bin',
      'vite_lower=1',
      '<!doctype html><script>VITE_X=1</script>',
    ].join('\n');
    expect(parseEnvFile(text)).toEqual({
      VITE_CHAIN_ID: '31337',
      VITE_CHAIN_NAME: 'Anvil devnet',
      VITE_RPC_URL: 'http://127.0.0.1:8545',
      VITE_SEQUENCER_URL: 'http://127.0.0.1:3000',
      VITE_INSPECT_URL: 'http://host/path#fragment',
      VITE_NODE_URL: '',
      VITE_OTHER: 'Chain of two words',
    });
    expect(parseEnvFile('<!doctype html>\n<html><body>VITE_CHAIN_ID=1</body></html>')).toEqual({});
  });
});

describe('account store', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };
  it('keeps accounts, apps and networks apart and survives a reload', () => {
    const storage = memory();
    const a = new AccountStore(31337, vectors.app as Address, token, storage);
    a.update(() => ({ tokens: [token] }));
    expect(new AccountStore(31337, vectors.app as Address, token, storage).get().tokens).toEqual([token]);
    expect(new AccountStore(1, vectors.app as Address, token, storage).get()).toEqual(emptyAccountData());
    expect(new AccountStore(31337, token, token, storage).get()).toEqual(emptyAccountData());
    expect(new AccountStore(31337, vectors.app as Address, vectors.app as Address, storage).get()).toEqual(emptyAccountData());
  });
  it('starts clean from corrupt or foreign data and works without storage', () => {
    const storage = memory();
    const key = new AccountStore(31337, vectors.app as Address, token, storage).key;
    storage.setItem(key, '{not json');
    expect(new AccountStore(31337, vectors.app as Address, token, storage).get()).toEqual(emptyAccountData());
    storage.setItem(key, JSON.stringify({ tokens: 'x', acts: [null, 3, { id: 'a' }], track: 7 }));
    const s = new AccountStore(31337, vectors.app as Address, token, storage);
    expect([s.get().tokens, s.get().acts.length, s.get().track]).toEqual([[], 1, null]);
    const none = new AccountStore(31337, vectors.app as Address, token, null);
    let seen = 0;
    none.subscribe(() => seen++);
    none.update(() => ({ hidden: ['ether'] }));
    expect([none.get().hidden, seen]).toEqual([['ether'], 1]);
  });
});
