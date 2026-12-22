import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { env } from './env.js';

const kdf = (pw: string, salt: Buffer) =>
  new Promise<Buffer>((ok, no) => scrypt(pw.normalize('NFKC'), salt, 32, { N: 2 ** 16, r: 8, p: 1, maxmem: 2 ** 27 }, (e, k) => (e ? no(e) : ok(k))));

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `s1$${salt.toString('base64')}$${(await kdf(pw, salt)).toString('base64')}`;
}
export async function checkPassword(pw: string, stored: string) {
  const [, salt, key] = stored.split('$');
  return timingSafeEqual(await kdf(pw, Buffer.from(salt, 'base64')), Buffer.from(key, 'base64'));
}
/** Compared against when the email is unknown, so timing does not reveal which emails exist. */
export const dummyHash = await hashPassword(randomBytes(16).toString('hex'));

export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const sameText = (a: string, b: string) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

const key = createHash('sha256').update(`encrypt:${env.APP_SECRET}`).digest();
export function encrypt(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function decrypt(blob: string) {
  const b = Buffer.from(blob, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// TOTP (RFC 6238): SHA-1, 6 digits, 30 seconds, the settings every authenticator app supports.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newTotpSecret = () => Array.from(randomBytes(32), (b) => B32[b & 31]).join('');
export function totpAt(secret: string, step: number) {
  let bits = '';
  for (const ch of secret) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const k = Buffer.from(bits.match(/.{8}/g)!.map((x) => parseInt(x, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', k).update(msg).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}
/** Returns the matching time step, or null. Callers store it so a code works only once. */
export function checkTotp(secret: string, code: string, lastStep: number) {
  const now = Math.floor(Date.now() / 30000);
  for (const step of [now, now - 1, now + 1]) if (step > lastStep && sameText(totpAt(secret, step), code)) return step;
  return null;
}
