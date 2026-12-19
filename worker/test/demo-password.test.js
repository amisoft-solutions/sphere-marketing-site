import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DEMO_PBKDF2_ITERATIONS,
  generateOneTimePassword,
  hashDemoPassword,
  parseDemoPasswordHash,
  timingSafeEqualBytes,
  toBase64Url,
  verifyDemoPassword,
} from "../src/demo-password.js";

const PEPPER = "test-pepper-v1";
const PASSWORD = "CorrectHorseBatteryStaple!1";
const SALT = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
const VECTOR = "pbkdf2-sha256$50000$AAECAwQFBgcICQoLDA0ODw$aDe4h7jzabk3i9yvvcFog1YLtrHO3-O2fyQTPG4AnH8";

test("deterministic peppered PBKDF2 vector matches the canonical hash string", async () => {
  assert.equal(toBase64Url(SALT), "AAECAwQFBgcICQoLDA0ODw");
  const hash = await hashDemoPassword(PASSWORD, PEPPER, { salt: SALT, iterations: 50000 });
  console.log(`demo password test vector ${hash}`);
  assert.equal(hash, VECTOR);
  assert.equal(DEMO_PBKDF2_ITERATIONS, 50000);
  assert.equal(await verifyDemoPassword(PASSWORD, VECTOR, PEPPER), true);
});

test("hashing uses a random salt and rejects a missing pepper", async () => {
  const first = await hashDemoPassword(PASSWORD, PEPPER);
  const second = await hashDemoPassword(PASSWORD, PEPPER);
  assert.notEqual(first, second);
  assert.match(first, /^pbkdf2-sha256\$50000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
  assert.equal(await verifyDemoPassword(PASSWORD, first, PEPPER), true);
  await assert.rejects(() => hashDemoPassword(PASSWORD, ""), /pepper/i);
  await assert.rejects(() => hashDemoPassword(PASSWORD, PEPPER, { iterations: 9999 }), /iterations/i);
  await assert.rejects(() => hashDemoPassword(PASSWORD, PEPPER, { iterations: 100001 }), /iterations/i);
});

test("verification rejects a wrong password, wrong pepper, or tampered hash", async () => {
  assert.equal(await verifyDemoPassword("wrong-password", VECTOR, PEPPER), false);
  assert.equal(await verifyDemoPassword(PASSWORD, VECTOR, "other-pepper"), false);
  assert.equal(await verifyDemoPassword(PASSWORD, VECTOR, ""), false);
  const tampered = VECTOR.replace(/.$/, VECTOR.endsWith("A") ? "B" : "A");
  assert.equal(await verifyDemoPassword(PASSWORD, tampered, PEPPER), false);
  assert.equal(await verifyDemoPassword(PASSWORD, "pbkdf2-sha256$50000$short$also-short", PEPPER), false);
  assert.equal(await verifyDemoPassword(PASSWORD, "not-a-hash", PEPPER), false);
  assert.equal(parseDemoPasswordHash(VECTOR).iterations, 50000);
});

test("constant-time compare checks every byte and rejects length mismatches", () => {
  const left = Uint8Array.from([1, 2, 3, 4]);
  const right = Uint8Array.from([1, 2, 3, 4]);
  const flipped = Uint8Array.from([1, 2, 3, 5]);
  const shorter = Uint8Array.from([1, 2, 3]);
  assert.equal(timingSafeEqualBytes(left, right), true);
  assert.equal(timingSafeEqualBytes(left, flipped), false);
  assert.equal(timingSafeEqualBytes(left, shorter), false);
  const source = readFileSync(new URL("../src/demo-password.js", import.meta.url), "utf8");
  assert.match(source, /diff \|= aByte \^ bByte/);
  assert.equal(source.includes("Math.random"), false);
});

test("one-time passwords are long, unambiguous, and generated with Web Crypto", () => {
  const first = generateOneTimePassword();
  const second = generateOneTimePassword();
  assert.equal(first.length >= 16, true);
  assert.equal(second.length >= 16, true);
  assert.notEqual(first, second);
  assert.match(first, /^[A-HJ-NP-Za-km-z2-9]+$/);
  const source = readFileSync(new URL("../src/demo-password.js", import.meta.url), "utf8");
  assert.match(source, /crypto\.getRandomValues/);
});
