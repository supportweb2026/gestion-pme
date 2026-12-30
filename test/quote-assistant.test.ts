/**
 * Assistant devis : présélection, lecture locale, contrôle des réponses du modèle et
 * route du serveur (droits, plafond du jour, service absent ou en panne).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import worker from "../src/worker/index.ts";
import { createLocalD1 } from "../dev/d1-local.ts";
import { createLocalR2 } from "../dev/r2-local.ts";
import {
  checkCandidates, DAILY_AI_REQUESTS, localDraft, nameScore, sanitizeDraft, shortlist, systemPrompt, type Candidates,
} from "../src/shared/quoteAssistant.ts";

const cand: Candidates = {
  clients: [{ id: "cli-sob", name: "Sobraga" }, { id: "cli-tot", name: "Total Gabon" }, { id: "cli-com", name: "Comilog" }],
  articles: [
    { id: "art-photo", label: "Reportage photo", price: 250_000, unit: "jour" },
    { id: "art-aff", label: "Affiche A2", price: 15_000 },
    { id: "art-cm", label: "Community management mensuel", price: 400_000 },
  ],
};

test("lecture locale : client, produits, quantités, remise", () => {
  assert.ok(nameScore("Total Gabon", "devis pour total gabon svp") > 1);
  assert.ok(nameScore("Sobraga", "un devis pour Sobraga") > 1);
  const d = localDraft("Devis pour Sobraga : 3 jours de reportage photo et 20 affiches A2, remise 10 %", cand);
  assert.equal(d.clientId, "cli-sob");
  assert.deepEqual(d.lines.map((l) => [l.articleId, l.qty, l.discount]), [["art-photo", 3, 10], ["art-aff", 20, 10]]);
  assert.deepEqual(d.questions, []);
  const vague = localDraft("un devis stp", cand);
  assert.equal(vague.clientId, null);
  assert.equal(vague.questions.length, 2);
  // Un second message complète le brouillon.
  const next = localDraft("ajoute le community management", cand, d);
  assert.equal(next.clientId, "cli-sob");
  assert.deepEqual(next.lines.map((l) => l.articleId), ["art-photo", "art-aff", "art-cm"]);
});

test("présélection : les plus proches d'abord, bornée", () => {
  const many: Candidates = { clients: Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, name: `Client ${i}` })).concat([{ id: "sob", name: "Sobraga" }]), articles: cand.articles };
  const s = shortlist("devis pour Sobraga", many);
  assert.equal(s.clients.length, 15);
  assert.equal(s.clients[0].id, "sob");
});

test("réponse du modèle : identifiants inconnus écartés, valeurs bornées", () => {
  const d = sanitizeDraft({
    client_id: "cli-inconnu",
    lines: [
      { article_id: "art-photo", label: "ignoré", qty: 3, unit_price: null, discount: 150 },
      { article_id: "art-pirate", label: "Sans prix", qty: 1, unit_price: null, discount: null },
      { article_id: null, label: "Drone (hors catalogue)", qty: "2", unit_price: 80_000, discount: null },
      { article_id: "art-aff", label: "", qty: -4, unit_price: -5, discount: 5 },
    ],
    subject: "Campagne",
    questions: ["Pour quel client ?", 3, "", "a", "b"],
    reply: "Voici.",
  }, cand);
  assert.equal(d.clientId, null);
  assert.deepEqual(d.lines.map((l) => [l.articleId, l.label, l.qty, l.unitPrice, l.discount]), [
    ["art-photo", "Reportage photo", 3, null, null],
    [null, "Drone (hors catalogue)", 2, 80_000, null],
    ["art-aff", "Affiche A2", 1, null, 5],
  ]);
  assert.deepEqual(d.questions, ["Pour quel client ?", "a", "b"]);
  assert.equal(sanitizeDraft("pas du json", cand).lines.length, 0);
  assert.match(systemPrompt(cand, null), /cli-sob : Sobraga/);
  assert.equal(typeof checkCandidates({ clients: [{ id: "x y", name: "?" }], articles: [] }), "string");
  assert.equal(typeof checkCandidates({ clients: Array.from({ length: 16 }, (_, i) => ({ id: `c${i}`, name: "n" })), articles: [] }), "string");
});

test("serveur : droits, service absent, réponse contrôlée, plafond du jour", async () => {
  let calls = 0;
  let reply: unknown = { response: { client_id: "cli-tot", lines: [{ article_id: "art-aff", label: "Affiche A2", qty: 50, unit_price: null, discount: null }], subject: "", questions: [], reply: "Devis prêt." } };
  const AI = { run: async (_model: string, input: Record<string, unknown>) => {
    calls++;
    assert.ok(Array.isArray(input.messages));
    if (reply instanceof Error) throw reply;
    return reply;
  } };
  const env: Record<string, unknown> = { DB: createLocalD1(":memory:", join(import.meta.dirname, "..", "migrations")), FILES: createLocalR2(), JWT_SECRET: "test-secret-0123456789-0123456789-abc" };
  const call = async (path: string, body?: unknown, token?: string) => {
    const res = await worker.fetch(new Request(`http://local${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env as never);
    return { status: res.status, data: (await res.json()) as any };
  };
  const signup = await call("/api/signup", { company: "Sodepsi", name: "Jimmy", email: "dg@sodepsi.ga", password: "motdepasse1", deviceId: "dev-admin-0001" });
  const token = signup.data.token as string;
  assert.equal((await call("/api/users", { name: "Eli", email: "eli@sodepsi.ga", role: "employee", password: "employe123" }, token)).status, 201);
  const emp = (await call("/api/login", { email: "eli@sodepsi.ga", password: "employe123", deviceId: "dev-emp-00001" })).data.token as string;
  const ask = (t: string, message = "50 affiches pour Total") => call("/api/assistant/devis", { message, candidates: cand, draft: null, history: [] }, t);

  assert.equal((await call("/api/assistant/devis", { message: "x", candidates: cand })).status, 401, "connexion requise");
  assert.equal((await ask(token)).status, 503, "service absent : l'appareil prend le relais");
  env.AI = AI;
  assert.equal((await ask(emp)).status, 403, "un employé ne fait pas de devis");
  assert.equal((await ask(token, "")).status, 400);
  assert.equal((await call("/api/assistant/devis", { message: "x", candidates: { clients: "non", articles: [] } }, token)).status, 400);

  const ok = await ask(token);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.draft.clientId, "cli-tot");
  assert.equal(ok.data.draft.lines[0].qty, 50);

  reply = { response: "{\"client_id\":\"cli-sob\",\"lines\":[],\"subject\":\"\",\"questions\":[\"Quels produits ?\"],\"reply\":\"Pour Sobraga.\"}" };
  const asText = await ask(token, "pour Sobraga");
  assert.equal(asText.data.draft.clientId, "cli-sob", "réponse en texte JSON acceptée");

  reply = new Error("panne");
  assert.equal((await ask(token)).status, 502);

  // Plafond du jour : compté par entreprise, avant l'appel au modèle.
  const before = calls;
  await (env.DB as any).prepare(`UPDATE ai_usage SET requests = ?`).bind(DAILY_AI_REQUESTS).run();
  assert.equal((await ask(token)).status, 429);
  assert.equal(calls, before, "pas d'appel au modèle au-delà du plafond");
});
