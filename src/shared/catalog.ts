/**
 * Catalogue de produits : domaine d'activité, formule (contrat annuel ou prestation
 * ponctuelle) et remise commerciale convenue avec un client.
 * Partagé par l'appareil et les tests ; aucun accès au réseau.
 */
import type { InvoiceLine } from "./invoice.ts";

/** Domaines proposés tant que l'entreprise n'a pas défini les siens (Réglages › produits). */
export const DEFAULT_PRODUCT_DOMAINS = ["Vidéo / photo", "Community management / communication", "Création graphique", "Projets"] as const;

/** Formule commerciale d'un produit. */
export type Offer = "annual" | "one_off";
export const OFFER_LABELS: Record<Offer, string> = { annual: "Contrat annuel", one_off: "Prestation ponctuelle" };
export const OFFER_PLURAL: Record<Offer, string> = { annual: "Contrats annuels", one_off: "Prestations ponctuelles" };

export function offerOf(data: Record<string, unknown> | undefined): Offer | "" {
  const o = data?.offer;
  return o === "annual" || o === "one_off" ? o : "";
}

/** Domaines de l'entreprise : ceux des réglages, sinon les domaines par défaut ; sans doublon ni vide. */
export function productDomains(settings: Record<string, unknown>): string[] {
  const raw = Array.isArray(settings.product_domains) ? settings.product_domains : DEFAULT_PRODUCT_DOMAINS;
  const out: string[] = [];
  for (const d of raw) {
    const s = typeof d === "string" ? d.trim().slice(0, 60) : "";
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out.slice(0, 30);
}

/** Lit une liste de domaines saisie (une par ligne) et la nettoie. */
export function parseDomains(input: string): string[] {
  return productDomains({ product_domains: input.split(/\r?\n/) });
}

/**
 * Remise commerciale convenue avec le client, en % (0 à 100), ou 0.
 * Elle est appliquée d'office aux lignes de ses nouveaux devis et factures.
 */
export function agreedDiscount(client: { data: Record<string, unknown> } | null | undefined): number {
  const n = Number(client?.data.agreed_discount);
  return Number.isFinite(n) && n > 0 && n <= 100 ? Math.round(n * 100) / 100 : 0;
}

/** Vérifie une remise convenue saisie : nombre entre 0 et 100, ou vide. */
export function checkAgreedDiscount(raw: string): { value: number } | { error: string } {
  const s = raw.trim().replace(",", ".").replace(/\s*%$/, "");
  if (s === "") return { value: 0 };
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 100) return { error: "La remise convenue doit être comprise entre 0 et 100 %." };
  return { value: Math.round(n * 100) / 100 };
}

/**
 * Change de client sur un document en cours : les lignes qui portaient la remise convenue
 * de l'ancien client (ou aucune remise) prennent celle du nouveau ; une remise saisie à la
 * main pour une ligne (différente de l'ancienne remise convenue) est gardée. Les titres de section et déductions d'acompte ne bougent pas.
 */
export function switchClientDiscount(lines: InvoiceLine[], before: number, after: number): InvoiceLine[] {
  if (before === after) return lines;
  return lines.map((l) => {
    if (l.section || l.depositInvoiceId) return l;
    if ((l.discount ?? 0) !== before) return l;
    return { ...l, discount: after || undefined };
  });
}
