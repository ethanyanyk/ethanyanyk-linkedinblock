import { verifyCode, base32Decode, SECRET_LENGTH } from './totp.js';

const ALARM_NAME = 'li-relock';
const UNLOCK_MINUTES = 10;

// The only writer of this state is this file. The popup asks through
// messages; content.js reads and listens for changes.
const DEFAULTS = {
  liEnabled: true,
  liBlockFeed: false,
  liUnlockUntil: 0,
  liTotpSecret: null,
};

const get = () => chrome.storage.local.get(DEFAULTS);
const set = obj => chrome.storage.local.set(obj);

// Brings the alarm and the stored unlock window in line with the clock.
// chrome.alarms, not setTimeout: the service worker is torn down when idle
// and a timer would die with it, leaving the feed open for good. Clearing
// liUnlockUntil is what re-locks open tabs: content.js sees the change.
async function reconcile() {
  const s = await get();
  const unlocked = s.liBlockFeed && Date.now() < s.liUnlockUntil;
  if (unlocked) {
    await chrome.alarms.create(ALARM_NAME, { when: s.liUnlockUntil });
  } else {
    await chrome.alarms.clear(ALARM_NAME);
    if (s.liUnlockUntil) {
      await set({ liUnlockUntil: 0 });
      s.liUnlockUntil = 0;
    }
  }
  return { ...s, unlocked };
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM_NAME) return reconcile();
});
chrome.runtime.onStartup.addListener(reconcile);
chrome.runtime.onInstalled.addListener(reconcile);

const isValidSecret = s => {
  if (typeof s !== 'string' || s.length !== SECRET_LENGTH) return false;
  try { base32Decode(s); return /^[A-Z2-7]+$/.test(s); } catch { return false; }
};

const fail = error => ({ ok: false, error });
const BAD_CODE = 'That code is not valid.';
const NO_SECRET = 'No authenticator set up yet.';

// Turning things ON is free. Every way OFF needs a current code.
const handlers = {
  async liStatus() {
    const s = await reconcile();
    return {
      ok: true,
      enabled: s.liEnabled,
      blockFeed: s.liBlockFeed,
      unlocked: s.unlocked,
      unlockUntil: s.liUnlockUntil,
      hasSecret: !!s.liTotpSecret,
    };
  },

  // With no authenticator there is nothing to check a code against, so
  // turning off is allowed: refusing would lock a fresh install on.
  async liSetEnabled(msg, s) {
    if (typeof msg.enabled !== 'boolean') return fail('Bad request.');
    if (!msg.enabled && s.liTotpSecret &&
        !(await verifyCode(s.liTotpSecret, msg.code || ''))) return fail(BAD_CODE);
    await set({ liEnabled: msg.enabled });
    return { ok: true };
  },

  // Also the "lock now" action while a 10-minute window is open.
  async liBlock(msg, s) {
    if (!s.liTotpSecret) return fail(NO_SECRET);
    await set({ liBlockFeed: true, liUnlockUntil: 0 });
    await reconcile();
    return { ok: true };
  },

  async liUnlock(msg, s) {
    if (!s.liTotpSecret) return fail(NO_SECRET);
    if (!(await verifyCode(s.liTotpSecret, msg.code || ''))) return fail(BAD_CODE);
    await set({ liUnlockUntil: Date.now() + UNLOCK_MINUTES * 60 * 1000 });
    await reconcile();
    return { ok: true };
  },

  async liUnblock(msg, s) {
    if (!s.liTotpSecret) return fail(NO_SECRET);
    if (!(await verifyCode(s.liTotpSecret, msg.code || ''))) return fail(BAD_CODE);
    await set({ liBlockFeed: false, liUnlockUntil: 0 });
    await reconcile();
    return { ok: true };
  },

  // Replacing a secret needs a code from the current one. Otherwise the
  // bypass is: swap in a secret you hold, then use it to turn things off.
  // The new secret must be proven too, so nothing can store one nobody holds.
  async liSaveSecret(msg, s) {
    if (s.liTotpSecret && !(await verifyCode(s.liTotpSecret, msg.currentCode || ''))) {
      return fail('Enter a current code from your existing authenticator.');
    }
    if (!isValidSecret(msg.secret) || !(await verifyCode(msg.secret, msg.code || ''))) {
      return fail("That code doesn't match the new key.");
    }
    await set({ liTotpSecret: msg.secret });
    return { ok: true };
  },
};

// One message at a time. Each handler reads state, awaits a code check, then
// writes; two overlapping ones could act on state the other just replaced.
let queue = Promise.resolve();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  queue = queue.then(async () => {
    const handler = msg && Object.hasOwn(handlers, msg.type) && handlers[msg.type];
    sendResponse(handler ? await handler(msg, await get()) : fail('Unknown message'));
  }).catch(err => {
    // Without a reply the popup would look like a button that does nothing.
    console.error('[LinkedIn Clean Feed] message handler failed', msg && msg.type, err);
    sendResponse(fail('Internal error: ' + ((err && err.message) || err)));
  });
  return true; // keep the channel open for the async reply
});
