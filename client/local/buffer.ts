/** Minimal browser stand-in for node:buffer (only what server/db.ts uses). */
export class Buf extends Uint8Array {
  static fromValue(v: string | ArrayLike<number>, enc?: string): Buf {
    if (typeof v === 'string') {
      if (enc === 'hex') {
        const b = new Buf(v.length >> 1);
        for (let i = 0; i < b.length; i++) b[i] = parseInt(v.substr(i * 2, 2), 16);
        return b;
      }
      const u = new TextEncoder().encode(v);
      const b = new Buf(u.length);
      b.set(u);
      return b;
    }
    const b = new Buf(v.length);
    b.set(v);
    return b;
  }
  override toString(enc?: string): string {
    if (enc === 'hex') return Array.from(this, (x) => x.toString(16).padStart(2, '0')).join('');
    if (enc === 'base64' || enc === 'base64url') {
      let s = '';
      for (const x of this) s += String.fromCharCode(x);
      const b64 = btoa(s);
      return enc === 'base64' ? b64 : b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    return new TextDecoder().decode(this);
  }
}

export const Buffer = { from: (v: string | ArrayLike<number>, enc?: string) => Buf.fromValue(v, enc) };
