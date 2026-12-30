import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import worker from "../src/worker/index.ts";
import { createLocalD1 } from "../dev/d1-local.ts";
import { createLocalR2 } from "../dev/r2-local.ts";
import { HlcClock } from "../src/shared/hlc.ts";
import { DATA_EPOCH, type Change, type SyncResponse } from "../src/shared/sync.ts";

const env = { DB: createLocalD1(":memory:", join(import.meta.dirname, "..", "migrations")), FILES: createLocalR2(), JWT_SECRET: "test-secret-0123456789-0123456789-abc" };

async function call(path: string, body?: unknown, token?: string) {
  const res = await worker.fetch(
    new Request(`http://local${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  return { status: res.status, data: (await res.json()) as any };
}

const DEV_A = "device-aaaa-0001";
const DEV_B = "device-bbbb-0002";
let tokenA = "";
let userIdA = "";
let tokenB = "";
const clockA = new HlcClock(DEV_A);
const clockB = new HlcClock(DEV_B);
const change = (clock: HlcClock, tbl: Change["tbl"], row: string, patch: Record<string, unknown>): Change => ({
  id: crypto.randomUUID(), tbl, row, patch, hlc: clock.tick(), device: clock.deviceId,
});

test("inscription : création de l'entreprise et de son administrateur, e-mail unique", async () => {
  const r = await call("/api/signup", { company: "Sodepsi", name: "Johann", email: "admin@sodepsi.ga", password: "motdepasse1", deviceId: DEV_A });
  assert.equal(r.status, 201);
  assert.equal(r.data.company.subscription.state, "trial");
  assert.equal(r.data.company.subscription.daysLeft, 30);
  tokenA = r.data.token;
  userIdA = r.data.user.id;
  const again = await call("/api/signup", { company: "X", name: "Y", email: "ADMIN@sodepsi.ga", password: "motdepasse1", deviceId: DEV_A });
  assert.equal(again.status, 409);
});

test("connexion : mauvais mot de passe refusé, deuxième appareil accepté", async () => {
  assert.equal((await call("/api/login", { email: "admin@sodepsi.ga", password: "faux-mdp-123", deviceId: DEV_B })).status, 401);
  const r = await call("/api/login", { email: "ADMIN@sodepsi.ga", password: "motdepasse1", deviceId: DEV_B });
  assert.equal(r.status, 200);
  tokenB = r.data.token;
  assert.equal((await call("/api/sync", { changes: [], since: 0 }, "jeton-bidon")).status, 401);
});

test("synchronisation : A envoie, B reçoit ; un renvoi après coupure ne crée pas de doublon", async () => {
  const c1 = change(clockA, "clients", "client-0001", { name: "Total Gabon", city: "Port-Gentil" });
  const push = await call("/api/sync", { changes: [c1], since: 0 }, tokenA);
  assert.deepEqual(push.data.accepted, [c1.id]);
  assert.equal(push.data.changes.length, 0, "A ne reçoit pas ses propres modifications");

  // Copie locale effacée (changement de compte sur le même appareil) : en rechargement,
  // le serveur renvoie aussi ce qui a été saisi depuis cet appareil.
  const rebuild: SyncResponse = (await call("/api/sync", { changes: [], since: 0, echo: true }, tokenA)).data;
  assert.deepEqual(rebuild.changes.map((c) => c.id), [c1.id], "rechargement : A retrouve ses propres saisies");

  const again = await call("/api/sync", { changes: [c1], since: push.data.cursor }, tokenA);
  assert.deepEqual(again.data.accepted, [c1.id]);

  const pull: SyncResponse = (await call("/api/sync", { changes: [], since: 0 }, tokenB)).data;
  assert.equal(pull.changes.length, 1, "une seule modification malgré le renvoi");
  assert.deepEqual(pull.changes[0].patch, { name: "Total Gabon", city: "Port-Gentil" });
});

test("conflit : deux appareils modifient le même client hors ligne, fusion champ par champ", async () => {
  // Hors ligne, chacun de son côté.
  const a = change(clockA, "clients", "client-0001", { phone: "+241 01 11 11 11" });
  const b1 = change(clockB, "clients", "client-0001", { city: "Libreville" });
  const b2 = change(clockB, "clients", "client-0001", { phone: "+241 02 22 22 22" });
  // B se reconnecte en premier, puis A.
  await call("/api/sync", { changes: [b1, b2], since: 0 }, tokenB);
  await call("/api/sync", { changes: [a], since: 0 }, tokenA);

  const rows = await env.DB.prepare(`SELECT data FROM records WHERE id = 'client-0001'`).all<{ data: string }>();
  const data = JSON.parse(rows.results[0].data);
  assert.equal(data.city, "Libreville");
  assert.equal(data.name, "Total Gabon");
  // Le téléphone retenu est celui de l'écriture la plus récente (horodatage HLC).
  assert.equal(data.phone, a.hlc > b2.hlc ? a.patch.phone : b2.patch.phone);
});

test("factures : numéros par blocs sans chevauchement, facture validée figée", async () => {
  const blockA = (await call("/api/numbers/reserve", { series: "FA-2026" }, tokenA)).data;
  const blockB = (await call("/api/numbers/reserve", { series: "FA-2026" }, tokenB)).data;
  assert.deepEqual([blockA.start, blockA.end, blockB.start, blockB.end], [1, 50, 51, 100]);

  const draft = change(clockA, "invoices", "invoice-0001", { status: "draft", client_id: "client-0001", lines: [{ label: "Audit", qty: 1, unitPrice: 500000, vatRate: 18 }] });
  const validate = change(clockA, "invoices", "invoice-0001", { status: "validated", number: "FA-2026-00001" });
  const r = await call("/api/sync", { changes: [draft, validate], since: 0 }, tokenA);
  assert.equal(r.data.accepted.length, 2);

  // B, resté hors ligne, avait modifié le brouillon : refusé, B reçoit l'état serveur.
  const late = change(clockB, "invoices", "invoice-0001", { lines: [] });
  const r2 = await call("/api/sync", { changes: [late], since: 0 }, tokenB);
  assert.equal(r2.data.rejected.length, 1);
  assert.match(r2.data.rejected[0].reason, /avoir/);
  assert.equal(r2.data.rejected[0].record.data.number, "FA-2026-00001");

  // Le paiement reste possible.
  const pay = change(clockB, "invoices", "invoice-0001", { paid_amount: 590000, payment_status: "paid" });
  assert.equal((await call("/api/sync", { changes: [pay], since: 0 }, tokenB)).data.accepted.length, 1);
});

test("sécurité : un appareil ne peut pas envoyer au nom d'un autre, horloge trop en avance refusée", async () => {
  const spoof = { ...change(clockA, "clients", "client-0002", { name: "X" }) };
  const r = await call("/api/sync", { changes: [spoof], since: 0 }, tokenB);
  assert.match(r.data.rejected[0].reason, /appareil/);
  const future = new HlcClock(DEV_B, () => Date.now() + 3 * 24 * 3600_000);
  const r2 = await call("/api/sync", { changes: [change(future, "clients", "client-0003", { name: "Y" })], since: 0 }, tokenB);
  assert.match(r2.data.rejected[0].reason, /horloge/);
});

test("utilisateurs : l'administrateur crée un commercial, qui ne peut pas créer d'utilisateur", async () => {
  const r = await call("/api/users", { name: "Awa", email: "awa@sodepsi.ga", role: "sales", password: "commercial1" }, tokenA);
  assert.equal(r.status, 201);
  const login = await call("/api/login", { email: "awa@sodepsi.ga", password: "commercial1", deviceId: "device-cccc-0003" });
  const r2 = await call("/api/users", { name: "Z", email: "z@sodepsi.ga", role: "admin", password: "zzzzzzzz1" }, login.data.token);
  assert.equal(r2.status, 403);
});

test("pagination : plus de 500 modifications reçues en plusieurs passes", async () => {
  const batch = (n: number) => Array.from({ length: n }, (_, i) => change(clockA, "tasks", `task-${String(i).padStart(6, "0")}`, { title: `Tâche ${i}` }));
  for (let i = 0; i < 3; i++) await call("/api/sync", { changes: batch(200), since: 0 }, tokenA);
  let since = 0;
  let received = 0;
  let passes = 0;
  for (;;) {
    const r: SyncResponse = (await call("/api/sync", { changes: [], since }, tokenB)).data;
    received += r.changes.filter((c) => c.tbl === "tasks").length;
    since = r.cursor;
    passes++;
    if (!r.more) break;
  }
  assert.equal(received, 600);
  assert.ok(passes >= 2);
});

test("utilisateurs : désactivation par l'administrateur, appareils révoqués aussitôt", async () => {
  const users = (await call("/api/users", undefined, tokenA)).data.users as { id: string; email: string }[];
  const awa = users.find((u) => u.email === "awa@sodepsi.ga")!;
  const login = await call("/api/login", { email: "awa@sodepsi.ga", password: "commercial1", deviceId: "device-dddd-0004" });
  assert.equal((await call("/api/sync", { changes: [], since: 0 }, login.data.token)).status, 200);
  assert.equal((await call("/api/users/update", { id: awa.id, active: false }, tokenA)).status, 200);
  const after = await call("/api/sync", { changes: [], since: 0 }, login.data.token);
  assert.equal(after.status, 401);
  assert.match(after.data.error, /révoqué/);
  assert.equal((await call("/api/login", { email: "awa@sodepsi.ga", password: "commercial1", deviceId: "device-dddd-0004" })).status, 401);
  // Réactivée : elle peut se reconnecter sur le même appareil.
  await call("/api/users/update", { id: awa.id, active: true, role: "accountant" }, tokenA);
  const back = await call("/api/login", { email: "awa@sodepsi.ga", password: "commercial1", deviceId: "device-dddd-0004" });
  assert.equal(back.data.user.role, "accountant");
  assert.equal((await call("/api/sync", { changes: [], since: 0 }, back.data.token)).status, 200);
});

test("droits : un commercial ne passe pas d'écriture comptable, un employé ne valide pas sa dépense", async () => {
  await call("/api/users", { name: "Paul", email: "paul@sodepsi.ga", role: "sales", password: "commercial2" }, tokenA);
  await call("/api/users", { name: "Léa", email: "lea@sodepsi.ga", role: "employee", password: "employee12" }, tokenA);
  const sales = (await call("/api/login", { email: "paul@sodepsi.ga", password: "commercial2", deviceId: "device-eeee-0005" })).data.token;
  const empLogin = (await call("/api/login", { email: "lea@sodepsi.ga", password: "employee12", deviceId: "device-ffff-0006" })).data;
  const emp = empLogin.token;
  const salesClock = new HlcClock("device-eeee-0005");
  const empClock = new HlcClock("device-ffff-0006");

  const od = change(salesClock, "journal_entries", "od-000001", { date: "2026-10-01", lines: [] });
  assert.match((await call("/api/sync", { changes: [od], since: 0 }, sales)).data.rejected[0].reason, /rôle|réservées/);

  const selfApproved = change(empClock, "expenses", "dep-000001", { date: "2026-10-01", amount: 5000, status: "approved", created_by: "x" });
  assert.match((await call("/api/sync", { changes: [selfApproved], since: 0 }, emp)).data.rejected[0].reason, /direction/);
  const pending = change(empClock, "expenses", "dep-000002", { date: "2026-10-01", amount: 5000, status: "pending", created_by: empLogin.user.id });
  assert.equal((await call("/api/sync", { changes: [pending], since: 0 }, emp)).data.accepted.length, 1);
  // Une fois validée par la direction, l'employée ne peut plus la modifier ni la supprimer.
  const approve = change(clockA, "expenses", "dep-000002", { status: "approved" });
  assert.equal((await call("/api/sync", { changes: [approve], since: 0 }, tokenA)).data.accepted.length, 1);
  const edit = change(empClock, "expenses", "dep-000002", { amount: 50000 });
  assert.match((await call("/api/sync", { changes: [edit], since: 0 }, emp)).data.rejected[0].reason, /déjà validée/);
  const drop = change(empClock, "expenses", "dep-000002", { _deleted: true });
  assert.match((await call("/api/sync", { changes: [drop], since: 0 }, emp)).data.rejected[0].reason, /déjà validée/);
  // Sans statut, une dépense passerait pour validée en comptabilité : refusée hors direction.
  const noStatus = change(salesClock, "expenses", "dep-000003", { date: "2026-10-01", amount: 5000 });
  assert.match((await call("/api/sync", { changes: [noStatus], since: 0 }, sales)).data.rejected[0].reason, /propre nom|validation/);
  // Un commercial ne modifie pas la dépense d'une autre personne.
  const other = change(salesClock, "expenses", "dep-000002", { amount: 1 });
  assert.match((await call("/api/sync", { changes: [other], since: 0 }, sales)).data.rejected[0].reason, /autre utilisateur/);
  const client = change(empClock, "clients", "client-9999", { name: "X" });
  assert.match((await call("/api/sync", { changes: [client], since: 0 }, emp)).data.rejected[0].reason, /rôle/);
});

test("clôture : plus aucune modification datée dans une période clôturée", async () => {
  const close = change(clockA, "settings", "company", { closed_until: "2026-01-31" });
  assert.equal((await call("/api/sync", { changes: [close], since: 0 }, tokenA)).data.accepted.length, 1);
  const inClosed = change(clockA, "expenses", "dep-closed-1", { date: "2026-01-15", amount: 1000, status: "approved" });
  const r = await call("/api/sync", { changes: [inClosed], since: 0 }, tokenA);
  assert.match(r.data.rejected[0].reason, /clôturée jusqu'au 31\/01\/2026/);
  const open = change(clockA, "expenses", "dep-open-1", { date: "2026-02-01", amount: 1000, status: "approved" });
  assert.equal((await call("/api/sync", { changes: [open], since: 0 }, tokenA)).data.accepted.length, 1);
  // Déplacer une dépense ouverte vers la période clôturée est aussi refusé.
  const move = change(clockA, "expenses", "dep-open-1", { date: "2026-01-20" });
  assert.equal((await call("/api/sync", { changes: [move], since: 0 }, tokenA)).data.rejected.length, 1);
});

test("lecture : chaque rôle ne reçoit que ses données", async () => {
  // Paul (commercial) et Léa (employée) ont été créés plus haut.
  const sales = (await call("/api/login", { email: "paul@sodepsi.ga", password: "commercial2", deviceId: "device-eeee-0005" })).data.token;
  const empLogin = (await call("/api/login", { email: "lea@sodepsi.ga", password: "employee12", deviceId: "device-ffff-0006" })).data;
  const emp = empLogin.token;
  const own = change(new HlcClock("device-ffff-0006"), "expenses", "dep-lea-0001", { date: "2026-10-03", amount: 3000, status: "pending", created_by: empLogin.user.id });
  assert.equal((await call("/api/sync", { changes: [own], since: 0 }, emp)).data.accepted.length, 1);
  const od = change(clockA, "journal_entries", "od-lecture-1", { date: "2026-10-02", label: "Capital", lines: [] });
  const adminExpense = change(clockA, "expenses", "dep-admin-1", { date: "2026-10-02", amount: 7000, status: "approved", created_by: "admin-x" });
  await call("/api/sync", { changes: [od, adminExpense], since: 0 }, tokenA);

  const pull = async (token: string) => {
    const all: Change[] = [];
    let since = 0;
    for (;;) {
      const r: SyncResponse = (await call("/api/sync", { changes: [], since }, token)).data;
      all.push(...r.changes);
      since = r.cursor;
      if (!r.more) return { changes: all, role: r.role };
    }
  };
  const s = await pull(sales);
  assert.equal(s.role, "sales");
  assert.ok(s.changes.some((c) => c.tbl === "clients"));
  assert.ok(!s.changes.some((c) => c.tbl === "journal_entries"), "pas d'écritures comptables");
  assert.ok(!s.changes.some((c) => c.row === "dep-admin-1"), "pas les dépenses des autres");

  const e = await pull(emp);
  const tables = new Set(e.changes.map((c) => c.tbl));
  assert.ok(!tables.has("clients") && !tables.has("invoices") && !tables.has("journal_entries"));
  // Ses propres modifications ne lui reviennent pas (même appareil) : on vérifie depuis un 2e appareil.
  const emp2 = (await call("/api/login", { email: "lea@sodepsi.ga", password: "employee12", deviceId: "device-ffff-0007" })).data.token;
  const e2 = await pull(emp2);
  assert.ok(e2.changes.some((c) => c.row === "dep-lea-0001"), "sa propre dépense");
  assert.ok(!e2.changes.some((c) => c.row === "dep-admin-1"));
  assert.ok(tables.has("tasks"));
});

test("justificatifs : envoi idempotent, lecture limitée à l'entreprise", async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);
  const put = (token: string, type = "image/jpeg") => worker.fetch(new Request("http://local/api/files/rcpt-00000001", {
    method: "PUT", headers: { "content-type": type, authorization: `Bearer ${token}` }, body: bytes,
  }), env);
  assert.equal((await put(tokenA)).status, 201);
  assert.equal((await put(tokenA)).status, 201, "renvoi sans erreur");
  assert.equal((await put(tokenA, "text/html")).status, 415);
  const get = await worker.fetch(new Request("http://local/api/files/rcpt-00000001", { headers: { authorization: `Bearer ${tokenB}` } }), env);
  assert.equal(get.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(new Uint8Array(await get.arrayBuffer()), bytes);
  const anon = await worker.fetch(new Request("http://local/api/files/rcpt-00000001"), env);
  assert.equal(anon.status, 401);
});

test("projets (CA1.4, CA1.5) : aucun montant envoyé à l'employé, historique compris ; Terminé réservé au chef de projet", async () => {
  const lea = (await call("/api/login", { email: "lea@sodepsi.ga", password: "employee12", deviceId: "device-ffff-0008" })).data;
  const leaClock = new HlcClock("device-ffff-0008");
  // Ancien projet (montants dans `projects`), puis reprise dans les tables protégées.
  const pushA = (changes: Change[]) => call("/api/sync", { changes, since: 0 }, tokenA);
  const first = await pushA([
    change(clockA, "projects", "prj-secret", { name: "Rénovation BGFI", status: "active", budget: 18_000_000, hourly_rate: 25_000, cost_rate: 9_000 }),
    change(clockA, "projects", "prj-secret", { budget: 19_000_000 }),
    change(clockA, "project_finance", "fin-prj-secret", { project_id: "prj-secret", legacy_budget: 19_000_000, hourly_rate: 25_000, cost_rate: 9_000 }),
    change(clockA, "cost_rates", `cr-tm-${lea.user.id}`, { team_member_id: `tm-${lea.user.id}`, hourly_cost: 3_500 }),
    change(clockA, "cost_rates", "cr-company", { hourly_cost: 4_000 }),
    // Lot 4 : budget par poste et révision tracée (montants retirés de la décision).
    change(clockA, "budget_lines", "bl-prj-secret-all-labour", { project_id: "prj-secret", stage_id: "", poste: "labour", amount: 9_800_000, hours: 1225 }),
    change(clockA, "project_decisions", "dec-rev-1", { project_id: "prj-secret", kind: "budget_revised", comment: "Avenant accepté", decided_by: userIdA, decided_at: "2026-11-24T10:00:00Z", old_value: { budget: { "bl-prj-secret-all-labour": 9_800_000 }, total: 9_800_000 }, new_value: { budget: { "bl-prj-secret-all-labour": 10_240_000 }, total: 10_240_000 }, snapshot: { cfe: 10_240_000 } }),
    change(clockA, "team_members", `tm-${lea.user.id}`, { user_id: lea.user.id, name: "Léa", active: true }),
    change(clockA, "tasks", "tsk-review", { project_id: "prj-secret", title: "Cloisons", status: "review", assignee_id: `tm-${lea.user.id}` }),
  ]);

  assert.deepEqual(first.data.rejected, [], "budget et révision acceptés pour la direction");
  const all: Change[] = [];
  let since = 0;
  for (;;) {
    const r: SyncResponse = (await call("/api/sync", { changes: [], since }, lea.token)).data;
    assert.equal(r.dataEpoch, DATA_EPOCH);
    all.push(...r.changes);
    since = r.cursor;
    if (!r.more) break;
  }
  const raw = JSON.stringify(all);
  for (const field of ["budget", "hourly_rate", "cost_rate", "hourly_cost", "legacy_budget"]) assert.ok(!raw.includes(`"${field}"`), `${field} absent de la réponse`);
  assert.ok(!all.some((c) => c.tbl === "project_finance" || c.tbl === "cost_rates" || c.tbl === "budget_lines"));
  assert.ok(!raw.includes("9800000") && !raw.includes("10240000") && !raw.includes("old_value") && !raw.includes("new_value"), "aucun montant de budget ni de révision");
  assert.ok(all.some((c) => c.row === "prj-secret" && c.patch.name === "Rénovation BGFI"), "le projet reste visible, sans montant");
  assert.ok(all.some((c) => c.tbl === "team_members"), "l'annuaire est lisible");

  // Une écriture refusée ne renvoie pas non plus les montants.
  const forced = await call("/api/sync", { changes: [change(leaClock, "projects", "prj-secret", { name: "X" })], since }, lea.token);
  assert.ok(forced.data.rejected[0].record);
  assert.equal(forced.data.rejected[0].record.data.budget, undefined);

  // CA1.5 : passage forcé à Terminé refusé pour l'employé, accepté pour le chef de projet.
  const done = await call("/api/sync", { changes: [change(leaClock, "tasks", "tsk-review", { status: "done" })], since }, lea.token);
  assert.match(done.data.rejected[0].reason, /Terminé/);
  const back = await call("/api/sync", { changes: [change(leaClock, "tasks", "tsk-review", { status: "doing" })], since }, lea.token);
  assert.equal(back.data.accepted.length, 1, "il peut reprendre sa tâche");
  // Désignée cheffe de ce projet dans l'équipe, elle contrôle.
  await pushA([change(clockA, "project_members", `pm-prj-secret-tm-${lea.user.id}`, { project_id: "prj-secret", team_member_id: `tm-${lea.user.id}`, user_id: lea.user.id, name: "Léa", role: "manager" })]);
  const lead = await call("/api/sync", { changes: [change(leaClock, "tasks", "tsk-review", { status: "done" })], since }, lea.token);
  assert.equal(lead.data.accepted.length, 1);

  // Le chef de projet (rôle Gestia) ne reçoit que le coût moyen.
  await call("/api/users", { name: "Ornella", email: "ornella@sodepsi.ga", role: "project_manager", password: "chefprojet1" }, tokenA);
  const pm = (await call("/api/login", { email: "ornella@sodepsi.ga", password: "chefprojet1", deviceId: "device-gggg-0009" })).data.token;
  const pmAll: Change[] = [];
  since = 0;
  for (;;) {
    const r: SyncResponse = (await call("/api/sync", { changes: [], since }, pm)).data;
    pmAll.push(...r.changes);
    since = r.cursor;
    if (!r.more) break;
  }
  assert.deepEqual(pmAll.filter((c) => c.tbl === "cost_rates").map((c) => c.row), ["cr-company"]);
  assert.ok(pmAll.some((c) => c.tbl === "project_finance"), "marge et budget du projet visibles");
});

test("projets lot 3 (CA3.4, CA3.5) : la première validation fait foi sur le serveur ; responsable sans délégation refusé", async () => {
  const me = (await call("/api/login", { email: "admin@sodepsi.ga", password: "motdepasse1", deviceId: DEV_A })).data;
  const tA = me.token;
  const tB = (await call("/api/login", { email: "admin@sodepsi.ga", password: "motdepasse1", deviceId: DEV_B })).data.token;
  const uid = me.user.id as string;
  const now = new Date().toISOString();
  await call("/api/sync", { since: 0, changes: [
    change(clockA, "projects", "prj-l3", { name: "Réfection des bureaux", status: "active", client_id: "client-0001", billing: "stages" }),
    change(clockA, "project_stages", "stg-l3-1", { project_id: "prj-l3", name: "Démarrage", rank: 1, kind: "start", billing_pct: 30 }),
    change(clockA, "project_stages", "stg-l3-2", { project_id: "prj-l3", name: "Réalisation", rank: 2, billing_pct: 70 }),
  ] }, tA);
  const approval = (clock: HlcClock, id: string, stageId: string) => change(clock, "project_decisions", id, {
    project_id: "prj-l3", stage_id: stageId, kind: "stage_approved", decided_by: uid, decided_by_name: "Johann", decided_at: now,
  });
  // CA3.7 : Réalisation avant Démarrage, refusée.
  const early = await call("/api/sync", { since: 0, changes: [approval(clockA, "dec-early", "stg-l3-2")] }, tA);
  assert.match(early.data.rejected[0].reason, /validez d'abord l'étape Démarrage/);
  // A valide Démarrage, avec sa facture de jalon.
  const invoice = (clock: HlcClock, decisionId: string) => change(clock, "invoices", "fa-jalon-stg-l3-1-1", { status: "draft", project_id: "prj-l3", stage_id: "stg-l3-1", decision_id: decisionId, origin: "stage", client_id: "client-0001", lines: [] });
  const a = await call("/api/sync", { since: 0, changes: [approval(clockA, "dec-a", "stg-l3-1"), invoice(clockA, "dec-a")] }, tA);
  assert.equal(a.data.accepted.length, 2);
  // B, resté hors ligne, avait validé aussi, avec une réserve et la même facture : tout est refusé.
  const b = await call("/api/sync", { since: 0, changes: [
    { ...approval(clockB, "dec-b", "stg-l3-1"), patch: { ...approval(clockB, "dec-b", "stg-l3-1").patch, kind: "stage_approved_with_reserves", reserves: "Joint" } },
    change(clockB, "tasks", "tsk-res-dec-b-1", { project_id: "prj-l3", stage_id: "stg-l3-2", title: "Joint", kind: "reserve", decision_id: "dec-b", status: "todo" }),
    invoice(clockB, "dec-b"),
  ] }, tB);
  assert.equal(b.data.accepted.length, 0);
  assert.match(b.data.rejected[0].reason, /^cette étape est déjà validée par Johann le /);
  assert.match(b.data.rejected[1].reason, /n'a pas été enregistrée/);
  assert.equal(b.data.rejected[2].reason, "cette étape a déjà sa facture");
  assert.equal(b.data.rejected[2].record.data.decision_id, "dec-a", "l'appareil B reprend la facture de A : une seule facture de jalon");
  // R1 : la décision ne se modifie pas.
  const edit = await call("/api/sync", { since: 0, changes: [change(clockA, "project_decisions", "dec-a", { comment: "x" })] }, tA);
  assert.match(edit.data.rejected[0].reason, /ne peut plus être modifiée/);

  // CA3.5 : un chef de projet responsable du projet, sans délégation, ne valide pas ; avec la case, si.
  const pm = (await call("/api/login", { email: "ornella@sodepsi.ga", password: "chefprojet1", deviceId: "device-gggg-0009" })).data;
  const pmClock = new HlcClock("device-gggg-0009");
  await call("/api/sync", { since: 0, changes: [change(clockA, "project_members", `pm-prj-l3-tm-${pm.user.id}`, { project_id: "prj-l3", team_member_id: `tm-${pm.user.id}`, user_id: pm.user.id, name: "Ornella", role: "manager" })] }, tA);
  const pmDecision = () => change(pmClock, "project_decisions", `dec-pm-${crypto.randomUUID().slice(0, 8)}`, { project_id: "prj-l3", stage_id: "stg-l3-2", kind: "stage_approved", decided_by: pm.user.id, decided_by_name: "Ornella", decided_at: new Date().toISOString() });
  const refused = await call("/api/sync", { since: 0, changes: [pmDecision()] }, pm.token);
  assert.equal(refused.data.rejected[0].reason, "vous ne pouvez pas valider les étapes de ce projet");
  const selfDelegate = await call("/api/sync", { since: 0, changes: [change(pmClock, "projects", "prj-l3", { manager_can_validate: true })] }, pm.token);
  assert.match(selfDelegate.data.rejected[0].reason, /qui valide les étapes/);
  await call("/api/sync", { since: 0, changes: [change(clockA, "projects", "prj-l3", { manager_can_validate: true })] }, tA);
  const delegated = await call("/api/sync", { since: 0, changes: [pmDecision()] }, pm.token);
  assert.equal(delegated.data.accepted.length, 1);
});

test("projets lot 5 : une tâche modifiée par l'API garde son historique ; commentaire signé par le jeton", async () => {
  const signup = await call("/api/signup", { company: "IDO", name: "Jimmy", email: "jimmy@ido.ga", password: "motdepasse1", deviceId: "device-ido0-0010" });
  const admin = signup.data.token;
  const key = await call("/api/keys", { name: "Agent de pilotage", scopes: { projects: "rw", tasks: "rw", task_comments: "rw", task_events: "r" } }, admin);
  assert.equal(key.status, 200);
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await worker.fetch(new Request(`http://local/api/v1/${path}`, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${key.data.token}` }, body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    return { status: res.status, data: (await res.json()) as any };
  };
  assert.equal((await api("PATCH", "projects/prj-ido-pilotage", { name: "IDO – Pilotage", status: "active" })).status, 201);
  assert.equal((await api("PATCH", "tasks/trello-abc123", { project_id: "prj-ido-pilotage", title: "Renouveler le certificat", status: "todo", category_id: "cat-securite" })).status, 201);
  assert.equal((await api("PATCH", "tasks/trello-abc123", { status: "doing", due_date: "2026-11-30" })).status, 200);
  const events = (await api("GET", "task_events")).data.items;
  assert.deepEqual(events.map((e: any) => e.kind).sort(), ["due_changed", "moved"]);
  assert.ok(events.every((e: any) => e.task_id === "trello-abc123" && e.via === "api"));
  const userId = signup.data.user.id;
  const c = await api("PATCH", "task_comments/cmt-agent-1", { task_id: "trello-abc123", project_id: "prj-ido-pilotage", body: "Mise à jour de 7 h 50 : certificat commandé.", author_id: userId, author_name: "Agent", created_at: new Date().toISOString() });
  assert.equal(c.status, 201);
  const forged = await api("PATCH", "task_comments/cmt-agent-2", { task_id: "trello-abc123", body: "x", author_id: "quelqu-un-d-autre", created_at: new Date().toISOString() });
  assert.equal(forged.status, 422);
  // Catégories non ouvertes à ce jeton : refus.
  assert.equal((await api("GET", "task_categories")).status, 403);
});
