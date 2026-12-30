/**
 * Force de vente : fiches agents, chef de marque de chaque client, attribution des ventes
 * et règles d'accès qui en découlent. Partagé par l'appareil, le serveur et les tests.
 *
 * Attribution d'une vente (devis, facture, avoir) : l'agent noté sur le document
 * (`agent_id`), sinon le chef de marque du client. Un encaissement suit sa facture.
 * À la création, le document reçoit l'agent de son client (ou celui du document dont il
 * découle) ; seule la direction commerciale peut l'attribuer à quelqu'un d'autre.
 */
import type { Change, Fields, SyncRecord } from "./sync.ts";

/** Rôles qui pilotent la force de vente : attribuent clients et ventes, gèrent les fiches agents. */
export const SALES_LEADS = ["admin", "director", "sales_manager"] as const;
/** Rôles qui voient les chiffres globaux de l'entreprise (tableau de bord Direction). */
export const DIRECTION_ROLES = ["admin", "director", "accountant"] as const;
/** Rôles qui gèrent les fiches agents (données RH comprises). */
export const AGENT_ADMINS = ["admin", "director", "accountant", "sales_manager"] as const;

export const isSalesLead = (role: string) => (SALES_LEADS as readonly string[]).includes(role);
export const isDirection = (role: string) => (DIRECTION_ROLES as readonly string[]).includes(role);
export const manageAgents = (role: string) => (AGENT_ADMINS as readonly string[]).includes(role);

/** Tables de ventes qu'un agent commercial ne lit que pour ses propres ventes. */
export const OWN_SALES_TABLES = ["quotes", "invoices", "credit_notes", "payments"] as const;
/** Documents de vente qui portent une attribution. */
export const ATTRIBUTED_DOCS = ["quotes", "invoices", "credit_notes"] as const;
const isAttributedDoc = (tbl: string) => (ATTRIBUTED_DOCS as readonly string[]).includes(tbl);

export const CONTRACT_TYPES: Record<string, string> = {
  cdi: "CDI", cdd: "CDD", stage: "Stage", apprentissage: "Apprentissage", freelance: "Indépendant", consultant: "Consultant",
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Nom affiché d'un agent : « Prénoms Nom ». */
export function agentName(a: { data: Fields } | null | undefined): string {
  if (!a) return "";
  return [str(a.data.first_name).trim(), str(a.data.last_name).trim()].filter(Boolean).join(" ");
}

/** Agent attribué à un document de vente : le sien, sinon le chef de marque de son client. */
export function attributedAgent(doc: { data: Fields } | null | undefined, clientOf: (id: string) => { data: Fields } | null | undefined): string {
  if (!doc) return "";
  const own = str(doc.data.agent_id);
  if (own) return own;
  return str(clientOf(str(doc.data.client_id))?.data.agent_id);
}

/** Objectif de chiffre d'affaires HT d'un agent pour une année (0 = non fixé). */
export function agentTarget(agent: { data: Fields } | null | undefined, year: number | string): number {
  const t = agent?.data.targets;
  if (!t || typeof t !== "object" || Array.isArray(t)) return 0;
  const n = Number((t as Record<string, unknown>)[String(year)]);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export interface HrDeadline { label: string; date: string }

/** Échéances RH d'un agent (fin de contrat, de période d'essai, autres), triées par date. */
export function hrDeadlines(agent: { data: Fields }): HrDeadline[] {
  const out: HrDeadline[] = [];
  if (isDate(agent.data.contract_end)) out.push({ label: `Fin du ${CONTRACT_TYPES[str(agent.data.contract_type)] ?? "contrat"}`, date: str(agent.data.contract_end) });
  if (isDate(agent.data.trial_end)) out.push({ label: "Fin de la période d'essai", date: str(agent.data.trial_end) });
  const extra = Array.isArray(agent.data.hr_deadlines) ? agent.data.hr_deadlines : [];
  for (const d of extra) {
    if (d && typeof d === "object" && isDate((d as Fields).date) && str((d as Fields).label).trim()) {
      out.push({ label: str((d as Fields).label).trim().slice(0, 80), date: str((d as Fields).date) });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Jours entre deux dates AAAA-MM-JJ (b - a). */
export const daysUntil = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/** Vérifie le contenu d'une fiche agent (appareil et serveur). */
export function checkAgentPatch(p: Fields): string | null {
  for (const k of ["first_name", "last_name", "job", "user_id", "team_member_id"]) {
    if (k in p && (typeof p[k] !== "string" || (p[k] as string).length > 120)) return "fiche agent invalide";
  }
  for (const k of ["hire_date", "contract_end", "trial_end"]) {
    if (k in p && p[k] !== "" && !isDate(p[k])) return "date invalide sur la fiche agent";
  }
  if ("contract_type" in p && p.contract_type !== "" && !(str(p.contract_type) in CONTRACT_TYPES)) return "type de contrat inconnu";
  if ("hr_deadlines" in p) {
    const l = p.hr_deadlines;
    if (!Array.isArray(l) || l.length > 20 || l.some((d) => !d || typeof d !== "object" || !isDate((d as Fields).date) || typeof (d as Fields).label !== "string" || ((d as Fields).label as string).length > 80)) {
      return "échéances RH invalides";
    }
  }
  if ("targets" in p) {
    const t = p.targets;
    if (!t || typeof t !== "object" || Array.isArray(t) || Object.entries(t).some(([y, v]) => !/^\d{4}$/.test(y) || typeof v !== "number" || !(v >= 0) || v > 1e13)) {
      return "objectifs commerciaux invalides";
    }
  }
  return null;
}

/** Ce qu'il faut connaître côté serveur pour vérifier une attribution posée par un agent. */
export interface SalesContext {
  /** Chef de marque d'un client ("" s'il n'en a pas). */
  clientAgent: (clientId: string) => string;
  /** Agent noté sur un document de vente lié (devis ou facture d'origine). */
  docAgent: (tbl: "quotes" | "invoices", id: string) => string;
}

/** Champs qui relient un document à celui dont il découle. */
export const SOURCE_LINKS: [string, "quotes" | "invoices"][] = [["quote_id", "quotes"], ["source_id", "quotes"], ["invoice_id", "invoices"]];

/**
 * Attribution des ventes. La direction commerciale attribue librement ; un autre rôle
 * ne peut noter que l'agent qui revient de droit : celui du client, ou celui du document
 * d'origine (facture tirée d'un devis, avoir d'une facture…).
 */
export function checkSalesPermission(role: string, existing: SyncRecord | null, change: Change, ctx?: SalesContext): string | null {
  const p = change.patch;
  if (change.tbl === "agents") {
    if (!manageAgents(role)) return "fiches agents réservées à la direction";
    return p._deleted ? null : checkAgentPatch(p);
  }
  if (change.tbl === "clients" && "agent_id" in p) {
    if (typeof p.agent_id !== "string" || p.agent_id.length > 96) return "chef de marque invalide";
    if (!isSalesLead(role)) return "le chef de marque d'un client est choisi par la direction commerciale";
  }
  if (isAttributedDoc(change.tbl) && "agent_id" in p) {
    const value = p.agent_id;
    if (typeof value !== "string" || value.length > 96) return "attribution invalide";
    if (isSalesLead(role) || value === "" || value === str(existing?.data.agent_id)) return null;
    if (!ctx) return "attribution des ventes réservée à la direction commerciale";
    const clientId = str(p.client_id ?? existing?.data.client_id);
    if (clientId && ctx.clientAgent(clientId) === value) return null;
    for (const [field, tbl] of SOURCE_LINKS) {
      const id = str(p[field] ?? existing?.data[field]);
      if (id && ctx.docAgent(tbl, id) === value) return null;
    }
    return "attribution des ventes réservée à la direction commerciale";
  }
  return null;
}

/** Ce qu'un agent commercial peut lire d'une ligne de vente : la sienne (créée par lui ou attribuée à lui). */
export interface ReadScope {
  /** Agent attribué à la ligne (document, ou facture d'un encaissement). */
  seller?: string | null;
  /** Fiches agents rattachées au compte qui lit. */
  myAgents?: ReadonlySet<string>;
  /** Compte rattaché à une fiche agent (table agents). */
  agentUser?: string | null;
}

export function canReadSales(actor: { userId: string; role: string }, tbl: string, owner: unknown, scope?: ReadScope): boolean {
  if (actor.role !== "sales") return true;
  if (tbl === "agents") return !!scope?.agentUser && scope.agentUser === actor.userId;
  if (!(OWN_SALES_TABLES as readonly string[]).includes(tbl)) return true;
  if (owner === actor.userId) return true;
  return !!scope?.seller && !!scope.myAgents?.has(scope.seller);
}
