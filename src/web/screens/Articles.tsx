import { ImportCsv } from "../ImportCsv.tsx";
import { useState, type FormEvent } from "react";
import { can, formatDate, normalize, text, today, useApp, useSettings, useTable } from "../context.ts";
import { OFFER_LABELS, OFFER_PLURAL, offerOf, parseDomains, productDomains, type Offer } from "../../shared/catalog.ts";
import { usePaged } from "../Pager.tsx";
import { DEFAULT_VAT_RATE, formatXaf } from "../../shared/invoice.ts";
import type { SyncRecord } from "../../shared/sync.ts";
import { savePatch } from "./Clients.tsx";
import { useStock } from "../stock.ts";
import { OpenOrders, PurchaseOrderForm } from "./PurchaseOrders.tsx";
import { isTracked, onOrder, qtyFr, STOCK_MOVE_LABELS, weightedCost, type StockLevel, type StockMoveKind } from "../../shared/stock.ts";

const UNITS = ["", "u", "h", "jour", "mois", "forfait", "kg", "m", "m²", "l"];

/**
 * Produits (catalogue) : un produit choisi dans un devis ou une facture remplit son prix et sa TVA.
 * Chaque produit est rattaché à un domaine d'activité et à une formule (contrat annuel ou
 * prestation ponctuelle), qui servent de filtres ici et dans les tableaux de bord.
 */
export function Articles() {
  const { db, session } = useApp();
  const articles = useTable("articles");
  const [editing, setEditing] = useState<SyncRecord | "new" | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("service");
  const [lowOnly, setLowOnly] = useState(false);
  const [offer, setOffer] = useState<Offer | "">("");
  const [domain, setDomain] = useState("");
  const [editDomains, setEditDomains] = useState(false);
  const settings = useSettings();
  const domains = productDomains(settings);
  // Domaines encore portés par des produits mais retirés de la liste : gardés dans le filtre.
  const usedDomains = [...new Set(articles.map((a) => text(a.data.domain)).filter(Boolean))];
  const filterDomains = [...domains, ...usedDomains.filter((d) => !domains.includes(d)).sort((a, b) => a.localeCompare(b, "fr"))];
  const countOffer = (o: Offer) => articles.filter((a) => offerOf(a.data) === o).length;
  const [stockOf, setStockOf] = useState<string | null>(null);
  const { levels } = useStock();
  const purchaseOrders = useTable("purchase_orders");
  const ordered = onOrder(purchaseOrders);
  const [ordering, setOrdering] = useState<string[] | null>(null);
  const lowCount = [...levels.values()].filter((l) => l.low).length;
  const stockValue = [...levels.values()].reduce((n, l) => n + l.value, 0);
  const openForm = (target: SyncRecord | "new") => {
    setKind(target === "new" ? "service" : text(target.data.kind) || "service");
    setStockOf(null);
    setOrdering(null);
    setEditing(target);
  };

  const q = normalize(query.trim());
  const rows = articles
    .filter((a) => !q || normalize(`${text(a.data.ref)} ${text(a.data.label)} ${text(a.data.description)}`).includes(q))
    .filter((a) => !lowOnly || levels.get(a.id)?.low)
    .filter((a) => !offer || offerOf(a.data) === offer)
    .filter((a) => !domain || (domain === "-" ? !text(a.data.domain) : text(a.data.domain) === domain))
    .sort((a, b) => text(a.data.label).localeCompare(text(b.data.label), "fr"));
  const { shown, pager } = usePaged(rows, `${q}|${lowOnly}|${offer}|${domain}`);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const values = {
      ref: f.ref.trim(),
      label: f.label.trim(),
      kind: f.kind,
      domain: String(f.domain ?? "").trim().slice(0, 60),
      offer: f.offer === "annual" || f.offer === "one_off" ? f.offer : "",
      unit: f.unit.trim(),
      description: String(f.description ?? "").trim(),
      price: Math.round(Number(f.price) || 0),
      // Prix d'achat facultatif : vide = inconnu (la marge n'est pas calculée).
      cost: String(f.cost ?? "").trim() === "" ? null : Math.round(Number(f.cost) || 0),
      vat_rate: Number(f.vat_rate) || 0,
      // Stock suivi : produits seulement ; le seuil d'alerte déclenche « Stock bas ».
      track_stock: f.kind === "product" && f.track_stock === "on",
      stock_alert: f.kind === "product" && f.track_stock === "on" ? Math.max(0, Number(f.stock_alert) || 0) : 0,
    };
    const isNew = editing === "new";
    const id = isNew ? db.newId("art") : (editing as SyncRecord).id;
    await savePatch(db, "articles", id, isNew ? {} : (editing as SyncRecord).data, values);
    const initial = Number(f.initial_qty) || 0;
    if (isNew && values.track_stock && initial > 0) {
      await db.write("stock_moves", db.newId("stk"), {
        article_id: id, kind: "initial", created_at: new Date().toISOString(), qty: initial, date: today(), unit_cost: values.cost, created_by: session.user.id, created_by_name: session.user.name,
      });
    }
    setEditing(null);
  }

  const v = (k: string, fallback = "") => (editing && editing !== "new" ? text(editing.data[k]) : fallback);

  return (
    <section>
      <div className="page-head">
        <div>
          <h2>Produits</h2>
          <p className="muted small">{articles.length === 0 ? "Votre catalogue de produits et services" : `${articles.length} produit${articles.length > 1 ? "s" : ""}`}{levels.size > 0 ? ` · stock valorisé ${formatXaf(stockValue)}` : ""}</p>
        </div>
        <div className="actions">
          <ImportCsv kind="articles" />
          {levels.size > 0 && (
            <button onClick={() => { setEditing(null); setStockOf(null); setOrdering([...levels].filter(([, l]) => l.low).map(([id]) => id)); }}>
              Commander{lowCount > 0 ? ` (${lowCount} en stock bas)` : ""}
            </button>
          )}
          {can.manageCompany(session.user.role) && <button className="ghost" aria-expanded={editDomains} onClick={() => setEditDomains((o) => !o)}>Domaines</button>}
          <button className="primary" onClick={() => openForm("new")}>Nouveau produit</button>
        </div>
      </div>

      {editDomains && <DomainsEditor domains={domains} onClose={() => setEditDomains(false)} />}

      {editing && (
        <form className="card form-grid" onSubmit={save} key={editing === "new" ? "new" : editing.id}>
          <label>Désignation<input name="label" required defaultValue={v("label")} /></label>
          <label>Référence<input name="ref" defaultValue={v("ref")} /></label>
          <label>
            Type
            <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="service">Service</option>
              <option value="product">Bien matériel (stock)</option>
            </select>
          </label>
          <label>
            Domaine d'activité
            <select name="domain" defaultValue={v("domain")}>
              <option value="">Non classé</option>
              {[...domains, ...(v("domain") && !domains.includes(v("domain")) ? [v("domain")] : [])].map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label>
            Formule
            <select name="offer" defaultValue={v("offer")}>
              <option value="">Non précisée</option>
              <option value="annual">{OFFER_LABELS.annual}</option>
              <option value="one_off">{OFFER_LABELS.one_off}</option>
            </select>
          </label>
          <label>
            Unité
            <input name="unit" list="units-list" placeholder="h, jour, forfait, u…" defaultValue={v("unit")} />
            <datalist id="units-list">{UNITS.filter(Boolean).map((u) => <option key={u} value={u} />)}</datalist>
          </label>
          <label>Prix unitaire HT (FCFA)<input name="price" type="number" min="0" step="1" required defaultValue={v("price", "0")} /></label>
          <label>Prix d'achat HT (FCFA)<input name="cost" type="number" min="0" step="1" placeholder="Facultatif, pour la marge" defaultValue={v("cost")} /></label>
          <label>TVA %<input name="vat_rate" type="number" min="0" step="any" defaultValue={v("vat_rate", String(DEFAULT_VAT_RATE))} /></label>
          <label className="wide">
            Description
            <textarea name="description" rows={3} placeholder="Facultatif. Reprise comme détail de la ligne sur les devis et les factures." defaultValue={v("description")} />
          </label>
          {kind === "product" && <StockFields editing={editing} />}
          <div className="form-actions">
            {editing !== "new" && (
              <button type="button" className="ghost danger" onClick={async () => {
                if (confirm("Supprimer ce produit du catalogue ? Les devis et factures qui l'utilisent ne changent pas.")) {
                  await db.remove("articles", editing.id);
                  setEditing(null);
                }
              }}>Supprimer</button>
            )}
            <button type="button" className="ghost" onClick={() => setEditing(null)}>Annuler</button>
            <button className="primary">Enregistrer</button>
          </div>
        </form>
      )}

      {ordering && <PurchaseOrderForm articles={articles} levels={levels} preset={ordering} onClose={() => setOrdering(null)} />}
      <OpenOrders articles={articles} levels={levels} />

      {stockOf && articles.some((a) => a.id === stockOf) && (
        <StockPanel key={stockOf} article={articles.find((a) => a.id === stockOf)!} level={levels.get(stockOf)} onClose={() => setStockOf(null)} />
      )}

      <div className="toolbar">
        <input type="search" placeholder="Désignation, référence ou description" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Rechercher un produit" />
        <div className="segmented" role="group" aria-label="Filtrer par formule">
          <button className={!offer ? "active" : ""} aria-pressed={!offer} onClick={() => setOffer("")}>Tous</button>
          {(["annual", "one_off"] as Offer[]).map((o) => (
            <button key={o} className={offer === o ? "active" : ""} aria-pressed={offer === o} onClick={() => setOffer(offer === o ? "" : o)}>
              {OFFER_PLURAL[o]}{countOffer(o) > 0 && <span className="seg-count">{countOffer(o)}</span>}
            </button>
          ))}
        </div>
        <select value={domain} onChange={(e) => setDomain(e.target.value)} aria-label="Filtrer par domaine d'activité">
          <option value="">Tous les domaines</option>
          {filterDomains.map((d) => <option key={d} value={d}>{d}</option>)}
          <option value="-">Non classés</option>
        </select>
        {levels.size > 0 && (
          <div className="segmented" role="group" aria-label="Filtrer par stock">
            <button className={!lowOnly ? "active" : ""} aria-pressed={!lowOnly} onClick={() => setLowOnly(false)}>Tous</button>
            <button className={lowOnly ? "active" : ""} aria-pressed={lowOnly} onClick={() => setLowOnly(true)}>
              Stock bas{lowCount > 0 && <span className="seg-count">{lowCount}</span>}
            </button>
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="empty">{articles.length === 0 ? "Catalogue vide. Ajoutez vos produits et services pour les retrouver dans les devis et les factures." : "Aucun résultat."}</p>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Référence</th><th>Désignation</th><th>Domaine</th><th>Formule</th><th className="right">Prix HT</th><th className="right">Marge</th>{levels.size > 0 && <th className="right">Stock</th>}<th className="right">TVA</th><th className="col-action"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.id}>
                  <td className="mono">{text(a.data.ref)}</td>
                  <td>{text(a.data.label)}{a.data.unit ? <span className="muted"> / {text(a.data.unit)}</span> : null}{a.data.description ? <div className="art-desc muted small">{text(a.data.description)}</div> : null}</td>
                  <td>{text(a.data.domain) || <span className="muted">—</span>}</td>
                  <td>{offerOf(a.data) ? <span className={`badge${offerOf(a.data) === "annual" ? " info" : ""}`}>{OFFER_LABELS[offerOf(a.data) as Offer]}</span> : <span className="muted">—</span>}</td>
                  <td className="right mono">{formatXaf(Number(a.data.price ?? 0))}</td>
                  <td className="right mono">{marginLabel(a)}</td>
                  {levels.size > 0 && <td className="right c-stock">{(() => {
                    const l = levels.get(a.id);
                    if (!l) return <span className="muted">—</span>;
                    return (
                      <button className="link stock-link mono" onClick={() => { setEditing(null); setStockOf(a.id); }} aria-label={`Stock de ${text(a.data.label)} : ${qtyFr(l.qty)}`}>
                        {qtyFr(l.qty)}{l.low && <span className="badge danger stock-low">Stock bas</span>}
                        {ordered.get(a.id) ? <span className="on-order" title="Commandé, pas encore reçu">+{qtyFr(ordered.get(a.id)!)} en commande</span> : null}
                      </button>
                    );
                  })()}</td>}
                  <td className="right">{text(a.data.vat_rate)} %</td>
                  <td className="right col-action"><button className="ghost small" onClick={() => openForm(a)}>Modifier</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {pager}
        </div>
      )}
    </section>
  );
}

/** Liste des domaines d'activité de l'entreprise (direction), une ligne par domaine. */
function DomainsEditor({ domains, onClose }: { domains: string[]; onClose: () => void }) {
  const { db } = useApp();
  const [value, setValue] = useState(domains.join("\n"));
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const list = parseDomains(value);
    if (list.length === 0) return setError("Indiquez au moins un domaine.");
    await db.write("settings", "company", { product_domains: list });
    onClose();
  }
  return (
    <form className="card form-grid" onSubmit={submit} aria-label="Domaines d'activité">
      <label className="wide">
        Domaines d'activité, un par ligne
        <textarea rows={Math.min(10, Math.max(4, domains.length + 1))} value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      <p className="wide hint">Retirer un domaine de la liste ne modifie pas les produits qui le portent : ils restent retrouvables avec le filtre.</p>
      {error && <p className="error wide" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="ghost" onClick={onClose}>Annuler</button>
        <button className="primary">Enregistrer</button>
      </div>
    </form>
  );
}

/** Marge unitaire en pourcentage du prix de vente, si le prix d'achat est connu. */
function marginLabel(a: SyncRecord): string {
  const c = a.data.cost;
  const p = Number(a.data.price ?? 0);
  if (c === undefined || c === null || c === "" || p <= 0) return "—";
  return `${Math.round(((p - Number(c)) / p) * 100)} %`;
}

/** Champs de stock d'un produit : suivi, seuil d'alerte, stock de départ. */
function StockFields({ editing }: { editing: SyncRecord | "new" }) {
  const existing = editing === "new" ? null : editing;
  const [tracked, setTracked] = useState(existing ? Boolean(existing.data.track_stock) : false);
  return (
    <fieldset className="stock-fields">
      <label className="check-inline">
        <input type="checkbox" name="track_stock" checked={tracked} onChange={(e) => setTracked(e.target.checked)} />
        Suivre le stock de ce produit
      </label>
      {tracked && (
        <>
          <label>Seuil d'alerte<input name="stock_alert" type="number" min="0" step="any" defaultValue={existing ? text(existing.data.stock_alert) || "0" : "0"} /></label>
          {!existing && <label>Stock de départ<input name="initial_qty" type="number" min="0" step="any" defaultValue="0" /></label>}
          <p className="hint">Les ventes font sortir le stock automatiquement : au bon de livraison, sinon à la facture validée. Les entrées se saisissent depuis la colonne Stock.</p>
        </>
      )}
    </fieldset>
  );
}

type StockAction = "purchase" | "adjust" | null;

/** Fiche de stock d'un produit : niveau, valeur, réceptions, corrections et historique. */
function StockPanel({ article, level, onClose }: { article: SyncRecord; level: StockLevel | undefined; onClose: () => void }) {
  const { db, session, go } = useApp();
  const { moves } = useStock();
  const [action, setAction] = useState<StockAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState<StockMoveKind>("inventory");
  const unit = text(article.data.unit);
  const history = moves.filter((m) => m.articleId === article.id).slice(0, 15);
  const q = level?.qty ?? 0;

  async function receive(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const qty = Number(f.qty);
    const cost = Math.round(Number(f.unit_cost) || 0);
    if (!(qty > 0)) return setError("Indiquez la quantité reçue.");
    await db.write("stock_moves", db.newId("stk"), {
      article_id: article.id, kind: "purchase", created_at: new Date().toISOString(), qty, unit_cost: cost, supplier: f.supplier.trim(), reference: f.reference.trim(),
      date: f.date || today(), created_by: session.user.id, created_by_name: session.user.name,
    });
    // Le prix d'achat de l'article devient le coût moyen pondéré : marge et valeur du stock suivent.
    if (cost > 0) await db.write("articles", article.id, { cost: weightedCost(q, level?.unitCost ?? null, qty, cost) });
    setAction(null);
  }

  async function adjust(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const n = Number(f.qty);
    if (f.qty === "" || !(n >= 0)) return setError("Indiquez une quantité positive.");
    const delta = reason === "inventory" ? n - q : reason === "return" ? n : -n;
    if (delta === 0) return setError(reason === "inventory" ? "Le stock compté est déjà celui affiché." : "Indiquez une quantité.");
    await db.write("stock_moves", db.newId("stk"), {
      article_id: article.id, kind: reason, created_at: new Date().toISOString(), qty: delta, note: f.note.trim(), date: f.date || today(),
      created_by: session.user.id, created_by_name: session.user.name,
    });
    setAction(null);
  }

  return (
    <div className="card stock-panel" aria-label={`Stock de ${text(article.data.label)}`} role="region">
      <div className="stock-head">
        <div>
          <div className="aside-label">Stock · {text(article.data.label)}</div>
          <div className={`aside-amount mono${level?.low ? " danger-text" : ""}`} data-testid="stock-qty">{qtyFr(q)}{unit ? ` ${unit}` : ""}</div>
          <p className="aside-sub">
            {level?.unitCost !== null && level?.unitCost !== undefined ? `Coût moyen ${formatXaf(level.unitCost)} · valeur ${formatXaf(level.value)}` : "Coût d'achat inconnu : renseignez-le à la réception."}
            {level && level.alert > 0 ? ` · alerte à ${qtyFr(level.alert)}` : ""}
          </p>
        </div>
        <div className="actions">
          <button className={action === "purchase" ? "primary" : ""} onClick={() => { setError(null); setAction(action === "purchase" ? null : "purchase"); }}>Réception fournisseur</button>
          <button className={action === "adjust" ? "primary" : ""} onClick={() => { setError(null); setAction(action === "adjust" ? null : "adjust"); }}>Corriger le stock</button>
          <button className="ghost" onClick={onClose}>Fermer</button>
        </div>
      </div>

      {action === "purchase" && (
        <form className="form-grid stock-form" onSubmit={receive}>
          <label>Quantité reçue<input name="qty" type="number" min="0" step="any" required autoFocus /></label>
          <label>Coût d'achat unitaire HT (FCFA)<input name="unit_cost" type="number" min="0" step="1" defaultValue={level?.unitCost ?? ""} /></label>
          <label>Fournisseur<input name="supplier" /></label>
          <label>N° du bon ou de la facture fournisseur<input name="reference" /></label>
          <label>Reçu le<input name="date" type="date" defaultValue={today()} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="form-actions"><button className="primary">Enregistrer la réception</button></div>
        </form>
      )}
      {action === "adjust" && (
        <form className="form-grid stock-form" onSubmit={adjust}>
          <label>Motif
            <select value={reason} onChange={(e) => setReason(e.target.value as StockMoveKind)}>
              {(["inventory", "return", "loss"] as StockMoveKind[]).map((k) => <option key={k} value={k}>{STOCK_MOVE_LABELS[k]}</option>)}
            </select>
          </label>
          <label>{reason === "inventory" ? "Quantité comptée" : reason === "return" ? "Quantité retournée" : "Quantité perdue"}<input name="qty" type="number" min="0" step="any" required autoFocus /></label>
          <label>Commentaire<input name="note" placeholder="Facultatif" /></label>
          <label>Le<input name="date" type="date" defaultValue={today()} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="form-actions"><button className="primary">Enregistrer la correction</button></div>
        </form>
      )}

      <h3 className="stock-history-title">Mouvements</h3>
      {history.length === 0 ? <p className="muted small">Aucun mouvement pour l'instant.</p> : (
        <ul className="stock-history">
          {history.map((m, i) => (
            <li key={`${m.sourceId}-${i}`}>
              <span className="muted">{formatDate(m.date)}</span>
              {m.table === "stock_moves" ? <span>{m.label}</span>
                : <button className="link" onClick={() => go(m.table === "invoices" ? "invoices" : "quotes", m.sourceId)}>{m.label}</button>}
              <span className={`mono ${m.qty < 0 ? "" : "ok-text"}`}>{m.qty > 0 ? "+" : ""}{qtyFr(m.qty)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
