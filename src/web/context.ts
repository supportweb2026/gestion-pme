import { createContext, useContext, useEffect, useState } from "react";
import type { LocalDb } from "./local/db.ts";
import type { SyncEngine, SyncStatus } from "./local/sync.ts";
import type { SyncRecord, SyncTable } from "../shared/sync.ts";
import { isSalesLead, manageAgents } from "../shared/sales.ts";

export interface Session {
  token: string;
  user: { id: string; name: string; email: string; role: string; platformAdmin?: boolean; mustChangePassword?: boolean };
  company: { id: string; name: string; subscription?: import("../shared/plans.ts").SubscriptionInfo };
}

export interface AppCtx {
  db: LocalDb;
  sync: SyncEngine;
  session: Session;
  logout: () => Promise<void>;
  /** Ouvre un écran, éventuellement sur un document précis. */
  go: (tab: Tab, open?: string) => void;
}

export const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("contexte absent");
  return c;
}

/** Lignes d'une table locale, rechargées à chaque modification (locale ou reçue). */
export function useTable(tbl: SyncTable): SyncRecord[] {
  const { db } = useApp();
  const [rows, setRows] = useState<SyncRecord[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => db.list(tbl).then((r) => alive && setRows(r));
    load();
    const off = db.onChange(load);
    return () => {
      alive = false;
      off();
    };
  }, [db, tbl]);
  return rows;
}

/** Réglages de l'entreprise (une seule ligne synchronisée). */
export function useSettings(): Record<string, unknown> {
  const rows = useTable("settings");
  return rows.find((r) => r.id === "company")?.data ?? {};
}

export function useSyncStatus(): SyncStatus {
  const { sync } = useApp();
  const [status, setStatus] = useState<SyncStatus>(sync.status);
  useEffect(() => sync.subscribe(setStatus), [sync]);
  return status;
}

export type Tab =
  | "dashboard" | "gains" | "quotes" | "orders" | "deliveries" | "invoices" | "deposits" | "recurring" | "credit_notes"
  | "payments" | "reminders" | "expenses"
  | "clients" | "articles" | "agents" | "my_day" | "projects" | "accounting" | "settings" | "platform";

export const TAB_LABELS: Record<Tab, string> = {
  dashboard: "Tableau de bord",
  gains: "Gains",
  quotes: "Devis",
  orders: "Commandes",
  deliveries: "Livraisons et prestations",
  invoices: "Factures",
  deposits: "Acomptes",
  recurring: "Factures récurrentes",
  credit_notes: "Avoirs",
  payments: "Encaissements",
  reminders: "Relances",
  expenses: "Dépenses",
  clients: "Clients",
  articles: "Produits",
  agents: "Agents",
  my_day: "Ma journée",
  projects: "Projets",
  accounting: "Comptabilité",
  settings: "Réglages",
  platform: "Plateforme",
};

/**
 * Modules pas encore finalisés (le MVP couvre la facturation) : visibles avec
 * une pastille « Bientôt », ils affichent une page d'attente au lieu de l'écran.
 * Retirer une ligne ici suffit pour ouvrir le module.
 */
const COMING_SOON_MODULES: Partial<Record<Tab, { title: string; points: string[] }>> = {
  expenses: {
    title: "Dépenses",
    points: ["Saisie des dépenses par catégorie", "Justificatifs photographiés, même hors ligne", "Circuit de validation avant paiement"],
  },
  accounting: {
    title: "Comptabilité SYSCOHADA",
    points: ["Journal, grand livre et balance générés depuis vos factures", "Déclaration de TVA", "Export pour le cabinet comptable"],
  },
};

/** Aperçu interne (recette) : localStorage « gestia:apercu-modules » = « 1 » ouvre tous les modules. */
const previewAll = (() => {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem("gestia:apercu-modules") === "1";
  } catch {
    return false;
  }
})();
export const COMING_SOON: Partial<Record<Tab, { title: string; points: string[] }>> = previewAll ? {} : COMING_SOON_MODULES;

/** Écrans visibles selon le rôle (les droits sont aussi vérifiés côté serveur au fil des lots). */
const ALL: Tab[] = ["dashboard", "gains", "quotes", "invoices", "credit_notes", "my_day", "projects", "expenses", "clients", "articles", "agents", "accounting", "settings"];
export const TABS_BY_ROLE: Record<string, Tab[]> = {
  admin: ALL,
  director: ALL,
  accountant: ["dashboard", "gains", "accounting", "invoices", "credit_notes", "quotes", "my_day", "projects", "expenses", "clients", "articles", "agents", "settings"],
  // Directeur commercial : ventes de son équipe, répartition des clients, fiches agents.
  sales_manager: ["dashboard", "gains", "quotes", "invoices", "credit_notes", "my_day", "projects", "clients", "articles", "agents", "expenses", "settings"],
  // Agent : ses propres ventes (filtrées par le serveur) et sa fiche.
  sales: ["dashboard", "gains", "quotes", "invoices", "my_day", "projects", "clients", "articles", "agents", "expenses", "settings"],
  project_manager: ["dashboard", "my_day", "projects", "quotes", "invoices", "expenses", "clients", "settings"],
  // « Ma journée » est le premier écran de l'employé (CA1.1).
  employee: ["my_day", "projects", "expenses", "settings"],
};

/**
 * Menu Ventes : chaque étape de la vente a son entrée. Les entrées dérivées suivent
 * le droit de l'écran dont elles lisent les données (devis ou factures).
 */
export const SALES_TABS: Tab[] = ["quotes", "orders", "deliveries", "invoices", "deposits", "recurring", "credit_notes", "payments", "reminders"];
const DERIVED_TABS: Partial<Record<Tab, Tab[]>> = { quotes: ["orders", "deliveries"], invoices: ["deposits", "recurring", "payments", "reminders"] };
export function tabsFor(role: string): Tab[] {
  return (TABS_BY_ROLE[role] ?? ["expenses"]).flatMap((t) => [t, ...(DERIVED_TABS[t] ?? [])]);
}

export const can = {
  approveExpenses: (role: string) => ["admin", "director"].includes(role),
  manageCompany: (role: string) => ["admin", "director"].includes(role),
  manageUsers: (role: string) => role === "admin",
  keepBooks: (role: string) => ["admin", "accountant"].includes(role),
  manageProjects: (role: string) => ["admin", "director", "accountant", "sales_manager", "sales", "project_manager"].includes(role),
  /** Répartit clients et ventes entre les agents (chef de marque, attribution). */
  leadSales: isSalesLead,
  /** Fiches agents : création et modification (données RH comprises). */
  manageAgents,
  /** Annuaire d'équipe et coûts horaires par personne. */
  manageTeam: (role: string) => ["admin", "director"].includes(role),
  /** Coût horaire de chaque personne (révèle les salaires, arbitrage 2). */
  seePersonCosts: (role: string) => ["admin", "director", "accountant"].includes(role),
  /** Aucun montant pour l'employé (Q3). */
  seeAmounts: (role: string) => role !== "employee",
};

export const ROLE_LABELS: Record<string, string> = {
  admin: "Administrateur",
  director: "Directeur",
  accountant: "Comptable",
  sales_manager: "Directeur commercial",
  sales: "Agent commercial",
  project_manager: "Chef de projet",
  employee: "Employé",
};

export const today = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const formatDate = (iso: unknown) =>
  typeof iso === "string" && iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("fr-FR") : "—";

export const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));

/** Recherche insensible aux accents et à la casse. */
export const normalize = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
