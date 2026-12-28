// Exercises background.js's message handler against a mocked chrome.* API.
// Run: node tests/background.test.mjs   (Node 22+; uses Web Crypto)
//
// Each scenario gets a fresh background module instance with its own
// in-memory storage, so state never leaks between cases.

import { generateSecret, generateCode } from '../totp.js';

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? '  ' + JSON.stringify(detail) : '')); }
}

function makeArea(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get(keys, cb) {
      const out = {};
      if (keys && typeof keys === 'object' && !Array.isArray(keys)) {
        // Like Chrome: the keys object is serialized first, so a key whose
        // default is undefined is dropped and never looked up at all.
        for (const k in keys) {
          if (keys[k] === undefined) continue;
          out[k] = k in data ? data[k] : keys[k];
        }
      } else if (typeof keys === 'string') {
        if (keys in data) out[keys] = data[keys];
      } else Object.assign(out, data);
      setTimeout(() => cb(out), 0);
    },
    set(obj, cb) { Object.assign(data, obj); setTimeout(() => cb && cb(), 0); },
    remove(key, cb) { delete data[key]; setTimeout(() => cb && cb(), 0); },
  };
}

let instance = 0;
async function freshBackground({ local = {}, sync = {} } = {}) {
  let handler = null;
  const evt = () => ({ addListener() {} });
  globalThis.chrome = {
    storage: { local: makeArea(local), sync: makeArea(sync) },
    runtime: {
      onMessage: { addListener(fn) { handler = fn; } },
      onStartup: evt(), onInstalled: evt(),
      getURL: p => 'chrome-extension://test' + p,
    },
    alarms: { onAlarm: evt(), create() {}, clear: async () => true },
    declarativeNetRequest: { updateDynamicRules: async () => {} },
    tabs: { query: async () => [], update: async () => {} },
  };
  // A query string forces a new module instance per scenario.
  await import('../background.js?i=' + (++instance));
  const store = globalThis.chrome.storage;
  const send = msg => new Promise(resolve => {
    const keepOpen = handler(msg, {}, resolve);
    if (keepOpen !== true) resolve(undefined);
  });
  return { send, local: store.local.data, sync: store.sync.data };
}

const now = () => Math.floor(Date.now() / 1000);
const secretA = generateSecret();
const secretB = generateSecret();
const codeA = async (offset = 0) => generateCode(secretA, now() + offset);
const codeB = async () => generateCode(secretB);
const wrong = async s => {
  // A six-digit code guaranteed not to match any accepted window.
  const ok = new Set([await generateCode(s, now() - 30), await generateCode(s, now()), await generateCode(s, now() + 30)]);
  for (let i = 0; ; i++) { const c = String(i).padStart(6, '0'); if (!ok.has(c)) return c; }
};

console.log('migration');
{
  const bg = await freshBackground({ sync: { enabled: false, grayscale: true } });
  const s = await bg.send({ type: 'status' });
  check('sync enabled=false migrates as off', s.enabled === false && bg.local.enabled === false, s);
  check('sync key removed after migration', !('enabled' in bg.sync), bg.sync);
  check('grayscale left in sync', bg.sync.grayscale === true);
}
{
  const bg = await freshBackground({ sync: { enabled: true } });
  const s = await bg.send({ type: 'status' });
  check('sync enabled=true migrates as on', s.enabled === true && bg.local.enabled === true);
}
{
  const bg = await freshBackground();
  const s = await bg.send({ type: 'status' });
  check('fresh install defaults to on', s.enabled === true && bg.local.enabled === true);
}
{
  const bg = await freshBackground({ local: { enabled: false }, sync: { enabled: true } });
  const s = await bg.send({ type: 'status' });
  check('already-migrated local value wins over stale sync', s.enabled === false);
}

console.log('setEnabled without a secret');
{
  const bg = await freshBackground({ local: { enabled: true } });
  const r = await bg.send({ type: 'setEnabled', enabled: false });
  check('no secret: turning off is allowed (cannot lock out)', r.ok && bg.local.enabled === false, r);
  const r2 = await bg.send({ type: 'setEnabled', enabled: true });
  check('turning on is free', r2.ok && bg.local.enabled === true, r2);
}

console.log('setEnabled with a secret');
{
  const bg = await freshBackground({ local: { enabled: true, totpSecret: secretA } });
  let r = await bg.send({ type: 'setEnabled', enabled: false });
  check('missing code refused', !r.ok && bg.local.enabled === true, r);
  r = await bg.send({ type: 'setEnabled', enabled: false, code: await wrong(secretA) });
  check('wrong code refused, stays on', !r.ok && bg.local.enabled === true && r.enabled === true, r);
  for (const bad of ['abc', '12345', '1234567', '', null, 123456, '12 34 5']) {
    r = await bg.send({ type: 'setEnabled', enabled: false, code: bad });
    check('malformed code refused: ' + JSON.stringify(bad), !r.ok && bg.local.enabled === true, r);
  }
  r = await bg.send({ type: 'setEnabled', enabled: false, code: await codeA(-300) });
  check('stale code (5 min old) refused', !r.ok && bg.local.enabled === true, r);
  r = await bg.send({ type: 'setEnabled', enabled: false, code: await codeB() });
  check('code from a different secret refused', !r.ok && bg.local.enabled === true, r);
  r = await bg.send({ type: 'setEnabled', enabled: 'false', code: await codeA() });
  check('non-boolean enabled refused', !r.ok && bg.local.enabled === true, r);
  r = await bg.send({ type: 'setEnabled', enabled: false, code: await codeA() });
  check('valid code turns it off', r.ok && bg.local.enabled === false, r);
  const st = await bg.send({ type: 'status' });
  check('status after turning off still reports off (no re-migration)',
    st.enabled === false && bg.local.enabled === false, st);
  r = await bg.send({ type: 'setEnabled', enabled: true });
  check('turning back on needs no code', r.ok && bg.local.enabled === true, r);
  r = await bg.send({ type: 'setEnabled', enabled: false, code: await codeA(-30) });
  check('previous-window code accepted (clock skew)', r.ok && bg.local.enabled === false, r);
}

console.log('unknown / legacy messages');
{
  const bg = await freshBackground({ local: { enabled: true, totpSecret: secretA } });
  let r = await bg.send({ type: 'setEnabledNow', enabled: false });
  check('unknown type refused, state unchanged', !r.ok && bg.local.enabled === true, r);
  r = await bg.send({ type: 'disableFilter' });
  check('another unknown type refused', !r.ok && bg.local.enabled === true, r);
  r = await bg.send({});
  check('missing type refused', !r.ok && bg.local.enabled === true, r);
  r = await bg.send({ type: 'enable' });
  check('block "enable" does not touch the filter switch', bg.local.enabled === true, r);
}

console.log('secret swap');
{
  const bg = await freshBackground({ local: { enabled: true, totpSecret: secretA, blockEnabled: false } });
  let r = await bg.send({ type: 'saveSecret', secret: secretB, code: await codeB() });
  check('replace without current code refused', !r.ok && bg.local.totpSecret === secretA, r);
  r = await bg.send({ type: 'saveSecret', secret: secretB, code: await codeB(), currentCode: await wrong(secretA) });
  check('replace with wrong current code refused', !r.ok && bg.local.totpSecret === secretA, r);
  r = await bg.send({ type: 'saveSecret', secret: secretB, code: await codeB(), currentCode: await codeB() });
  check('replace using a code from the NEW secret as "current" refused', !r.ok && bg.local.totpSecret === secretA, r);
  r = await bg.send({ type: 'setEnabled', enabled: false, code: await codeB() });
  check('after refused swap, attacker secret cannot turn filter off', !r.ok && bg.local.enabled === true, r);
  r = await bg.send({ type: 'saveSecret', secret: secretB, code: await wrong(secretB), currentCode: await codeA() });
  check('replace with a code that does not match the new key refused', !r.ok && bg.local.totpSecret === secretA, r);
  r = await bg.send({ type: 'saveSecret', secret: 'NOTBASE32!!', code: '123456', currentCode: await codeA() });
  check('malformed new secret refused', !r.ok && bg.local.totpSecret === secretA, r);
  r = await bg.send({ type: 'saveSecret', secret: secretB, code: await codeB(), currentCode: await codeA() });
  check('replace with valid current code and proven new key accepted', r.ok && bg.local.totpSecret === secretB, r);
  r = await bg.send({ type: 'setEnabled', enabled: false, code: await codeA() });
  check('old secret no longer works after replacement', !r.ok && bg.local.enabled === true, r);
}
{
  const bg = await freshBackground({ local: { totpSecret: secretA, blockEnabled: true } });
  const r = await bg.send({ type: 'saveSecret', secret: secretB, code: await codeB(), currentCode: await codeA() });
  check('replace while block is on still refused (existing rule)', !r.ok && bg.local.totpSecret === secretA, r);
}
{
  const bg = await freshBackground();
  let r = await bg.send({ type: 'saveSecret', secret: secretA, code: await wrong(secretA) });
  check('first setup with unproven code refused', !r.ok && !bg.local.totpSecret, r);
  r = await bg.send({ type: 'saveSecret', secret: secretA, code: await codeA() });
  check('first setup with proven code accepted, no current code needed', r.ok && bg.local.totpSecret === secretA, r);
}

console.log('handler errors reply instead of hanging');
{
  // A secret base32Decode rejects makes verifyCode throw inside the handler.
  const bg = await freshBackground({ local: { enabled: true, totpSecret: 'ABC' } });
  const r = await Promise.race([
    bg.send({ type: 'setEnabled', enabled: false, code: '123456' }),
    new Promise(res => setTimeout(() => res('timeout'), 2000)),
  ]);
  check('exception becomes an error reply, filter stays on',
    r !== 'timeout' && r && !r.ok && /Internal error/.test(r.error) && bg.local.enabled === true, r);
}

console.log('hard block still gated (regression)');
{
  const bg = await freshBackground({ local: { totpSecret: secretA, blockEnabled: true } });
  let r = await bg.send({ type: 'disable', code: await wrong(secretA) });
  check('block disable with wrong code refused', !r.ok && bg.local.blockEnabled === true, r);
  r = await bg.send({ type: 'disable', code: await codeA() });
  check('block disable with valid code accepted', r.ok && bg.local.blockEnabled === false, r);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
