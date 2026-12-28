// RFC 6238 TOTP (SHA-1, 30s step, 6 digits) on top of Web Crypto.
// Shared by the service worker, the block page and the setup page.

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// Secret length matters and is easy to get wrong. Base32 packs 5 bits per
// character, so a secret only decodes cleanly when its length is a multiple
// of 8 characters (8 chars = 5 bytes, 16 = 10, 32 = 20). A 20-character
// secret is 100 bits — not a whole number of bytes — and authenticator apps
// reject or silently mis-handle it. 32 characters gives the standard 160-bit
// key with no padding needed.
export const SECRET_LENGTH = 32;

export function generateSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(SECRET_LENGTH));
  let out = '';
  for (let i = 0; i < SECRET_LENGTH; i++) {
    out += B32_ALPHABET[bytes[i] % 32];
  }
  return out;
}

export function base32Decode(secret) {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  if (clean.length % 8 !== 0) {
    throw new Error('Secret length must be a multiple of 8 characters');
  }

  let bits = 0;
  let value = 0;
  const out = [];

  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

export async function generateCode(secret, timeSeconds = Math.floor(Date.now() / 1000)) {
  const counter = Math.floor(timeSeconds / 30);

  // 8-byte big-endian counter. Written as two 32-bit halves because a JS
  // bitwise op would truncate to 32 bits and silently break after 2^31.
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, Math.floor(counter / 0x100000000));
  view.setUint32(4, counter >>> 0);

  const key = await crypto.subtle.importKey(
    'raw',
    base32Decode(secret),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));

  // Dynamic truncation (RFC 4226 §5.4).
  const offset = sig[sig.length - 1] & 0x0f;
  const binary =
    ((sig[offset] & 0x7f) << 24) |
    ((sig[offset + 1] & 0xff) << 16) |
    ((sig[offset + 2] & 0xff) << 8) |
    (sig[offset + 3] & 0xff);

  return String(binary % 1000000).padStart(6, '0');
}

// Accepts the previous and next window as well, so a slightly skewed clock
// doesn't lock you out. Comparison is constant-time-ish: every candidate is
// checked rather than returning on first match.
export async function verifyCode(secret, input, windowSteps = 1) {
  const entered = String(input).replace(/\D/g, '');
  if (entered.length !== 6) return false;

  const now = Math.floor(Date.now() / 1000);
  let ok = false;
  for (let i = -windowSteps; i <= windowSteps; i++) {
    const candidate = await generateCode(secret, now + i * 30);
    if (candidate === entered) ok = true;
  }
  return ok;
}

export function otpauthUri(secret, label = 'Instagram & LinkedIn', issuer = 'Clean Feed') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}`
    + `?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
