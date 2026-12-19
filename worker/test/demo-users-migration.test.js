import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createDb } from "./helpers.js";

function migratedDb() {
  const db = createDb();
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

function insertUser(db, overrides = {}) {
  const row = {
    id: "11111111-1111-4111-8111-111111111111",
    email: "alex.kim@examplecorp.com",
    name: "Alex Kim",
    password_hash: "pbkdf2-sha256$50000$AAECAwQFBgcICQoLDA0ODw$aDe4h7jzabk3i9yvvcFog1YLtrHO3-O2fyQTPG4AnH8",
    role: "prospect",
    active: 1,
    expires_at: null,
    must_change_password: 1,
    failed_attempts: 0,
    locked_until: null,
    last_login_at: null,
    created_at: "2026-12-19T00:00:00.000Z",
    updated_at: "2026-12-19T00:00:00.000Z",
    created_by: "admin",
    ...overrides,
  };
  db.prepare(
    `INSERT INTO demo_users (
      id, email, name, password_hash, role, active, expires_at, must_change_password,
      failed_attempts, locked_until, last_login_at, created_at, updated_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.id,
    row.email,
    row.name,
    row.password_hash,
    row.role,
    row.active,
    row.expires_at,
    row.must_change_password,
    row.failed_attempts,
    row.locked_until,
    row.last_login_at,
    row.created_at,
    row.updated_at,
    row.created_by
  );
  return row;
}

test("0006 creates demo_users and demo_sessions with the required columns and indexes", () => {
  const sql = readFileSync(new URL("../migrations/0006_demo_users.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE demo_users/);
  assert.match(sql, /id TEXT PRIMARY KEY/);
  assert.match(sql, /email TEXT NOT NULL UNIQUE/);
  assert.match(sql, /password_hash TEXT NOT NULL/);
  assert.match(sql, /role TEXT NOT NULL CHECK \(role IN \('team', 'prospect'\)\)/);
  assert.match(sql, /active INTEGER NOT NULL DEFAULT 1 CHECK \(active IN \(0, 1\)\)/);
  assert.match(sql, /must_change_password INTEGER NOT NULL DEFAULT 1 CHECK \(must_change_password IN \(0, 1\)\)/);
  assert.match(sql, /CREATE TABLE demo_sessions/);
  assert.match(sql, /token_hash TEXT PRIMARY KEY/);
  assert.match(sql, /user_id TEXT NOT NULL REFERENCES demo_users\(id\) ON DELETE CASCADE/);
  assert.match(sql, /CREATE INDEX idx_demo_sessions_user_id ON demo_sessions\(user_id\)/);
  assert.match(sql, /CREATE INDEX idx_demo_sessions_expires_at ON demo_sessions\(expires_at\)/);

  const db = migratedDb();
  const userCols = db.prepare("PRAGMA table_info(demo_users)").all().map((col) => col.name);
  assert.deepEqual(userCols, [
    "id",
    "email",
    "name",
    "password_hash",
    "role",
    "active",
    "expires_at",
    "must_change_password",
    "failed_attempts",
    "locked_until",
    "last_login_at",
    "created_at",
    "updated_at",
    "created_by",
  ]);
  const sessionCols = db.prepare("PRAGMA table_info(demo_sessions)").all().map((col) => col.name);
  assert.deepEqual(sessionCols, ["token_hash", "user_id", "created_at", "expires_at"]);
  const indexes = db.prepare("PRAGMA index_list(demo_sessions)").all().map((row) => row.name);
  assert.equal(indexes.includes("idx_demo_sessions_user_id"), true);
  assert.equal(indexes.includes("idx_demo_sessions_expires_at"), true);
});

test("demo_users enforces role, active, unique email, and demo_sessions foreign keys", () => {
  const db = migratedDb();
  insertUser(db);
  insertUser(db, {
    id: "22222222-2222-4222-8222-222222222222",
    email: "team.user@examplecorp.com",
    role: "team",
  });

  assert.throws(() => insertUser(db, { id: "33333333-3333-4333-8333-333333333333", role: "admin" }));
  assert.throws(() => insertUser(db, { id: "44444444-4444-4444-8444-444444444444", email: "other@examplecorp.com", active: 2 }));
  assert.throws(() => insertUser(db, { id: "55555555-5555-4555-8555-555555555555" }));

  db.prepare(
    "INSERT INTO demo_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
  ).run("a".repeat(64), "11111111-1111-4111-8111-111111111111", "2026-12-19T00:00:00.000Z", "2026-12-20T00:00:00.000Z");

  assert.throws(() => {
    db.prepare(
      "INSERT INTO demo_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
    ).run("b".repeat(64), "99999999-9999-4999-8999-999999999999", "2026-12-19T00:00:00.000Z", "2026-12-20T00:00:00.000Z");
  });

  db.prepare("DELETE FROM demo_users WHERE id = ?").run("11111111-1111-4111-8111-111111111111");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_sessions").get().n, 0);
});

test("migration 0006 applies on a fresh sqlite database", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0006_demo_users.sql", import.meta.url), "utf8"));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_users").get().n, 0);
});
