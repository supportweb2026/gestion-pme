/**
 * Force de vente : attribution des ventes, fiches agents et lecture limitée des agents
 * commerciaux, vérifiées sur le serveur (Worker + base locale).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import worker from "../src/worker/index.ts";
import { createLocalD1 } from "../dev/d1-local.ts";
import { createLocalR2 } from "../dev/r2-local.ts";
import { HlcClock } from "../src/shared/hlc.ts";
import type { Change, SyncResponse } from "../src/shared/sync.ts";
import { agentTarget, attributedAgent, checkAgentPatch, hrDeadlines } from "../src/shared/sales.ts";

const env = { DB: createLocalD1(":memory:", join(import.meta.dirname, "..", "migrations")), FILES: createLocalR2(), JWT_SECRET: "test-secret-0123456789-0123456789-abc" };

async function call(path: string, body?: unknown, token?: string) {
  const res = await worker.fetch(new Request(`http://local${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  return { status: res.status, data: (await res.json()) as any };
}
const ch = (clock: HlcClock, tbl: Change["tbl"], row: string, patch: Record<string, unknown>): Change => ({ id: crypto.randomUUID(), tbl, row, patch, hlc: clock.tick(), device: clock.deviceId });
async function pull(token: string) {
  const all: Change[] = [];
  let since = 0;
  for (;;) {
    const r: SyncResponse = (await call("/api/sync", { changes: [], since }, token)).data;
    all.push(...r.changes);
    since = r.cursor;
    if (!r.more) return all;
  }
}
async function login(email: string, password: string, deviceId: string) {
  const r = await call("/api/login", { email, password, deviceId });
  return { token: r.data.token as string, id: r.data.user.id as string, clock: new HlcClock(deviceId) };
}

test("calculs : attribution, objectif, échéances RH, contrôle de fiche", () => {
  const clients = new Map([["c1", { data: { agent_id: "ag-1" } }]]);
  const of = (id: string) => clients.get(id);
  assert.equal(attributedAgent({ data: { client_id: "c1" } }, of), "ag-1");
  assert.equal(attributedAgent({ data: { client_id: "c1", agent_id: "ag-2" } }, of), "ag-2");
  assert.equal(attributedAgent({ data: { client_id: "c9" } }, of), "");
  assert.equal(agentTarget({ data: { targets: { 2026: 120_000_000 } } }, 2026), 120_000_000);
  assert.equal(agentTarget({ data: {} }, 2026), 0);
  const d = hrDeadlines({ data: { contract_type: "cdd", contract_end: "2027-02-01", trial_end: "2026-12-01", hr_deadlines: [{ label: "Visite médicale", date: "2027-01-10" }, { label: "", date: "2027-01-01" }] } });
  assert.deepEqual(d.map((x) => x.label), ["Fin de la période d'essai", "Visite médicale", "Fin du CDD"]);
  assert.equal(checkAgentPatch({ hire_date: "2026-13" }), "date invalide sur la fiche agent");
  assert.equal(checkAgentPatch({ contract_type: "xx" }), "type de contrat inconnu");
  assert.equal(checkAgentPatch({ targets: { "2026": -1 } }), "objectifs commerciaux invalides");
  assert.equal(checkAgentPatch({ first_name: "Awa", targets: { "2026": 1000 }, hr_deadlines: [{ label: "x", date: "2027-01-01" }] }), null);
});

test("serveur : directeur commercial, agents, attribution et lecture limitée", async () => {
  const signup = await call("/api/signup", { company: "Sodepsi", name: "Jimmy", email: "dg@sodepsi.ga", password: "motdepasse1", deviceId: "dev-admin-0001" });
  const admin = { token: signup.data.token as string, clock: new HlcClock("dev-admin-0001") };
  for (const [name, email, role, pw] of [["Marc", "dm@sodepsi.ga", "sales_manager", "directeur1"], ["Awa", "awa@sodepsi.ga", "sales", "commercial1"], ["Paul", "paul@sodepsi.ga", "sales", "commercial2"], ["Léa", "lea@sodepsi.ga", "project_manager", "chefprojet1"]]) {
    assert.equal((await call("/api/users", { name, email, role, password: pw }, admin.token)).status, 201);
  }
  const dm = await login("dm@sodepsi.ga", "directeur1", "dev-dm-000001");
  const awa = await login("awa@sodepsi.ga", "commercial1", "dev-awa-00001");
  const paul = await login("paul@sodepsi.ga", "commercial2", "dev-paul-0001");
  const pm = await login("lea@sodepsi.ga", "chefprojet1", "dev-lea-00001");
  const push = async (who: { token: string }, changes: Change[]) => (await call("/api/sync", { changes, since: 0 }, who.token)).data as SyncResponse;

  // Le directeur commercial crée les fiches et répartit les clients ; un agent ne le peut pas.
  let r = await push(dm, [
    ch(dm.clock, "agents", "ag-awa", { first_name: "Awa", last_name: "Ndong", user_id: awa.id, contract_type: "cdd", contract_end: "2027-02-01", targets: { "2026": 50_000_000 } }),
    ch(dm.clock, "agents", "ag-paul", { first_name: "Paul", last_name: "Mba", user_id: paul.id, contract_type: "cdi" }),
    ch(dm.clock, "clients", "cli-a", { name: "Client d'Awa", agent_id: "ag-awa" }),
    ch(dm.clock, "clients", "cli-p", { name: "Client de Paul", agent_id: "ag-paul" }),
  ]);
  assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
  r = await push(awa, [ch(awa.clock, "agents", "ag-x", { first_name: "Moi" }), ch(awa.clock, "clients", "cli-p", { agent_id: "ag-awa" })]);
  assert.deepEqual(r.rejected.map((x) => x.reason), ["votre rôle ne permet pas cette modification", "le chef de marque d'un client est choisi par la direction commerciale"]);
  assert.equal(r.rejected[1].record?.data.agent_id, "ag-paul", "la fiche client (répertoire lisible) revient inchangée");
  r = await push(dm, [ch(dm.clock, "agents", "ag-bad", { hire_date: "demain" })]);
  assert.equal(r.rejected[0]?.reason, "date invalide sur la fiche agent");

  // Attribution posée par un agent : celle du client, ou du document d'origine ; pas une autre.
  r = await push(awa, [
    ch(awa.clock, "quotes", "dv-awa-1", { client_id: "cli-a", agent_id: "ag-awa", status: "draft", created_by: awa.id, lines: [] }),
    ch(awa.clock, "quotes", "dv-awa-2", { client_id: "cli-p", agent_id: "ag-awa", status: "draft", created_by: awa.id, lines: [] }),
    ch(awa.clock, "quotes", "dv-awa-3", { client_id: "cli-p", agent_id: "ag-paul", status: "draft", created_by: awa.id, lines: [] }),
  ]);
  assert.deepEqual(r.rejected.map((x) => x.reason), ["attribution des ventes réservée à la direction commerciale"]);
  r = await push(dm, [
    ch(dm.clock, "quotes", "dv-dm-1", { client_id: "cli-p", agent_id: "ag-awa", status: "draft", created_by: dm.id, lines: [] }),
    ch(dm.clock, "invoices", "fa-p-1", { client_id: "cli-p", status: "draft", created_by: dm.id, lines: [] }),
    ch(dm.clock, "payments", "pay-p-1", { invoice_id: "fa-p-1", amount: 1000, date: "2026-12-01", created_by: dm.id }),
  ]);
  assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
  // Facture tirée du devis réattribué à Awa : Paul la crée en reprenant l'agent du devis.
  r = await push(paul, [ch(paul.clock, "invoices", "fa-from-dv", { client_id: "cli-p", quote_id: "dv-dm-1", agent_id: "ag-awa", status: "draft", created_by: paul.id, lines: [] })]);
  assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));

  const rows = (changes: Change[], tbl: string) => new Set(changes.filter((c) => c.tbl === tbl).map((c) => c.row));
  const seenAwa = await pull((await login("awa@sodepsi.ga", "commercial1", "dev-awa-00002")).token);
  assert.deepEqual([...rows(seenAwa, "quotes")].sort(), ["dv-awa-1", "dv-awa-3", "dv-dm-1"], "ses devis : créés par elle ou attribués à elle");
  assert.deepEqual([...rows(seenAwa, "invoices")], ["fa-from-dv"]);
  assert.equal(rows(seenAwa, "payments").size, 0, "pas les encaissements des clients de Paul");
  assert.deepEqual([...rows(seenAwa, "agents")], ["ag-awa"], "sa fiche seulement");
  assert.ok(rows(seenAwa, "clients").has("cli-p"), "le répertoire reste visible");

  const seenPaul = await pull((await login("paul@sodepsi.ga", "commercial2", "dev-paul-0002")).token);
  assert.deepEqual([...rows(seenPaul, "invoices")].sort(), ["fa-from-dv", "fa-p-1"]);
  assert.deepEqual([...rows(seenPaul, "payments")], ["pay-p-1"], "l'encaissement suit sa facture");
  assert.ok(!rows(seenPaul, "quotes").has("dv-dm-1"), "devis de son client réattribué à Awa");

  const seenDm = await pull((await login("dm@sodepsi.ga", "directeur1", "dev-dm-000002")).token);
  assert.equal(rows(seenDm, "quotes").size, 3, "tous les devis (le 2e d'Awa a été refusé)");
  assert.equal(rows(seenDm, "agents").size, 2);
  const seenPm = await pull(pm.token);
  assert.equal(rows(seenPm, "agents").size, 0, "le chef de projet ne lit pas les fiches agents");

  // L'objectif mensuel de l'entreprise n'est pas envoyé à un agent.
  await push(admin, [ch(admin.clock, "settings", "company", { monthly_target: 9_000_000, name: "Sodepsi" })]);
  const after = await pull((await login("awa@sodepsi.ga", "commercial1", "dev-awa-00003")).token);
  assert.ok(after.filter((c) => c.tbl === "settings").every((c) => !("monthly_target" in c.patch)));
});
