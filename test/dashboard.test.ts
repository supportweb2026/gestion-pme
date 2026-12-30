/**
 * Tableaux de bord par interface : calculs purs (dernières ventes, tendance, classements,
 * actions comptables, calendrier fiscal, tâches) et droits sur le calendrier fiscal.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accountingActions, checkTaxItem, collectPriorities, lastSentQuotes, lastSignedDeals, lastSoldLines,
  pendingWork, salesTrend, taxCalendar, topBy, upcomingTaxes, SUGGESTED_TAX_CALENDAR,
} from "../src/shared/dashboard.ts";
import { checkPermission, type Change } from "../src/shared/sync.ts";

const rec = (id: string, data: Record<string, unknown>) => ({ id, data });
const fact = (date: string, net: number, extra: Partial<{ clientId: string; articleKey: string; label: string; sign: 1 | -1; number: string }> = {}) =>
  ({ docId: `d-${date}-${net}`, number: extra.number ?? `FA-${date}`, date, clientId: extra.clientId ?? "c1", label: extra.label ?? "Vidéo", qty: 1, net, sign: extra.sign ?? 1 as 1 | -1, articleKey: extra.articleKey ?? "a:1" });

test("dernières ventes : devis envoyés, contrats validés, produits vendus", () => {
  const quotes = [
    rec("q1", { number: "DV-1", date: "2026-12-01", status: "sent", sent_at: "2026-12-02T10:00:00Z" }),
    rec("q2", { number: "DV-2", date: "2026-12-05", status: "accepted", sent_at: "2026-12-05T10:00:00Z", decided_at: "2026-12-10T10:00:00Z" }),
    rec("q3", { number: "", date: "2026-12-06", status: "draft" }),
    rec("q4", { number: "BC-1", doc_type: "order", date: "2026-12-07", status: "accepted", decided_at: "2026-12-07T09:00:00Z" }),
    rec("q5", { number: "BL-1", doc_type: "delivery", date: "2026-12-08", status: "accepted", decided_at: "2026-12-08T09:00:00Z" }),
    rec("q6", { number: "DV-3", date: "2026-12-09", status: "invoiced", sent_at: "2026-12-09T09:00:00Z", decided_at: "2026-12-11T09:00:00Z", _deleted: true }),
  ];
  assert.deepEqual(lastSentQuotes(quotes).map((q) => q.id), ["q2", "q1"], "commandes, bons, brouillons et supprimés exclus");
  assert.deepEqual(lastSignedDeals(quotes).map((q) => q.id), ["q2", "q4"], "les bons de livraison ne sont pas des contrats");
  const sold = lastSoldLines([fact("2026-12-01", 10), fact("2026-12-20", 5), fact("2026-12-21", -5, { sign: -1 })]);
  assert.deepEqual(sold.map((f) => f.date), ["2026-12-20", "2026-12-01"], "les avoirs ne sont pas des ventes");
});

test("tendance sur 3 mois contre N-1 et classements", () => {
  const facts = [
    fact("2026-10-03", 100), fact("2026-11-15", 200), fact("2026-12-10", 300), fact("2026-12-25", 999),
    fact("2025-10-20", 50), fact("2025-12-09", 80), fact("2025-12-20", 70), fact("2026-09-30", 1000),
  ];
  assert.deepEqual(salesTrend(facts, "2026-12-15"), [
    { month: "2026-10", current: 100, previous: 50 },
    { month: "2026-11", current: 200, previous: 0 },
    { month: "2026-12", current: 300, previous: 80 },
  ], "mois en cours comparé au même jour de l'an dernier, septembre hors fenêtre");
  const top = topBy([fact("2026-12-01", 100, { clientId: "a" }), fact("2026-12-02", 300, { clientId: "b" }), fact("2026-12-03", 50, { clientId: "a" }),
    fact("2026-12-04", -400, { clientId: "c", sign: -1 }), fact("2024-01-01", 9999, { clientId: "z" })], (f) => f.clientId, "2026-01-01", "2026-12-31");
  assert.deepEqual(top.map((t) => [t.key, t.net]), [["b", 300], ["a", 150]], "avoirs déduits, hors période exclue, total négatif écarté");
});

test("factures à encaisser en priorité : retards d'abord", () => {
  const list = [
    { id: "soon", due: 500, dueDate: "2026-12-31", overdue: false },
    { id: "old", due: 10, dueDate: "2026-10-01", overdue: true },
    { id: "late", due: 900, dueDate: "2026-12-01", overdue: true },
    { id: "paid", due: 0, dueDate: "2026-09-01", overdue: false },
  ];
  assert.deepEqual(collectPriorities(list).map((x) => x.id), ["old", "late", "soon"]);
});

test("actions comptables prioritaires", () => {
  const quotes = [
    rec("dv", { number: "DV-1", status: "accepted" }), // à facturer
    rec("dv2", { number: "DV-2", status: "accepted", invoice_id: "fa1" }), // déjà facturé
    rec("bc", { number: "BC-1", doc_type: "order", status: "sent" }), // à livrer
    rec("bc2", { number: "BC-2", doc_type: "order", status: "accepted" }), // a son bon : se facture depuis le bon
    rec("bl", { number: "BL-1", doc_type: "delivery", status: "accepted", source_id: "bc2" }), // bon signé à facturer
  ];
  const invoices = [rec("fa1", { status: "validated", quote_id: "dv2" }), rec("fa2", { status: "draft" })];
  const a = accountingActions({ quotes, invoices, overdueIds: ["x"], closedUntil: "2026-10-31", today: "2026-12-15" });
  assert.deepEqual(a.map((x) => [x.key, x.count]), [["invoice", 2], ["delivery", 1], ["drafts", 1], ["remind", 1], ["close", 1]]);
  assert.deepEqual(a[0].docIds, ["dv", "bl"]);
  const none = accountingActions({ quotes: [], invoices: [], overdueIds: [], closedUntil: "2026-11-30", today: "2026-12-15" });
  assert.equal(none.length, 0, "mois précédent clôturé, rien à faire");
  assert.equal(accountingActions({ quotes: [], invoices: [], overdueIds: [], closedUntil: "", today: "2026-12-03" }).length, 0, "clôture proposée à partir du 5");
});

test("calendrier fiscal : saisie, échéances des 30 jours", () => {
  assert.equal(typeof checkTaxItem({ label: "", day: 3 }), "string");
  assert.equal(typeof checkTaxItem({ label: "TVA", day: 32 }), "string");
  assert.equal(typeof checkTaxItem({ label: "TVA", day: 20, month: 13 }), "string");
  assert.deepEqual(checkTaxItem({ label: " TVA ", day: 20, month: "" }), { label: "TVA", day: 20 });
  assert.deepEqual(taxCalendar({ tax_calendar: [{ label: "A", day: 15 }, { label: "", day: 1 }, "x"] }), [{ label: "A", day: 15 }]);
  assert.deepEqual(taxCalendar({}), []);
  const up = upcomingTaxes([{ label: "Salaires", day: 15 }, { label: "IS 2e acompte", day: 30, month: 1 }, { label: "IS solde", day: 30, month: 4 }, { label: "Fin de mois", day: 31 }], "2026-12-20");
  assert.deepEqual(up.map((u) => [u.label, u.date]), [["Fin de mois", "2026-12-31"], ["Salaires", "2027-01-15"]], "30 janvier hors fenêtre de 30 jours");
  assert.deepEqual(upcomingTaxes([{ label: "IS 2e acompte", day: 30, month: 1 }], "2027-01-05").map((u) => u.date), ["2027-01-30"]);
  assert.deepEqual(upcomingTaxes([{ label: "Fin", day: 31 }], "2027-02-10").map((u) => u.date), ["2027-02-28"], "jour borné à la fin du mois");
  assert.ok(SUGGESTED_TAX_CALENDAR.every((t) => typeof checkTaxItem(t) !== "string"));
});

test("calendrier fiscal : direction et comptable seulement, contenu vérifié par le serveur", () => {
  const ch = (patch: Record<string, unknown>): Change => ({ id: "c", tbl: "settings", row: "company", patch, hlc: "0000000000001:0000:dev", device: "dev" });
  const actor = (role: string) => ({ userId: "u", companyId: "co", role });
  const ok = ch({ tax_calendar: [{ label: "Salaires", day: 15 }] });
  assert.equal(checkPermission(actor("accountant"), null, ok), null);
  assert.equal(checkPermission(actor("director"), null, ok), null);
  assert.ok(checkPermission(actor("sales_manager"), null, ok));
  assert.ok(checkPermission(actor("sales"), null, ok));
  assert.ok(checkPermission(actor("admin"), null, ch({ tax_calendar: [{ label: "x", day: 40 }] })));
  assert.ok(checkPermission(actor("admin"), null, ch({ tax_calendar: "non" })));
  assert.ok(checkPermission(actor("accountant"), null, ch({ tax_calendar: [], company_name: "Autre" })), "le comptable ne touche pas au reste");
});

test("tâches et projets en attente ou proches", () => {
  const projects = [rec("p1", { name: "Site", status: "active", end_date: "2026-12-25" }), rec("p2", { name: "Fini", status: "done", end_date: "2026-12-16" })];
  const tasks = [
    rec("t1", { project_id: "p1", title: "Maquette", status: "todo", due_date: "2026-12-10", assignee_id: "me" }),
    rec("t2", { project_id: "p1", title: "Recette", status: "review", assignee_id: "other" }),
    rec("t3", { project_id: "p1", title: "Plus tard", status: "todo", due_date: "2027-03-01", assignee_id: "me" }),
    rec("t4", { project_id: "p1", title: "Faite", status: "done", due_date: "2026-12-10" }),
    rec("t5", { project_id: "p2", title: "Projet fini", status: "todo", due_date: "2026-12-10" }),
  ];
  const all = pendingWork({ tasks, projects, today: "2026-12-15" });
  assert.deepEqual(all.map((w) => w.id), ["t1", "p1", "t2"], "en retard d'abord, à vérifier sans date en dernier");
  assert.deepEqual(pendingWork({ tasks, projects, today: "2026-12-15", mine: "me" }).map((w) => w.id), ["t1"], "seulement mes tâches, pas les projets");
});
