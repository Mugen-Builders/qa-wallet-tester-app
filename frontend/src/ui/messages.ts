// The plain-language messages of the design, with the live fee in place of its sample figure.
import type { ErrKey } from '../app/ops';

export const ERR_KEYS: ErrKey[] = ['rejected', 'insufficient', 'noFee', 'feeRose', 'inProgress', 'busy', 'unavailable', 'stale', 'batchLarge', 'tooMuch', 'noEffect', 'unknownToken', 'walletFailed', 'wrongApp', 'refused'];

export const MAX_BATCH_ROWS = 10;

/** `fee` reads like "about 0.04 USDC", or "a small fee" while it is unknown. */
export function errorCopy(key: ErrKey, fee: string, feeTokenName: string): { title: string; body: string; info?: boolean } {
  switch (key) {
    case 'rejected':
      return { title: 'Signature rejected', body: 'You declined the request in your wallet. Nothing was sent — you can try again.' };
    case 'insufficient':
      return { title: 'Not enough balance', body: "You're trying to move more than you have." };
    case 'noFee':
      return { title: 'You need some fee token to send or withdraw', body: `Each send or withdrawal costs ${fee}. Deposit some ${feeTokenName} to continue.` };
    case 'feeRose':
      return { title: 'The fee went up', body: `The fee is now ${fee}. Check the new total and try again.` };
    case 'inProgress':
      return { title: 'Another action is still in progress', body: 'Your account can do one thing at a time. Wait for it to finish, then try again.' };
    case 'busy':
      return { title: 'Service busy, retrying…', body: "The app is handling a lot of requests. We'll keep trying — no need to do anything.", info: true };
    case 'unavailable':
      return { title: 'Service unavailable', body: "We can't reach the app right now. Your funds are safe. Try again in a few minutes." };
    case 'stale':
      return { title: 'Balances may be out of date', body: 'The live connection dropped. Showing the last balances we saw.' };
    case 'batchLarge':
      return { title: 'Batch too large', body: `A batch can hold up to ${MAX_BATCH_ROWS} rows. Split it into two actions.` };
    case 'tooMuch':
      return { title: 'Amount too large', body: "This token can't handle an amount that big. Enter a smaller amount." };
    case 'noEffect':
      return { title: 'Went through, but had no effect', body: 'The action was accepted but nothing moved — the app refused the transfer. The fee was still charged.' };
    case 'unknownToken':
      return { title: 'Unknown token address', body: "We couldn't find a token at this address. Check that you copied all of it." };
    case 'walletFailed':
      return { title: "Your wallet couldn't sign", body: 'The wallet returned an error instead of a signature. Nothing was sent — check the wallet and try again.' };
    case 'wrongApp':
      return { title: 'This page is set up for a different app', body: "The sequencer it reaches serves another application or network. Nothing was sent. Ask the operator to check the page's configuration." };
    case 'refused':
      return { title: 'The app refused the request', body: 'Nothing was sent and no fee was charged. Try again; if it keeps happening, report it with the details below.' };
  }
}
