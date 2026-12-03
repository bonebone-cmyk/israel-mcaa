/** Minimal browser stand-in for node:crypto: randomBytes, scryptSync (pure-JS scrypt, same output as Node), timingSafeEqual. */
import { Buf, Buffer } from './buffer';
import { scrypt as scryptImpl } from '@noble/hashes/scrypt';

export function randomBytes(n: number): Buf {
  const b = new Buf(n);
  crypto.getRandomValues(b);
  return b;
}
export function scryptSync(pw: string, salt: string, keylen: number): Buf {
  return Buffer.from(scryptImpl(pw, salt, { N: 16384, r: 8, p: 1, dkLen: keylen }));
}
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}
