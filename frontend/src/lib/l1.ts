// Ethereum side: token metadata, what the connected wallet still holds, and portal deposits
// (rollups-contracts 3.0.0-beta.1: the portal functions are spelled depositErc20Tokens, …).
import { parseAbi, type Address, type Hex } from 'viem';
import type { Config } from 'wagmi';
import { getBalance, readContract, waitForTransactionReceipt, writeContract } from 'wagmi/actions';
import type { Asset, Move } from './codec';
import type { AppConfig } from './config';

const erc20Abi = parseAbi([
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);
const erc721Abi = parseAbi([
  'function name() view returns (string)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function getApproved(uint256 tokenId) view returns (address)',
  'function isApprovedForAll(address owner, address operator) view returns (bool)',
  'function approve(address to, uint256 tokenId)',
  'function supportsInterface(bytes4 interfaceId) view returns (bool)',
]);
const erc1155Abi = parseAbi([
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function isApprovedForAll(address account, address operator) view returns (bool)',
  'function setApprovalForAll(address operator, bool approved)',
]);
const portalAbi = parseAbi([
  'function depositEther(address appContract, bytes execLayerData) payable',
  'function depositErc20Tokens(address token, address appContract, uint256 value, bytes execLayerData)',
  'function depositErc721Token(address token, address appContract, uint256 tokenId, bytes baseLayerData, bytes execLayerData)',
  'function depositSingleErc1155Token(address token, address appContract, uint256 tokenId, uint256 value, bytes baseLayerData, bytes execLayerData)',
  'function depositBatchErc1155Token(address token, address appContract, uint256[] tokenIds, uint256[] values, bytes baseLayerData, bytes execLayerData)',
]);

const ERC721_INTERFACE = '0x80ac58cd';
const ERC1155_INTERFACE = '0xd9b67a26';

export interface TokenMeta {
  name: string;
  symbol: string;
  decimals: number;
}

export interface CollectionMeta {
  kind: 'erc721' | 'erc1155';
  name: string;
}

export class L1 {
  constructor(
    private readonly wagmi: Config,
    private readonly cfg: AppConfig,
  ) {}

  private get chainId() {
    return this.cfg.chainId;
  }

  /** Throws when `token` does not answer as an ERC-20. */
  async tokenMeta(token: Address): Promise<TokenMeta> {
    const base = { address: token, abi: erc20Abi, chainId: this.chainId } as const;
    const [symbol, decimals] = await Promise.all([
      readContract(this.wagmi, { ...base, functionName: 'symbol' }),
      readContract(this.wagmi, { ...base, functionName: 'decimals' }),
    ]);
    const name = await readContract(this.wagmi, { ...base, functionName: 'name' }).catch(() => symbol);
    if (decimals > 36) throw new Error('unsupported token decimals');
    return { name: clean(name) || clean(symbol), symbol: clean(symbol), decimals };
  }

  /** null when the contract declares neither ERC-721 nor ERC-1155. */
  async collectionMeta(token: Address): Promise<CollectionMeta | null> {
    const base = { address: token, abi: erc721Abi, chainId: this.chainId } as const;
    const supports = (id: Hex) =>
      readContract(this.wagmi, { ...base, functionName: 'supportsInterface', args: [id] }).catch(() => false);
    const [is721, is1155] = await Promise.all([supports(ERC721_INTERFACE), supports(ERC1155_INTERFACE)]);
    if (!is721 && !is1155) return null;
    const name = await readContract(this.wagmi, { ...base, functionName: 'name' }).catch(() => '');
    return { kind: is721 ? 'erc721' : 'erc1155', name: clean(name) };
  }

  /** What `owner` holds on Ethereum, outside the app. */
  async walletBalance(owner: Address, asset: Asset): Promise<bigint> {
    switch (asset.kind) {
      case 'ether':
        return (await getBalance(this.wagmi, { address: owner, chainId: this.chainId })).value;
      case 'erc20':
        return readContract(this.wagmi, {
          address: asset.token,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [owner],
          chainId: this.chainId,
        });
      case 'erc721': {
        // ownerOf reverts for a token that does not exist
        const holder = await readContract(this.wagmi, {
          address: asset.token,
          abi: erc721Abi,
          functionName: 'ownerOf',
          args: [asset.id],
          chainId: this.chainId,
        }).catch(() => null);
        return holder?.toLowerCase() === owner.toLowerCase() ? 1n : 0n;
      }
      case 'erc1155':
        return readContract(this.wagmi, {
          address: asset.token,
          abi: erc1155Abi,
          functionName: 'balanceOf',
          args: [owner, asset.id],
          chainId: this.chainId,
        });
    }
  }

  private portal(move: Move): Address {
    const p = this.cfg.portals;
    return { ether: p.ether, erc20: p.erc20, erc721: p.erc721, erc1155: p.erc1155Single, erc1155Batch: p.erc1155Batch }[move.kind];
  }

  /** Whether the portal still needs the owner's approval to take what `move` deposits. */
  async approvalNeeded(owner: Address, move: Move): Promise<boolean> {
    const portal = this.portal(move);
    switch (move.kind) {
      case 'ether':
        return false;
      case 'erc20': {
        const allowance = await readContract(this.wagmi, {
          address: move.token,
          abi: erc20Abi,
          functionName: 'allowance',
          args: [owner, portal],
          chainId: this.chainId,
        });
        return allowance < move.amount;
      }
      case 'erc721': {
        const base = { address: move.token, abi: erc721Abi, chainId: this.chainId } as const;
        const [approved, all] = await Promise.all([
          readContract(this.wagmi, { ...base, functionName: 'getApproved', args: [move.id] }).catch(() => null),
          readContract(this.wagmi, { ...base, functionName: 'isApprovedForAll', args: [owner, portal] }).catch(() => false),
        ]);
        return !all && approved?.toLowerCase() !== portal.toLowerCase();
      }
      default:
        return !(await readContract(this.wagmi, {
          address: move.token,
          abi: erc1155Abi,
          functionName: 'isApprovedForAll',
          args: [owner, portal],
          chainId: this.chainId,
        }));
    }
  }

  /** Asks the wallet for the approval transaction; resolves with its hash once broadcast. */
  async sendApproval(move: Move): Promise<Hex> {
    const portal = this.portal(move);
    switch (move.kind) {
      case 'ether':
        throw new Error('Ether needs no approval');
      case 'erc20':
        // exactly the deposited amount: the portal is left with no standing allowance
        return writeContract(this.wagmi, {
          address: move.token,
          abi: erc20Abi,
          functionName: 'approve',
          args: [portal, move.amount],
          chainId: this.chainId,
        });
      case 'erc721':
        return writeContract(this.wagmi, {
          address: move.token,
          abi: erc721Abi,
          functionName: 'approve',
          args: [portal, move.id],
          chainId: this.chainId,
        });
      default:
        // ERC-1155 has no per-token approval
        return writeContract(this.wagmi, {
          address: move.token,
          abi: erc1155Abi,
          functionName: 'setApprovalForAll',
          args: [portal, true],
          chainId: this.chainId,
        });
    }
  }

  /** Asks the wallet for the deposit transaction; resolves with its hash once broadcast. */
  async sendDeposit(move: Move): Promise<Hex> {
    const app = this.cfg.app;
    const base = { address: this.portal(move), abi: portalAbi, chainId: this.chainId } as const;
    switch (move.kind) {
      case 'ether':
        return writeContract(this.wagmi, { ...base, functionName: 'depositEther', args: [app, '0x'], value: move.amount });
      case 'erc20':
        return writeContract(this.wagmi, { ...base, functionName: 'depositErc20Tokens', args: [move.token, app, move.amount, '0x'] });
      case 'erc721':
        return writeContract(this.wagmi, { ...base, functionName: 'depositErc721Token', args: [move.token, app, move.id, '0x', '0x'] });
      case 'erc1155':
        return writeContract(this.wagmi, {
          ...base,
          functionName: 'depositSingleErc1155Token',
          args: [move.token, app, move.id, move.amount, '0x', '0x'],
        });
      case 'erc1155Batch':
        return writeContract(this.wagmi, {
          ...base,
          functionName: 'depositBatchErc1155Token',
          args: [move.token, app, move.ids, move.amounts, '0x', '0x'],
        });
    }
  }

  /** Waits for the transaction to be mined; false when it reverted. */
  async mined(hash: Hex): Promise<boolean> {
    const receipt = await waitForTransactionReceipt(this.wagmi, { hash, chainId: this.chainId });
    return receipt.status === 'success';
  }
}

/** Token names and symbols come from arbitrary contracts: keep them short and printable. */
function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, 40);
}

/** Whether a wallet error is the user declining the request (EIP-1193 code 4001). */
export function isUserRejection(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 8; depth++) {
    const o = e as { code?: unknown; name?: unknown; cause?: unknown };
    if (o.code === 4001 || o.code === 'ACTION_REJECTED' || o.name === 'UserRejectedRequestError') return true;
    e = o.cause;
  }
  return false;
}
