// LinkedIn's messages in background.js, and the secret both sites share.
// Run: node tests/linkedin.test.mjs   (Node 22+; uses Web Crypto)
import { generateSecret, generateCode } from '../totp.js';

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + '  ' + JSON.stringify(detail)); }
}

let instance = 0;
async function freshBackground(local = {}) {
  let handler, onAlarm;
  const alarms = {};
  const rules = {};
  const evt = () => ({ addListener() {} });
  globalThis.chrome = {
    storage: { local: {
      get: (keys, cb) => setTimeout(() => cb(typeof keys === 'string'
        ? (keys in local ? { [keys]: local[keys] } : {})
        : Object.fromEntries(Object.keys(keys).map(k => [k, k in local ? local[k] : keys[k]])))),
      set: (obj, cb) => { Object.assign(local, obj); setTimeout(cb); },
    }, sync: {
      get: (keys, cb) => setTimeout(() => cb({ ...keys })),
      remove: (key, cb) => setTimeout(cb),
    } },
    declarativeNetRequest: { updateDynamicRules: async r => { rules.last = r.addRules.length; } },
    tabs: { query: async () => [], update: async () => {} },
    runtime: { getURL: p => p,  onMessage: { addListener(fn) { handler = fn; } }, onStartup: evt(), onInstalled: evt() },
    alarms: {
      onAlarm: { addListener(fn) { onAlarm = fn; } },
      create: async (name, info) => { alarms[name] = info; },
      clear: async name => delete alarms[name],
    },
  };
  await import('../background.js?i=' + (++instance)); // new module instance
  return {
    local, alarms, rules,
    send: msg => new Promise(resolve => handler(msg, {}, resolve)),
    fire: () => onAlarm({ name: 'li-relock' }),
  };
}

const now = () => Math.floor(Date.now() / 1000);
const A = generateSecret(), B = generateSecret();
const code = (s, offset = 0) => generateCode(s, now() + offset);
async function wrong(s) {
  const ok = await Promise.all([-30, 0, 30].map(o => code(s, o)));
  for (let i = 0; ; i++) { const c = String(i).padStart(6, '0'); if (!ok.includes(c)) return c; }
}

console.log('RFC 6238 vectors');
for (const [t, want] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'],
  [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) {
  check('t=' + t, await generateCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', t) === want);
}

console.log('no authenticator');
{
  const bg = await freshBackground();
  const s = await bg.send({ type: 'liStatus' });
  check('fresh install: on, feed not blocked', s.enabled && !s.blockFeed && !s.hasSecret, s);
  check('cannot block without an authenticator', !(await bg.send({ type: 'liBlock' })).ok);
  check('can turn off without one', (await bg.send({ type: 'liSetEnabled', enabled: false })).ok && bg.local.liEnabled === false);
}

console.log('every way off refuses a bad code');
for (const msg of [{ type: 'liSetEnabled', enabled: false }, { type: 'liUnlock' }, { type: 'liUnblock' }]) {
  const bg = await freshBackground({ totpSecret: A, liBlockFeed: true });
  const before = JSON.stringify(bg.local);
  const bad = [undefined, null, '', 'abc', '12345', '1234567', await wrong(A), await code(A, -300), await code(B)];
  let refused = 0;
  for (const c of bad) if (!(await bg.send({ ...msg, code: c })).ok) refused++;
  check(msg.type + ': all refused, state unchanged', refused === bad.length && JSON.stringify(bg.local) === before, bg.local);
}

console.log('feed block');
{
  const bg = await freshBackground({ totpSecret: A });
  check('blocking is free', (await bg.send({ type: 'liBlock' })).ok && bg.local.liBlockFeed);
  let r = await bg.send({ type: 'liUnlock', code: await code(A) });
  const left = bg.local.liUnlockUntil - Date.now();
  check('unlock opens for 10 min, still armed', r.ok && bg.local.liBlockFeed && left > 595e3 && left <= 600e3, left);
  check('re-lock alarm set for the end', bg.alarms['li-relock']?.when === bg.local.liUnlockUntil);
  await bg.fire();
  check('an early alarm does not cut it short', bg.local.liUnlockUntil > 0 && !!bg.alarms['li-relock']);
  bg.local.liUnlockUntil = Date.now() - 1;
  await bg.fire();
  check('alarm at the end re-locks', bg.local.liBlockFeed && bg.local.liUnlockUntil === 0 && !bg.alarms['li-relock']);
  await bg.send({ type: 'liUnlock', code: await code(A) });
  check('lock now is free', (await bg.send({ type: 'liBlock' })).ok && bg.local.liUnlockUntil === 0 && !bg.alarms['li-relock']);
  r = await bg.send({ type: 'liUnblock', code: await code(A) });
  check('off until turned back on', r.ok && !bg.local.liBlockFeed && !bg.alarms['li-relock']);
}

console.log('whole extension');
{
  const bg = await freshBackground({ totpSecret: A });
  check('non-boolean refused', !(await bg.send({ type: 'liSetEnabled', enabled: 'false', code: await code(A) })).ok);
  check('valid code turns it off', (await bg.send({ type: 'liSetEnabled', enabled: false, code: await code(A) })).ok && bg.local.liEnabled === false);
  check('turning on is free', (await bg.send({ type: 'liSetEnabled', enabled: true })).ok && bg.local.liEnabled);
}

console.log('secret');
{
  const bg = await freshBackground();
  check('unproven first secret refused', !(await bg.send({ type: 'saveSecret', secret: A, code: await wrong(A) })).ok);
  check('proven first secret saved', (await bg.send({ type: 'saveSecret', secret: A, code: await code(A) })).ok && bg.local.totpSecret === A);
  const swap = async extra => bg.send({ type: 'saveSecret', secret: B, code: await code(B), ...extra });
  check('swap without current code refused', !(await swap({})).ok);
  check('swap with a code from the new secret refused', !(await swap({ currentCode: await code(B) })).ok);
  check('swap to unproven secret refused', !(await swap({ code: await wrong(B), currentCode: await code(A) })).ok);
  for (const secret of [null, '', 'NOTBASE32!!']) {
    check('clearing or malformed refused: ' + JSON.stringify(secret), !(await swap({ secret, currentCode: await code(A) })).ok);
  }
  check('secret unchanged so far', bg.local.totpSecret === A);
  const both = await Promise.all([swap({ currentCode: await code(A) }), bg.send({ type: 'liUnlock', code: await code(A) })]);
  check('valid swap accepted; an overlapping old-code unlock is refused', both[0].ok && !both[1].ok && bg.local.totpSecret === B, both);
}

console.log('the two sites are independent');
{
  const bg = await freshBackground({ totpSecret: A, enabled: true });
  await bg.send({ type: 'liBlock' });
  check('blocking LinkedIn adds no Instagram rule', !bg.local.blockEnabled && !bg.rules.last, bg.local);
  await bg.send({ type: 'enable' });
  await bg.send({ type: 'unlock', code: await code(A) });
  check('unlocking Instagram leaves LinkedIn locked', bg.local.unlockUntil > 0 && bg.local.liBlockFeed && !bg.local.liUnlockUntil, bg.local);
  await bg.send({ type: 'enable' });
  await bg.send({ type: 'liUnlock', code: await code(A) });
  check('unlocking LinkedIn leaves Instagram locked', bg.local.liUnlockUntil > 0 && !bg.local.unlockUntil && bg.rules.last === 1, bg.local);
  await bg.send({ type: 'liSetEnabled', enabled: false, code: await code(A) });
  check('LinkedIn filter off, Instagram filter still on', !bg.local.liEnabled && bg.local.enabled === true, bg.local);
  await bg.send({ type: 'liSetEnabled', enabled: true });
  await bg.send({ type: 'setEnabled', enabled: false, code: await code(A) });
  check('Instagram filter off, LinkedIn filter still on', bg.local.liEnabled && bg.local.enabled === false, bg.local);
}

console.log('bad messages');
{
  const bg = await freshBackground({ totpSecret: 'ABC', liBlockFeed: true });
  for (const m of [{}, null, { type: 'liDisable' }, { type: 'toString' }]) {
    check('refused: ' + JSON.stringify(m), !(await bg.send(m)).ok);
  }
  const r = await bg.send({ type: 'liUnblock', code: '123456' });
  check('an exception becomes an error reply', !r.ok && /Internal error/.test(r.error) && bg.local.liBlockFeed, r);
  check('and the next message still works', (await bg.send({ type: 'liStatus' })).ok);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
