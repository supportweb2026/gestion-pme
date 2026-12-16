import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import worker from "../src/worker/index.ts";
import { createLocalD1 } from "../dev/d1-local.ts";

type Mail = { from: unknown; to: string; subject: string; text: string; html?: string };
const sent: Mail[] = [];
const mailer = { async send(m: Mail) { sent.push(m); return { messageId: `m-${sent.length}` }; } };
const env: Record<string, unknown> = {
  DB: createLocalD1(":memory:", join(import.meta.dirname, "..", "migrations")),
  FILES: createLocalD1(":memory:"),
  JWT_SECRET: "test-secret-0123456789-0123456789-abc",
  EMAIL: mailer,
  APP_URL: "https://gestia.example",
};

async function call(path: string, body?: unknown, token?: string, ip = "198.51.100.1") {
  const res = await worker.fetch(
    new Request(`http://local${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env as never,
  );
  return { status: res.status, data: (await res.json()) as any };
}

const tokenOf = (m: Mail) => /#reinitialiser=([A-Za-z0-9_-]+)/.exec(m.text)![1];
let adminToken = "";
/** Remet les compteurs de l'heure à zéro entre deux scénarios. */
const resetLimits = () => (env.DB as { prepare(q: string): { run(): Promise<unknown> } }).prepare(`DELETE FROM reset_limits`).run();

test("mot de passe oublié : activé seulement avec l'envoi d'e-mails", async () => {
  assert.equal((await call("/api/status")).data.passwordReset, true);
  const r = await call("/api/signup", { company: "Atelier", name: "Awa", email: "awa@atelier.ga", password: "motdepasse1", deviceId: "device-awa-0001" });
  assert.equal(r.status, 201);
  adminToken = r.data.token;
  const saved = env.EMAIL;
  delete env.EMAIL;
  try {
    assert.equal((await call("/api/status")).data.passwordReset, false);
    assert.equal((await call("/api/password/forgot", { email: "awa@atelier.ga" })).status, 503);
    assert.equal(sent.length, 0);
  } finally {
    env.EMAIL = saved;
  }
});

test("mot de passe oublié : même réponse pour un compte inconnu, et aucun e-mail", async () => {
  const unknown = await call("/api/password/forgot", { email: "personne@atelier.ga" });
  const known = await call("/api/password/forgot", { email: "AWA@atelier.ga" });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.data, known.data);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "awa@atelier.ga");
  assert.deepEqual(sent[0].from, { email: "noreply@ido.ga", name: "Gestia" });
  assert.match(sent[0].text, /^Bonjour Awa,/);
  assert.ok(sent[0].text.includes("https://gestia.example/#reinitialiser="), "lien vers l'application, jeton dans le #");
});

test("mot de passe oublié : le lien sert une fois, déconnecte les appareils, l'ancien lien ne sert plus", async () => {
  // Un deuxième lien remplace le premier.
  await call("/api/password/forgot", { email: "awa@atelier.ga" });
  const first = tokenOf(sent[0]);
  const second = tokenOf(sent[1]);
  assert.notEqual(first, second);
  assert.equal((await call("/api/password/reset", { token: first, password: "nouveau-mdp-1" })).status, 400, "ancien lien refusé");
  assert.equal((await call("/api/password/reset", { token: second, password: "court" })).status, 400, "mot de passe trop court");
  // Le mot de passe trop court n'a pas consommé le lien.
  assert.equal((await call("/api/password/reset", { token: second, password: "nouveau-mdp-1" })).status, 200);
  assert.equal((await call("/api/password/reset", { token: second, password: "autre-mdp-22" })).status, 400, "un seul usage");
  // L'appareil connecté avant le changement est déconnecté.
  assert.equal((await call("/api/sync", { changes: [], since: 0 }, adminToken)).status, 401);
  assert.equal((await call("/api/login", { email: "awa@atelier.ga", password: "motdepasse1", deviceId: "device-awa-0002" })).status, 401);
  const ok = await call("/api/login", { email: "awa@atelier.ga", password: "nouveau-mdp-1", deviceId: "device-awa-0002" });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.mustChangePassword, false);
  adminToken = ok.data.token;
});

test("mot de passe oublié : un lien expiré ou inventé est refusé", async () => {
  await call("/api/password/forgot", { email: "awa@atelier.ga" });
  const token = tokenOf(sent.at(-1)!);
  const db = env.DB as { prepare(q: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  await db.prepare(`UPDATE password_resets SET expires_at = ? WHERE used_at IS NULL`).bind("2000-01-01T00:00:00.000Z").run();
  assert.equal((await call("/api/password/reset", { token, password: "nouveau-mdp-2" })).status, 400);
  assert.equal((await call("/api/password/reset", { token: "x".repeat(43), password: "nouveau-mdp-2" })).status, 400);
});

test("mot de passe oublié : limité à 3 demandes par heure et par adresse, 10 par connexion", async () => {
  const before = sent.length;
  for (let i = 0; i < 3; i++) assert.equal((await call("/api/password/forgot", { email: "limite@atelier.ga" }, undefined, "203.0.113.9")).status, 200);
  assert.equal((await call("/api/password/forgot", { email: "limite@atelier.ga" }, undefined, "203.0.113.9")).status, 429);
  const ip = "203.0.113.77";
  for (let i = 0; i < 10; i++) await call("/api/password/forgot", { email: `p${i}@atelier.ga` }, undefined, ip);
  assert.equal((await call("/api/password/forgot", { email: "p99@atelier.ga" }, undefined, ip)).status, 429);
  assert.equal(sent.length, before, "comptes inconnus : aucun e-mail");
});

test("mot de passe oublié : la double authentification reste exigée après le changement", async () => {
  await resetLimits();
  const setup = await call("/api/me/2fa/setup", {}, adminToken);
  assert.equal(setup.status, 200);
  const db = env.DB as { prepare(q: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  // Double authentification active (sans passer par l'appli : on la marque active en base).
  await db.prepare(`UPDATE users SET totp_enabled = 1 WHERE email = ?`).bind("awa@atelier.ga").run();
  await call("/api/password/forgot", { email: "awa@atelier.ga" }, undefined, "198.51.100.50");
  assert.equal((await call("/api/password/reset", { token: tokenOf(sent.at(-1)!), password: "nouveau-mdp-3" })).status, 200);
  const r = await call("/api/login", { email: "awa@atelier.ga", password: "nouveau-mdp-3", deviceId: "device-awa-0003" });
  assert.equal(r.status, 401);
  assert.equal(r.data.otpRequired, true);
});

test("mot de passe oublié : un compte désactivé ne reçoit rien", async () => {
  await resetLimits();
  const before = sent.length;
  const db = env.DB as { prepare(q: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  await db.prepare(`UPDATE users SET active = 0 WHERE email = ?`).bind("awa@atelier.ga").run();
  assert.equal((await call("/api/password/forgot", { email: "awa@atelier.ga" }, undefined, "198.51.100.60")).status, 200);
  assert.equal(sent.length, before);
});
