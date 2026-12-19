const HASH_PREFIX = "pbkdf2-sha256";
export const DEMO_PBKDF2_ITERATIONS = 50000;
export const DEMO_PBKDF2_MIN_ITERATIONS = 10000;
export const DEMO_PBKDF2_MAX_ITERATIONS = 100000;
const SALT_BYTES = 16;
const DERIVED_BITS = 256;
const DERIVED_BYTES = 32;
const OTP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const OTP_LENGTH = 20;

export async function hashDemoPassword(password, pepper, options = {}) {
  const pepperText = requirePepper(pepper);
  const iterations = normalizeIterations(options.iterations ?? DEMO_PBKDF2_ITERATIONS);
  const salt = options.salt ? copyBytes(options.salt, SALT_BYTES, "salt") : randomBytes(SALT_BYTES);
  const derived = await deriveDemoPasswordBits(String(password ?? ""), pepperText, salt, iterations);
  return `${HASH_PREFIX}$${iterations}$${toBase64Url(salt)}$${toBase64Url(derived)}`;
}

export async function verifyDemoPassword(password, storedHash, pepper) {
  const pepperText = typeof pepper === "string" ? pepper : "";
  const parsed = parseDemoPasswordHash(storedHash);
  const salt = parsed ? parsed.salt : new Uint8Array(SALT_BYTES);
  const expected = parsed ? parsed.derived : new Uint8Array(DERIVED_BYTES);
  const iterations = parsed ? parsed.iterations : DEMO_PBKDF2_ITERATIONS;
  let actual = new Uint8Array(DERIVED_BYTES);
  if (pepperText) {
    try {
      actual = await deriveDemoPasswordBits(String(password ?? ""), pepperText, salt, iterations);
    } catch {
      actual = new Uint8Array(DERIVED_BYTES);
    }
  }
  const matches = timingSafeEqualBytes(actual, expected);
  return Boolean(parsed && pepperText && matches);
}

export function generateOneTimePassword() {
  const alphabet = OTP_ALPHABET;
  const limit = 256 - (256 % alphabet.length);
  const chars = [];
  while (chars.length < OTP_LENGTH) {
    const bytes = randomBytes(OTP_LENGTH);
    for (const byte of bytes) {
      if (byte >= limit) continue;
      chars.push(alphabet[byte % alphabet.length]);
      if (chars.length === OTP_LENGTH) break;
    }
  }
  return chars.join("");
}

export function parseDemoPasswordHash(storedHash) {
  if (typeof storedHash !== "string") return null;
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== HASH_PREFIX) return null;
  if (!/^[0-9]+$/.test(parts[1])) return null;
  const iterations = Number(parts[1]);
  if (!iterationsInRange(iterations)) return null;
  const salt = fromBase64Url(parts[2]);
  const derived = fromBase64Url(parts[3]);
  if (!salt || salt.length !== SALT_BYTES) return null;
  if (!derived || derived.length !== DERIVED_BYTES) return null;
  return { iterations, salt, derived, saltB64: parts[2], derivedB64: parts[3] };
}

export function timingSafeEqualBytes(left, right) {
  const a = left instanceof Uint8Array ? left : new Uint8Array();
  const b = right instanceof Uint8Array ? right : new Uint8Array();
  const length = Math.max(a.length, b.length);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < length; i += 1) {
    const aByte = i < a.length ? a[i] : 0;
    const bByte = i < b.length ? b[i] : 0;
    diff |= aByte ^ bByte;
  }
  return diff === 0;
}

export function toBase64Url(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const byte of input) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function deriveDemoPasswordBits(password, pepper, salt, iterations) {
  const encoder = new TextEncoder();
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const peppered = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(password)));
  const pbkdf2Key = await crypto.subtle.importKey("raw", peppered, "PBKDF2", false, ["deriveBits"]);
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    pbkdf2Key,
    DERIVED_BITS
  );
  return new Uint8Array(derived);
}

function requirePepper(pepper) {
  if (typeof pepper !== "string" || pepper.length === 0) {
    throw new Error("DEMO_PASSWORD_PEPPER is missing");
  }
  return pepper;
}

function normalizeIterations(value) {
  const iterations = Number(value);
  if (!Number.isInteger(iterations) || !iterationsInRange(iterations)) {
    throw new Error("PBKDF2 iterations are out of range");
  }
  return iterations;
}

function iterationsInRange(iterations) {
  return iterations >= DEMO_PBKDF2_MIN_ITERATIONS && iterations <= DEMO_PBKDF2_MAX_ITERATIONS;
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function copyBytes(value, expectedLength, label) {
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
  if (bytes.length !== expectedLength) {
    throw new Error(`${label} must be ${expectedLength} bytes`);
  }
  return bytes;
}

function fromBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    if (toBase64Url(bytes) !== value) return null;
    return bytes;
  } catch {
    return null;
  }
}
