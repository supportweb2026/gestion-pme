/**
 * Tableaux de bord par interface (débrief du 30/12) : calculs purs, partagés par
 * l'appareil et les tests. Tout part des données que l'utilisateur a le droit de lire :
 * un agent commercial ne reçoit que ses propres ventes (filtre du serveur).
 */
import type { Fields } from "./sync.ts";
import { isSlipType, quoteTypeOf } from "./documents.ts";

type Rec = { id: string; data: Fields };
const str = (v: unknown) => (typeof v === "string" ? v : "");
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const alive = (r: Rec) => !r.data._deleted;

/** Nombre de jours de `from` à `to` (dates AAAA-MM-JJ), négatif si `to` est passé. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

/** Ajoute des mois à une date AAAA-MM-JJ, jour borné à la fin du mois. */
function addMonths(date: string, n: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + n;
  const ny = y + Math.floor(m / 12);
  const nm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const d = Math.min(Number(date.slice(8, 10)), last);
  return `${ny}-${String(nm + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const priced = (q: Rec) => !isSlipType(quoteTypeOf(q.data));
const isProposal = (q: Rec) => ["quote", "proforma"].includes(quoteTypeOf(q.data));

/** Derniers devis envoyés (devis et pro forma), du plus récent au plus ancien. */
export function lastSentQuotes<T extends Rec>(quotes: T[], n = 5): T[] {
  const sentAt = (q: Rec) => str(q.data.sent_at).slice(0, 10) || str(q.data.date);
  return quotes
    .filter((q) => alive(q) && isProposal(q) && str(q.data.number) && (q.data.sent_at || ["sent", "accepted", "invoiced", "refused"].includes(str(q.data.status))))
    .sort((a, b) => sentAt(b).localeCompare(sentAt(a)) || str(b.data.number).localeCompare(str(a.data.number)))
    .slice(0, n);
}

/**
 * Derniers contrats validés : devis, pro forma et commandes acceptés par le client
 * (accord, signature ou bon de commande), du plus récent au plus ancien.
 */
export function lastSignedDeals<T extends Rec>(quotes: T[], n = 5): T[] {
  const at = (q: Rec) => str(q.data.decided_at).slice(0, 10) || str(q.data.date);
  return quotes
    .filter((q) => alive(q) && priced(q) && ["accepted", "invoiced"].includes(str(q.data.status)))
    .sort((a, b) => at(b).localeCompare(at(a)) || str(b.data.number).localeCompare(str(a.data.number)))
    .slice(0, n);
}

export interface SoldLine { docId: string; number: string; date: string; clientId: string; label: string; qty: number; net: number; sign: 1 | -1 }

/** Derniers produits vendus (lignes de factures validées), du plus récent au plus ancien. */
export function lastSoldLines<T extends SoldLine>(facts: T[], n = 5): T[] {
  return facts
    .filter((f) => f.sign === 1)
    .sort((a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number))
    .slice(0, n);
}

/** Classement par chiffre d'affaires HT (avoirs déduits) sur une période, `n` premiers. */
export function topBy<T extends SoldLine>(facts: T[], keyOf: (f: T) => string, from: string, to: string, n = 5): { key: string; net: number; label: string }[] {
  const sums = new Map<string, { net: number; label: string }>();
  for (const f of facts) {
    if (f.date < from || f.date > to) continue;
    const k = keyOf(f);
    if (!k) continue;
    const cur = sums.get(k) ?? { net: 0, label: f.label };
    cur.net += f.net;
    sums.set(k, cur);
  }
  return [...sums.entries()]
    .map(([key, v]) => ({ key, net: Math.round(v.net), label: v.label }))
    .filter((x) => x.net > 0)
    .sort((a, b) => b.net - a.net || a.key.localeCompare(b.key))
    .slice(0, n);
}

export interface TrendMonth { month: string; current: number; previous: number }

/**
 * Ventes HT des 3 derniers mois (le mois en cours jusqu'à aujourd'hui) comparées aux
 * mêmes mois de l'année précédente (le mois en cours, au même jour).
 */
export function salesTrend(facts: SoldLine[], today: string, months = 3): TrendMonth[] {
  const out: TrendMonth[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const start = `${addMonths(today, -i).slice(0, 7)}-01`;
    const end = i === 0 ? today : prevDay(addMonths(start, 1));
    const pStart = addMonths(start, -12);
    const pEnd = addMonths(end, -12);
    let current = 0;
    let previous = 0;
    for (const f of facts) {
      if (f.date >= start && f.date <= end) current += f.net;
      else if (f.date >= pStart && f.date <= pEnd) previous += f.net;
    }
    out.push({ month: start.slice(0, 7), current: Math.round(current), previous: Math.round(previous) });
  }
  return out;
}

function prevDay(date: string): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

export interface Collectable { id: string; due: number; dueDate: string; overdue: boolean }

/**
 * Factures prioritaires à encaisser : d'abord les retards (les plus anciens puis les plus
 * gros), puis les échéances les plus proches.
 */
export function collectPriorities<T extends Collectable>(list: T[], n = 5): T[] {
  return list
    .filter((x) => x.due > 0)
    .sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      return a.dueDate.localeCompare(b.dueDate) || b.due - a.due;
    })
    .slice(0, n);
}

export type ActionKey = "invoice" | "delivery" | "drafts" | "remind" | "close";
export interface AccountingAction { key: ActionKey; count: number; docIds: string[] }

/**
 * Actions comptables prioritaires, dans l'ordre du cycle : faire les factures des ventes
 * conclues, faire les bons de livraison des commandes, valider les brouillons, relancer
 * les retards, clôturer le mois écoulé. Seules les actions qui ont quelque chose à faire
 * sont rendues, au plus `n`.
 */
export function accountingActions(input: {
  quotes: Rec[]; invoices: Rec[]; overdueIds: string[]; closedUntil: string; today: string;
}, n = 5): AccountingAction[] {
  const live = input.quotes.filter(alive);
  const invoices = input.invoices.filter(alive);
  const billed = new Set(invoices.map((i) => str(i.data.quote_id)).filter(Boolean));
  const children = new Set(live.map((q) => str(q.data.source_id)).filter(Boolean));
  const out: AccountingAction[] = [];

  // 1. Ventes conclues sans facture : devis, commandes acceptés, ou bons signés.
  const toInvoice = live.filter((q) => {
    if (q.data.status !== "accepted" || q.data.invoice_id || billed.has(q.id)) return false;
    // Une commande qui a déjà son bon de livraison se facture depuis le bon.
    if (!isSlipType(quoteTypeOf(q.data)) && children.has(q.id)) return false;
    return true;
  });
  out.push({ key: "invoice", count: toInvoice.length, docIds: toInvoice.map((q) => q.id) });

  // 2. Commandes confirmées sans bon de livraison ni facture.
  const toDeliver = live.filter((q) => {
    const t = quoteTypeOf(q.data);
    if (t !== "order" && t !== "intervention") return false;
    if (!str(q.data.number) || ["refused", "invoiced", "draft"].includes(str(q.data.status))) return false;
    return !children.has(q.id) && !q.data.invoice_id && !billed.has(q.id);
  });
  out.push({ key: "delivery", count: toDeliver.length, docIds: toDeliver.map((q) => q.id) });

  // 3. Factures en brouillon : non comptées tant qu'elles ne sont pas validées.
  const drafts = invoices.filter((i) => i.data.status !== "validated" && i.data.status !== "cancelled");
  out.push({ key: "drafts", count: drafts.length, docIds: drafts.map((i) => i.id) });

  // 4. Factures en retard à relancer.
  out.push({ key: "remind", count: input.overdueIds.length, docIds: input.overdueIds });

  // 5. Mois écoulé non clôturé (à partir du 5 du mois suivant).
  const lastMonthEnd = prevDay(`${input.today.slice(0, 7)}-01`);
  const due = Number(input.today.slice(8, 10)) >= 5 && (!input.closedUntil || input.closedUntil < lastMonthEnd);
  out.push({ key: "close", count: due ? 1 : 0, docIds: [] });

  return out.filter((a) => a.count > 0).slice(0, n);
}

/* ------------------------------------------------------------------ */
/* Calendrier fiscal                                                    */
/* ------------------------------------------------------------------ */

/**
 * Échéance fiscale : mensuelle (jour du mois) ou annuelle (jour et mois).
 * Le calendrier est réglé par l'entreprise (Réglages) : la loi change, et le comptable
 * reste juge de ce qui s'applique.
 */
export interface TaxItem { label: string; day: number; month?: number }

/**
 * Calendrier type proposé (Gabon, à confirmer par le comptable). Sources : résumés
 * fiscaux PwC, revus en août 2026 ; la date de la TVA (le 20) vient de la réunion de
 * cahier des charges et reste à confirmer.
 */
export const SUGGESTED_TAX_CALENDAR: TaxItem[] = [
  { label: "TVA du mois précédent (date à confirmer par le comptable)", day: 20 },
  { label: "Retenues sur salaires (IRPP, TCS) du mois précédent", day: 15 },
  { label: "Impôt sur les sociétés : 1er acompte", day: 30, month: 11 },
  { label: "Impôt sur les sociétés : 2e acompte", day: 30, month: 1 },
  { label: "Impôt sur les sociétés : déclaration et solde", day: 30, month: 4 },
  { label: "Déclaration annuelle des salaires", day: 30, month: 4 },
  { label: "Contribution foncière unique", day: 30, month: 3 },
];

/** Calendrier fiscal lu dans les réglages (entrées invalides écartées, 40 au plus). */
export function taxCalendar(settings: Fields): TaxItem[] {
  const raw = settings.tax_calendar;
  if (!Array.isArray(raw)) return [];
  const out: TaxItem[] = [];
  for (const r of raw.slice(0, 40)) {
    const it = checkTaxItem(r);
    if (typeof it !== "string") out.push(it);
  }
  return out;
}

/** Valide une échéance saisie ; rend un message d'erreur ou l'échéance nettoyée. */
export function checkTaxItem(r: unknown): TaxItem | string {
  if (!r || typeof r !== "object") return "échéance invalide";
  const o = r as Fields;
  const label = str(o.label).trim().slice(0, 100);
  if (!label) return "nom de l'échéance manquant";
  const day = Number(o.day);
  if (!Number.isInteger(day) || day < 1 || day > 31) return "jour invalide (1 à 31)";
  if (o.month === undefined || o.month === null || o.month === "" || o.month === 0) return { label, day };
  const month = Number(o.month);
  if (!Number.isInteger(month) || month < 1 || month > 12) return "mois invalide";
  return { label, day, month };
}

/** Date d'une échéance pour un mois donné (jour borné à la fin du mois). */
function onMonth(year: number, month: number, day: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** Échéances fiscales des `days` prochains jours (aujourd'hui compris), triées par date. */
export function upcomingTaxes(items: TaxItem[], today: string, days = 30): { label: string; date: string; inDays: number }[] {
  const out: { label: string; date: string; inDays: number }[] = [];
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  for (const it of items) {
    const candidates: string[] = [];
    if (it.month) {
      candidates.push(onMonth(y, it.month, it.day), onMonth(y + 1, it.month, it.day));
    } else {
      for (let k = 0; k < 3; k++) {
        const mm = ((m - 1 + k) % 12) + 1;
        const yy = y + Math.floor((m - 1 + k) / 12);
        candidates.push(onMonth(yy, mm, it.day));
      }
    }
    for (const date of candidates) {
      const d = daysBetween(today, date);
      if (d >= 0 && d <= days) out.push({ label: it.label, date, inDays: d });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}

/* ------------------------------------------------------------------ */
/* Tâches et projets                                                    */
/* ------------------------------------------------------------------ */

export interface WorkItem { kind: "task" | "project"; id: string; projectId: string; title: string; date: string; inDays: number; status: string }

/**
 * Tâches et projets en attente ou à échéance proche : tâches non terminées en retard ou
 * dues dans `days` jours, ou à vérifier ; projets en cours dont la fin approche ou est
 * dépassée. `mine` limite les tâches à celles de l'utilisateur.
 */
export function pendingWork(input: { tasks: Rec[]; projects: Rec[]; today: string; mine?: string }, days = 7, n = 6): WorkItem[] {
  const open = new Set(input.projects.filter((p) => alive(p) && !["done", "cancelled"].includes(str(p.data.status))).map((p) => p.id));
  const out: WorkItem[] = [];
  for (const t of input.tasks) {
    if (!alive(t) || t.data.status === "done" || !open.has(str(t.data.project_id))) continue;
    if (input.mine && t.data.assignee_id !== input.mine) continue;
    const due = isDate(t.data.due_date) ? t.data.due_date : "";
    const waiting = t.data.status === "review" || Boolean(t.data.blocked);
    const inDays = due ? daysBetween(input.today, due) : Number.POSITIVE_INFINITY;
    if (!waiting && inDays > days) continue;
    out.push({ kind: "task", id: t.id, projectId: str(t.data.project_id), title: str(t.data.title), date: due, inDays, status: t.data.blocked ? "blocked" : str(t.data.status) || "todo" });
  }
  if (!input.mine) {
    for (const p of input.projects) {
      if (!open.has(p.id) || !isDate(p.data.end_date)) continue;
      const inDays = daysBetween(input.today, p.data.end_date);
      if (inDays > days * 2) continue;
      out.push({ kind: "project", id: p.id, projectId: p.id, title: str(p.data.name), date: p.data.end_date, inDays, status: str(p.data.status) });
    }
  }
  return out.sort((a, b) => a.inDays - b.inDays || a.title.localeCompare(b.title)).slice(0, n);
}
