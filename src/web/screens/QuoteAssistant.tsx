/**
 * Assistant devis : l'agent écrit sa demande (« devis pour Sobraga, 3 jours de reportage
 * photo »), l'assistant prépare le brouillon, l'agent l'ouvre, le vérifie et le finalise.
 * Le service répond depuis le serveur ; hors ligne ou s'il est indisponible, l'appareil
 * lit la demande lui-même (client, produits, quantités, remise).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { text, useTable } from "../context.ts";
import { api } from "../api.ts";
import { DEFAULT_VAT_RATE, formatXaf, type InvoiceLine } from "../../shared/invoice.ts";
import { agreedDiscount } from "../../shared/catalog.ts";
import {
  draftToWire, localDraft, MAX_CLIENTS, MAX_ARTICLES, MAX_MESSAGE, shortlist,
  type Candidates, type QuoteDraft,
} from "../../shared/quoteAssistant.ts";
import type { SyncRecord } from "../../shared/sync.ts";

interface Turn { who: "me" | "bot"; text: string; local?: boolean }

const EXAMPLES = [
  "Devis pour Sobraga : 3 jours de reportage photo",
  "Ajoute 2 affiches A2, remise 10 %",
];

export function QuoteAssistant({ onOpen, onClose }: {
  /** Ouvre l'éditeur de devis prérempli. */
  onOpen: (p: { clientId: string; lines: InvoiceLine[]; subject: string }) => void;
  onClose: () => void;
}) {
  const clients = useTable("clients");
  const articles = useTable("articles");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState<QuoteDraft | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    document.body.classList.add("dialog-open");
    return () => { window.removeEventListener("keydown", onKey); document.body.classList.remove("dialog-open"); };
  }, [onClose]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [turns, draft]);

  const all: Candidates = useMemo(() => ({
    clients: clients.filter((c) => !c.data._deleted).map((c) => ({ id: c.id, name: text(c.data.name) })).filter((c) => c.name),
    articles: articles.filter((a) => !a.data._deleted && a.data.active !== false)
      .map((a) => ({ id: a.id, label: text(a.data.label), price: Number(a.data.price) || 0, unit: text(a.data.unit) || undefined }))
      .filter((a) => a.label),
  }), [clients, articles]);
  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);
  const articleById = useMemo(() => new Map(articles.map((a) => [a.id, a])), [articles]);

  /** Présélection : proche du message, plus ce que le brouillon en cours utilise déjà. */
  function candidatesFor(msg: string): Candidates {
    const context = [...turns.filter((t) => t.who === "me").map((t) => t.text), msg].join(" ");
    const short = shortlist(context, all);
    const keep = <T extends { id: string }>(list: T[], extra: string[], pool: T[], max: number) => {
      const ids = new Set(list.map((x) => x.id));
      const add = extra.filter((id) => !ids.has(id)).map((id) => pool.find((x) => x.id === id)).filter((x): x is T => !!x);
      return [...add, ...list].slice(0, max);
    };
    return {
      clients: keep(short.clients, draft?.clientId ? [draft.clientId] : [], all.clients, MAX_CLIENTS),
      articles: keep(short.articles, (draft?.lines ?? []).map((l) => l.articleId).filter((x): x is string => !!x), all.articles, MAX_ARTICLES),
    };
  }

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    const msg = message.trim().slice(0, MAX_MESSAGE);
    if (!msg || busy) return;
    setTurns((t) => [...t, { who: "me", text: msg }]);
    setMessage("");
    setBusy(true);
    const cand = candidatesFor(msg);
    const history = turns.filter((t) => t.who === "me").map((t) => t.text);
    let next: QuoteDraft;
    let local = false;
    try {
      if (!navigator.onLine) throw new Error("hors ligne");
      const res = await api<{ draft: QuoteDraft }>("/api/assistant/devis", { message: msg, candidates: cand, draft: draft ? draftToWire(draft) : null, history });
      next = res.draft;
    } catch {
      next = localDraft(msg, cand, draft);
      local = true;
    }
    setDraft(next);
    const ask = next.questions.length ? ` ${next.questions.join(" ")}` : "";
    setTurns((t) => [...t, { who: "bot", text: `${next.reply}${ask}`, local }]);
    setBusy(false);
    input.current?.focus();
  }

  /** Lignes du devis : prix, TVA, unité, détail et coût du catalogue ; la remise convenue est appliquée par l'éditeur. */
  function toLines(d: QuoteDraft): InvoiceLine[] {
    return d.lines.map((l) => {
      const a = l.articleId ? articleById.get(l.articleId) : undefined;
      const line: InvoiceLine = {
        label: a ? text(a.data.label) : l.label,
        qty: l.qty,
        unitPrice: l.unitPrice ?? Number(a?.data.price ?? 0),
        vatRate: a ? Number(a.data.vat_rate ?? DEFAULT_VAT_RATE) : DEFAULT_VAT_RATE,
      };
      if (a) {
        line.articleId = a.id;
        if (text(a.data.unit)) line.unit = text(a.data.unit);
        if (text(a.data.description)) line.description = text(a.data.description);
        if (a.data.cost !== undefined && a.data.cost !== null && a.data.cost !== "") line.cost = Number(a.data.cost);
      }
      if (l.discount !== null && l.discount > 0) line.discount = l.discount;
      return line;
    });
  }

  const client: SyncRecord | undefined = draft?.clientId ? clientById.get(draft.clientId) : undefined;
  const agreed = agreedDiscount(client);
  const preview = draft ? toLines(draft) : [];
  const total = preview.reduce((n, l) => n + l.qty * l.unitPrice * (1 - (l.discount ?? agreed) / 100), 0);
  const ready = Boolean(client && preview.length);

  return (
    <>
      <div className="val-backdrop" aria-hidden="true" />
      <section className="val-dialog qa-dialog" role="dialog" aria-modal="true" aria-labelledby="qa-title" data-testid="quote-assistant">
        <header className="val-head">
          <div>
            <h3 id="qa-title">Faire un devis avec l'assistant</h3>
            <p className="muted small">Dites pour quel client et quels produits : le devis se prépare, vous le vérifiez avant de le finaliser.</p>
          </div>
          <button type="button" className="ghost" onClick={onClose} aria-label="Fermer">✕</button>
        </header>
        <div className="val-body qa-body">
          {turns.length === 0 && (
            <div className="qa-examples">
              <p className="muted small">Par exemple :</p>
              {EXAMPLES.map((x) => <button key={x} type="button" className="chip" onClick={() => { setMessage(x); input.current?.focus(); }}>{x}</button>)}
            </div>
          )}
          <ol className="qa-turns" aria-live="polite">
            {turns.map((t, i) => (
              <li key={i} className={`qa-turn ${t.who}`}>
                <span>{t.text}</span>
                {t.local && <small className="muted">Préparé sur cet appareil : l'assistant en ligne ne répond pas.</small>}
              </li>
            ))}
            {busy && <li className="qa-turn bot muted">Préparation du devis…</li>}
          </ol>
          {draft && (draft.clientId || draft.lines.length > 0) && (
            <div className="qa-draft" data-testid="qa-draft">
              <div className="qa-draft-head">
                <b>{client ? text(client.data.name) : "Client à préciser"}</b>
                {agreed > 0 && <span className="badge info">Remise convenue {agreed} %</span>}
              </div>
              {preview.length === 0 ? <p className="muted small">Aucun produit pour l'instant.</p> : (
                <table className="qa-lines">
                  <tbody>
                    {preview.map((l, i) => (
                      <tr key={i}>
                        <td>{l.label}{!l.articleId && <small className="muted"> (hors catalogue)</small>}</td>
                        <td className="right mono">{l.qty.toLocaleString("fr-FR")} × {formatXaf(l.unitPrice)}</td>
                        <td className="right mono">{(l.discount ?? agreed) > 0 ? `− ${l.discount ?? agreed} %` : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr><td colSpan={2}>Total HT estimé</td><td className="right mono">{formatXaf(Math.round(total))}</td></tr></tfoot>
                </table>
              )}
            </div>
          )}
          <div ref={end} />
        </div>
        <form className="qa-input" onSubmit={send}>
          <label className="sr-only" htmlFor="qa-message">Votre demande</label>
          <textarea id="qa-message" ref={input} rows={2} value={message} maxLength={MAX_MESSAGE} placeholder="Ex. : devis pour Sobraga, 3 jours de reportage photo"
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} />
          <div className="qa-actions">
            <button type="submit" disabled={busy || !message.trim()}>Envoyer</button>
            <button type="button" className="primary" disabled={!ready} onClick={() => draft && client && onOpen({ clientId: client.id, lines: toLines(draft), subject: draft.subject })}>
              Ouvrir le devis
            </button>
          </div>
        </form>
      </section>
    </>
  );
}
