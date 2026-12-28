import { generateSecret, otpauthUri, verifyCode } from './totp.js';
import qrcode from './vendor-qrcode.mjs';

// Generated once per page load. Nothing is persisted until the user proves
// their authenticator produces a matching code — otherwise a mistyped scan
// would arm the lock with a secret nobody holds.
const secret = generateSecret();
const uri = otpauthUri(secret, 'LinkedIn');

// Type 0 = auto-size, 'M' = medium error correction.
const qr = qrcode(0, 'M');
qr.addData(uri);
qr.make();
document.getElementById('qr').innerHTML = qr.createImgTag(6, 0);

document.getElementById('secret').textContent = secret.replace(/(.{4})/g, '$1 ').trim();

const codeEl = document.getElementById('code');
const confirmEl = document.getElementById('confirm');
const msgEl = document.getElementById('msg');

function say(text, cls) {
  msgEl.textContent = text;
  msgEl.className = 'msg' + (cls ? ' ' + cls : '');
}

const replaceStep = document.getElementById('replaceStep');
const currentCodeEl = document.getElementById('currentCode');
let hasSecret = false;

chrome.runtime.sendMessage({ type: 'liStatus' }, s => {
  hasSecret = !!(s && s.ok && s.hasSecret);
  replaceStep.hidden = !hasSecret;
});

for (const el of [codeEl, currentCodeEl]) {
  el.addEventListener('input', () => {
    el.value = el.value.replace(/\D/g, '').slice(0, 6);
  });
}

codeEl.addEventListener('keydown', e => {
  if (e.key === 'Enter') confirmEl.click();
});

confirmEl.addEventListener('click', async () => {
  const code = codeEl.value.replace(/\D/g, '');
  if (code.length !== 6) {
    say('Enter all six digits.', 'error');
    return;
  }

  confirmEl.disabled = true;
  const valid = await verifyCode(secret, code);

  if (!valid) {
    confirmEl.disabled = false;
    say("That code doesn't match. Check the app is showing this account's code.", 'error');
    codeEl.value = '';
    codeEl.focus();
    return;
  }

  const currentCode = currentCodeEl.value.replace(/\D/g, '');
  if (hasSecret && currentCode.length !== 6) {
    confirmEl.disabled = false;
    say('Enter a current code from your existing authenticator first.', 'error');
    currentCodeEl.focus();
    return;
  }

  // The background re-checks both codes; nothing here is trusted.
  const res = await new Promise(resolve =>
    chrome.runtime.sendMessage({ type: 'liSaveSecret', secret, code, currentCode }, resolve));

  if (!res || !res.ok) {
    confirmEl.disabled = false;
    say((res && res.error) || 'Could not save.', 'error');
    if (hasSecret) currentCodeEl.value = '';
    return;
  }

  say('Saved. You can block the feed from the popup now.', 'good');
  confirmEl.textContent = 'Done';
  codeEl.disabled = true;
});
