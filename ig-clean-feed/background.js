import { verifyCode, base32Decode, SECRET_LENGTH } from './totp.js';

// Rule IDs for declarativeNetRequest. Fixed so they can be replaced idempotently.
const BLOCK_RULE_ID = 1;
const ALARM_NAME = 'cf-relock';
const LI_ALARM_NAME = 'li-relock';

// Matches what the previous build settled on after trying an hour first.
export const UNLOCK_MINUTES = 10;

// This file is the only writer of this state. The unprefixed keys predate
// LinkedIn support; renaming them would lose an existing install's secret and
// settings. `totpSecret` is shared by both sites.
const DEFAULTS = {
  blockEnabled: false,
  totpSecret: null,
  unlockUntil: 0,
  liEnabled: true,
  liBlockFeed: false,
  liUnlockUntil: 0,
};

function get(keys = DEFAULTS) {
  return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}

function set(obj) {
  return new Promise(resolve => chrome.storage.local.set(obj, resolve));
}

/* ---------- Instagram: the block itself ---------- */

// declarativeNetRequest redirects the navigation before Instagram's page is
// ever requested. A content script can't do this job: it runs after the
// document starts loading, so the feed flashes before anything hides it, and
// it can't stop the request at all.
async function applyBlockRule() {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [BLOCK_RULE_ID],
    addRules: [{
      id: BLOCK_RULE_ID,
      priority: 1,
      action: {
        type: 'redirect',
        redirect: { extensionPath: '/blocked.html' },
      },
      condition: {
        // Covers instagram.com and every subdomain.
        requestDomains: ['instagram.com'],
        resourceTypes: ['main_frame'],
      },
    }],
  });
}

async function removeBlockRule() {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [BLOCK_RULE_ID],
    addRules: [],
  });
}

// Turning the block on has to also evict tabs that are already sitting on
// Instagram, otherwise the obvious bypass is to simply not navigate again.
async function evictOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ['*://*.instagram.com/*'] });
  const target = chrome.runtime.getURL('/blocked.html');
  await Promise.all(tabs.map(t =>
    chrome.tabs.update(t.id, { url: target }).catch(() => {})
  ));
}

/* ---------- Instagram: state transitions ---------- */

// Reconciles the actual DNR rule with what storage says it should be. Every
// entry point calls this rather than toggling rules directly, so the rule can
// never drift out of sync with the stored state.
async function reconcile() {
  const { blockEnabled, unlockUntil } = await get();
  const unlocked = Date.now() < (unlockUntil || 0);

  if (blockEnabled && !unlocked) {
    await applyBlockRule();
    await chrome.alarms.clear(ALARM_NAME);
  } else {
    await removeBlockRule();
    if (blockEnabled && unlocked) {
      // Re-lock when the window expires. chrome.alarms, not setTimeout: the
      // MV3 service worker is torn down when idle and a timer would die
      // with it, leaving the block permanently open.
      chrome.alarms.create(ALARM_NAME, { when: unlockUntil });
    }
  }
  return { blockEnabled, unlocked, unlockUntil };
}

chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === LI_ALARM_NAME) return void await reconcileLinkedIn();
  if (alarm.name !== ALARM_NAME) return;
  const state = await reconcile();
  if (state.blockEnabled && !state.unlocked) await evictOpenTabs();
});

chrome.runtime.onStartup.addListener(reconcile);
chrome.runtime.onInstalled.addListener(reconcile);

/* ---------- LinkedIn: state transitions ---------- */

// LinkedIn's block hides the feed inside the page, so there is no network
// rule: linkedin.js reads this state and listens for changes. Clearing
// liUnlockUntil is what re-locks open tabs.
async function reconcileLinkedIn() {
  const s = await get();
  const unlocked = s.liBlockFeed && Date.now() < s.liUnlockUntil;
  if (unlocked) {
    await chrome.alarms.create(LI_ALARM_NAME, { when: s.liUnlockUntil });
  } else {
    await chrome.alarms.clear(LI_ALARM_NAME);
    if (s.liUnlockUntil) {
      await set({ liUnlockUntil: 0 });
      s.liUnlockUntil = 0;
    }
  }
  return { ...s, unlocked };
}

chrome.runtime.onStartup.addListener(reconcileLinkedIn);
chrome.runtime.onInstalled.addListener(reconcileLinkedIn);

/* ---------- Instagram: the feed filter's on/off switch ---------- */

// `enabled` used to live in storage.sync and the popup wrote it directly, so
// nothing stood between the switch and turning the filter off. It now lives
// in storage.local next to the block state, and only the 'setEnabled'
// message below changes it.
//
// Migration is lazy rather than tied to onInstalled, so it can't be missed:
// the first read copies the old sync value across (default on), then
// removes the sync key so there is one source of truth. An install that had
// the filter off stays off; one that had it on stays on.
async function getEnabled() {
  // A string key, not { enabled: undefined }: Chrome serializes an object of
  // defaults first, drops the undefined key, and so never reads the value.
  // That made every status call "re-migrate" and turn the filter back on.
  const { enabled } = await get('enabled');
  if (typeof enabled === 'boolean') return enabled;
  const old = await new Promise(resolve =>
    chrome.storage.sync.get({ enabled: true }, resolve));
  const value = old.enabled !== false;
  await set({ enabled: value });
  await new Promise(resolve => chrome.storage.sync.remove('enabled', resolve));
  return value;
}

chrome.runtime.onStartup.addListener(getEnabled);
chrome.runtime.onInstalled.addListener(getEnabled);

const isValidSecret = s => {
  if (typeof s !== 'string' || s.length !== SECRET_LENGTH) return false;
  try { base32Decode(s); return /^[A-Z2-7]+$/.test(s); } catch { return false; }
};

/* ---------- message API ---------- */

// One message at a time. A handler reads state, awaits a code check, then
// writes; two overlapping ones could act on a secret the other just replaced.
let queue = Promise.resolve();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  queue = queue.then(async () => {
    const state = await get();

    switch (msg.type) {
      case 'status': {
        const s = await reconcile();
        sendResponse({
          ok: true,
          blockEnabled: s.blockEnabled,
          unlocked: s.unlocked,
          unlockUntil: s.unlockUntil || 0,
          hasSecret: !!state.totpSecret,
          enabled: await getEnabled(),
        });
        return;
      }

      // Turning the filter ON is free; turning it OFF needs a current code,
      // the same friction-on-the-way-out rule as the block.
      //
      // With no authenticator set up there is nothing to check a code
      // against, so turning off is allowed: refusing would mean a fresh
      // install could never be switched off from the popup. A secret is only
      // ever stored after a code from it has been verified, so the
      // requirement only applies to someone who has proved they hold the
      // authenticator. Lose it and the way out is the same as for the
      // block: disable or remove the extension at chrome://extensions.
      case 'setEnabled': {
        if (msg.enabled === true) {
          await set({ enabled: true });
          sendResponse({ ok: true, enabled: true });
          return;
        }
        if (msg.enabled !== false) {
          sendResponse({ ok: false, error: 'Bad request.' });
          return;
        }
        if (state.totpSecret) {
          const valid = await verifyCode(state.totpSecret, msg.code || '');
          if (!valid) {
            sendResponse({ ok: false, error: 'That code is not valid.', enabled: await getEnabled() });
            return;
          }
        }
        await set({ enabled: false });
        sendResponse({ ok: true, enabled: false });
        return;
      }

      // Turning the block ON is deliberately free — no code required. The
      // friction belongs on the way out, not the way in.
      case 'enable': {
        if (!state.totpSecret) {
          sendResponse({ ok: false, error: 'No authenticator set up yet.' });
          return;
        }
        await set({ blockEnabled: true, unlockUntil: 0 });
        await reconcile();
        await evictOpenTabs();
        sendResponse({ ok: true });
        return;
      }

      // Both ways out require a current code.
      case 'unlock':
      case 'disable': {
        if (!state.totpSecret) {
          sendResponse({ ok: false, error: 'No authenticator set up yet.' });
          return;
        }
        const valid = await verifyCode(state.totpSecret, msg.code || '');
        if (!valid) {
          sendResponse({ ok: false, error: 'That code is not valid.' });
          return;
        }
        if (msg.type === 'disable') {
          await set({ blockEnabled: false, unlockUntil: 0 });
        } else {
          await set({ unlockUntil: Date.now() + UNLOCK_MINUTES * 60 * 1000 });
        }
        await reconcile();
        sendResponse({ ok: true, unlockMinutes: UNLOCK_MINUTES });
        return;
      }

      case 'saveSecret': {
        // Only settable when no secret exists or the block is off, so an
        // active block can't be escaped by overwriting the secret.
        if (state.totpSecret && state.blockEnabled) {
          sendResponse({ ok: false, error: 'Turn the Instagram block off first.' });
          return;
        }
        // Replacing an existing secret needs a code from the current one.
        // Otherwise the bypass is: swap in a secret you hold, then use it to
        // turn the filter (or the block) off.
        if (state.totpSecret &&
            !(await verifyCode(state.totpSecret, msg.currentCode || ''))) {
          sendResponse({ ok: false, error: 'Enter a current code from your existing authenticator.' });
          return;
        }
        // The new secret must be well-formed and proven: a code from it is
        // checked here too, so nothing can store a secret nobody holds.
        if (!isValidSecret(msg.secret) || !(await verifyCode(msg.secret, msg.code || ''))) {
          sendResponse({ ok: false, error: "That code doesn't match the new key." });
          return;
        }
        await set({ totpSecret: msg.secret });
        sendResponse({ ok: true });
        return;
      }

      /* LinkedIn. Same rules: on is free, off needs a code. */

      case 'liStatus': {
        const s = await reconcileLinkedIn();
        sendResponse({
          ok: true,
          enabled: s.liEnabled,
          blockFeed: s.liBlockFeed,
          unlocked: s.unlocked,
          unlockUntil: s.liUnlockUntil,
          hasSecret: !!s.totpSecret,
        });
        return;
      }

      case 'liSetEnabled': {
        if (typeof msg.enabled !== 'boolean') {
          sendResponse({ ok: false, error: 'Bad request.' });
          return;
        }
        if (!msg.enabled && state.totpSecret &&
            !(await verifyCode(state.totpSecret, msg.code || ''))) {
          sendResponse({ ok: false, error: 'That code is not valid.' });
          return;
        }
        await set({ liEnabled: msg.enabled });
        sendResponse({ ok: true });
        return;
      }

      // Also the "Lock now" action while a 10-minute window is open.
      case 'liBlock': {
        if (!state.totpSecret) {
          sendResponse({ ok: false, error: 'No authenticator set up yet.' });
          return;
        }
        await set({ liBlockFeed: true, liUnlockUntil: 0 });
        await reconcileLinkedIn();
        sendResponse({ ok: true });
        return;
      }

      case 'liUnlock':
      case 'liUnblock': {
        if (!state.totpSecret) {
          sendResponse({ ok: false, error: 'No authenticator set up yet.' });
          return;
        }
        if (!(await verifyCode(state.totpSecret, msg.code || ''))) {
          sendResponse({ ok: false, error: 'That code is not valid.' });
          return;
        }
        await set(msg.type === 'liUnblock'
          ? { liBlockFeed: false, liUnlockUntil: 0 }
          : { liUnlockUntil: Date.now() + UNLOCK_MINUTES * 60 * 1000 });
        await reconcileLinkedIn();
        sendResponse({ ok: true });
        return;
      }

      default:
        sendResponse({ ok: false, error: 'Unknown message' });
    }
  }).catch(err => {
    // Without this an exception leaves the caller waiting forever with no
    // reply, which in the popup looks like a button that does nothing.
    console.error("[Clean Feed] message handler failed", msg && msg.type, err);
    try { sendResponse({ ok: false, error: "Internal error: " + ((err && err.message) || err) }); } catch {}
  });

  return true; // keep the channel open for the async reply
});
