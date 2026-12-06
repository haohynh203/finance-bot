const enc = new TextEncoder();

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export const newId = () => crypto.randomUUID();

async function hmacKey(key: ArrayBuffer | Uint8Array<ArrayBuffer> | string): Promise<CryptoKey> {
  const raw = typeof key === "string" ? enc.encode(key) : key;
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export async function hmacSha256(
  key: ArrayBuffer | Uint8Array<ArrayBuffer> | string,
  data: string,
): Promise<ArrayBuffer> {
  return crypto.subtle.sign("HMAC", await hmacKey(key), enc.encode(data));
}

export async function hmacHex(key: string, data: string): Promise<string> {
  return toHex(await hmacSha256(key, data));
}

export async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a),
    bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length);
  for (let i = 0; i < n; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}
