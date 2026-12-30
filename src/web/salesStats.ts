/**
 * Ventes par agent : chiffre d'affaires HT attribué (factures validées moins avoirs),
 * calculé sur les lignes du tableau des gains pour que le chiffre soit le même partout.
 * Un agent commercial ne reçoit que ses propres ventes (filtre du serveur) : ces
 * calculs ne voient donc que ce que l'utilisateur a le droit de voir.
 */
import { useMemo } from "react";
import { today, useTable } from "./context.ts";
import { attributedAgent } from "../shared/sales.ts";
import type { SyncRecord } from "../shared/sync.ts";
import { lineFacts, type LineFact } from "./reports.ts";

export interface SalesData {
  facts: LineFact[];
  clients: Map<string, SyncRecord>;
  invoices: Map<string, SyncRecord>;
  /** Agent attribué à une ligne vendue (celui de la facture, ou du chef de marque du client). */
  agentOfFact: (f: LineFact) => string;
}

export function useSalesFacts(): SalesData {
  const invoices = useTable("invoices");
  const credits = useTable("credit_notes");
  const articles = useTable("articles");
  const clients = useTable("clients");
  return useMemo(() => {
    const facts = lineFacts({ invoices, credits, payments: [], quotes: [], articles, today: today() });
    const cm = new Map(clients.map((c) => [c.id, c]));
    const im = new Map(invoices.map((i) => [i.id, i]));
    const creditsById = new Map(credits.map((c) => [c.id, c]));
    const clientOf = (id: string) => cm.get(id);
    const agentOfFact = (f: LineFact) => {
      // Un avoir suit l'agent de sa facture ; sinon le sien.
      const doc = im.get(f.invoiceId) ?? creditsById.get(f.docId);
      return attributedAgent(doc, clientOf);
    };
    return { facts, clients: cm, invoices: im, agentOfFact };
  }, [invoices, credits, articles, clients]);
}

/** Chiffre d'affaires HT par agent sur une période (bornes incluses). "" = ventes non attribuées. */
export function revenueByAgent(data: SalesData, from: string, to: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const f of data.facts) {
    if (f.date < from || f.date > to) continue;
    const a = data.agentOfFact(f);
    out.set(a, (out.get(a) ?? 0) + f.net);
  }
  for (const [k, v] of out) out.set(k, Math.round(v));
  return out;
}

/** Objectif au prorata du temps écoulé dans l'année (pour dire si l'agent est en avance). */
export function proratedTarget(target: number, day: string): number {
  const y = Number(day.slice(0, 4));
  const start = Date.UTC(y, 0, 1);
  const end = Date.UTC(y + 1, 0, 1);
  const now = Date.parse(`${day}T12:00:00Z`);
  return Math.round(target * Math.min(1, Math.max(0, (now - start) / (end - start))));
}

/**
 * Change le chef de marque d'un client. Les ventes passées gardent leur agent : celles qui
 * n'en notaient pas (attribuées par défaut à l'ancien chef de marque) le reçoivent d'abord.
 */
export async function assignClient(
  db: { write: (tbl: "clients" | "quotes" | "invoices" | "credit_notes", id: string, patch: Record<string, unknown>) => Promise<unknown> },
  client: SyncRecord, agentId: string, docs: { quotes: SyncRecord[]; invoices: SyncRecord[]; credits: SyncRecord[] },
): Promise<void> {
  const before = typeof client.data.agent_id === "string" ? client.data.agent_id : "";
  if (before === agentId) return;
  if (before) {
    for (const [tbl, rows] of [["quotes", docs.quotes], ["invoices", docs.invoices], ["credit_notes", docs.credits]] as const) {
      for (const d of rows) {
        if (d.data.client_id === client.id && !d.data.agent_id && !d.data._deleted) await db.write(tbl, d.id, { agent_id: before });
      }
    }
  }
  await db.write("clients", client.id, { agent_id: agentId });
}
