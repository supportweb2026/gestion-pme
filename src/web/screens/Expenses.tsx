import { useState, type FormEvent } from "react";
import { can, formatDate, text, today, useApp, useSettings, useTable } from "../context.ts";
import { formatXaf, PAYMENT_METHODS } from "../../shared/invoice.ts";
import type { SyncRecord } from "../../shared/sync.ts";
import { EXPENSE_CATEGORIES } from "../../shared/accounting.ts";
import { prepareReceipt, ReceiptViewer } from "../receipts.tsx";
import { POSTE_LABELS, POSTES } from "../../shared/projectBudget.ts";
import { stagesOf } from "../../shared/projectControl.ts";
import { expenseVatRates, fiscalSettings } from "../../shared/taxes.ts";

export { EXPENSE_CATEGORIES };

const STATUS: Record<string, { label: string; tone: string }> = {
  approved: { label: "Validée", tone: "ok" },
  pending: { label: "À valider", tone: "warn" },
  rejected: { label: "Refusée", tone: "danger" },
};

export function Expenses() {
  const { db, session } = useApp();
  const all = useTable("expenses");
  const projects = useTable("projects");
  const stages = useTable("project_stages");
  // Lot 4 : poste du budget et étape, proposés seulement quand un projet est choisi.
  const [projectId, setProjectId] = useState("");
  const [month, setMonth] = useState(today().slice(0, 7));
  const [editing, setEditing] = useState<SyncRecord | "new" | null>(null);
  const approver = can.approveExpenses(session.user.role);
  // Le comptable saisit des dépenses validées d'office et peut les corriger (règle du serveur).
  const booker = approver || session.user.role === "accountant";
  const ownOnly = session.user.role === "employee";

  const visible = all.filter((e) => !ownOnly || e.data.created_by === session.user.id);
  const rows = visible
    .filter((e) => text(e.data.date).startsWith(month))
    .sort((a, b) => text(b.data.date).localeCompare(text(a.data.date)));
  const approved = rows.filter((e) => e.data.status !== "rejected");
  const total = approved.reduce((n, e) => n + Number(e.data.amount ?? 0), 0);
  const byCategory = new Map<string, number>();
  for (const e of approved) byCategory.set(text(e.data.category), (byCategory.get(text(e.data.category)) ?? 0) + Number(e.data.amount ?? 0));
  const pending = visible.filter((e) => e.data.status === "pending");

  const settings = useSettings();
  const closedUntil = text(settings.closed_until);
  const vatRates = fiscalSettings(settings).vatRates;
  const [formError, setFormError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Blob | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);

  async function pickReceipt(file: File | undefined) {
    setFormError(null);
    if (!file) return setReceipt(null);
    try {
      setReceipt(await prepareReceipt(file));
    } catch (e) {
      setReceipt(null);
      setFormError(e instanceof Error ? e.message : "Fichier illisible.");
    }
  }

  async function save(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.currentTarget)) as Record<string, string>;
    if (closedUntil && f.date <= closedUntil) {
      setFormError(`Période clôturée jusqu'au ${formatDate(closedUntil)} : choisissez une date ultérieure.`);
      return;
    }
    const amount = Math.round(Number(f.amount.replace(/\s/g, "").replace(",", ".")) || 0);
    if (amount <= 0) {
      setFormError("Indiquez un montant supérieur à zéro.");
      return;
    }
    setFormError(null);
    const values: Record<string, unknown> = {
      date: f.date,
      amount,
      vat_rate: Number(f.vat_rate) || 0,
      category: f.category,
      supplier: f.supplier.trim(),
      description: f.description.trim(),
      method: f.method,
      project_id: f.project_id ?? "",
      poste: f.project_id ? f.poste ?? "" : "",
      stage_id: f.project_id ? f.stage_id ?? "" : "",
    };
    // La photo est gardée sur l'appareil puis envoyée à la prochaine synchronisation.
    if (receipt) {
      const fileId = db.newId("rcpt");
      await db.putFile(fileId, receipt, false);
      values.receipt_id = fileId;
    }
    if (editing === "new") {
      Object.assign(values, {
        status: booker ? "approved" : "pending",
        created_by: session.user.id,
        created_by_name: session.user.name,
      });
      await db.write("expenses", db.newId("dep"), values);
    } else if (editing) {
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(values)) if (editing.data[k] !== v) patch[k] = v;
      if (Object.keys(patch).length) await db.write("expenses", editing.id, patch);
    }
    setEditing(null);
    setReceipt(null);
  }

  const decide = (e: SyncRecord, status: "approved" | "rejected") =>
    db.write("expenses", e.id, { status, decided_by: session.user.id, decided_at: new Date().toISOString() });

  const v = (k: string, fallback = "") => (editing && editing !== "new" ? text(editing.data[k]) : fallback);
  const canEdit = (e: SyncRecord) =>
    !(closedUntil && text(e.data.date) <= closedUntil)
    && (booker || (e.data.created_by === session.user.id && (e.data.status === "pending" || e.data.status === "rejected")));

  return (
    <section>
      <div className="section-head">
        <h2>Dépenses</h2>
        <button className="primary" onClick={() => { setEditing("new"); setProjectId(""); }}>Nouvelle dépense</button>
      </div>

      {editing && (
        <form className="card form-grid" onSubmit={save} key={editing === "new" ? "new" : editing.id}>
          <label>Date<input name="date" type="date" required defaultValue={v("date", today())} /></label>
          <label>Montant TTC (FCFA)<input name="amount" inputMode="numeric" required defaultValue={v("amount")} /></label>
          <label>
            Catégorie
            <select name="category" defaultValue={v("category", "supplies")}>
              {Object.entries(EXPENSE_CATEGORIES).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}
            </select>
          </label>
          <label>Fournisseur<input name="supplier" defaultValue={v("supplier")} /></label>
          <label>Description<input name="description" defaultValue={v("description")} /></label>
          <label>
            Payé par
            <select name="method" defaultValue={v("method", "cash")}>
              {Object.entries(PAYMENT_METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          {projects.length > 0 && (
            <label>
              Projet
              <select name="project_id" defaultValue={v("project_id")} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Aucun</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{text(p.data.name)}</option>)}
              </select>
            </label>
          )}
          {projectId && (
            <label>
              Poste du budget
              <select name="poste" defaultValue={v("poste")}>
                <option value="">Selon la catégorie</option>
                {POSTES.filter((p) => p !== "labour").map((p) => <option key={p} value={p}>{POSTE_LABELS[p]}</option>)}
              </select>
            </label>
          )}
          {projectId && stagesOf(projectId, stages).length > 0 && (
            <label>
              Étape
              <select name="stage_id" defaultValue={v("stage_id")}>
                <option value="">Aucune étape</option>
                {stagesOf(projectId, stages).map((st) => <option key={st.id} value={st.id}>{text(st.data.name)}</option>)}
              </select>
            </label>
          )}
          <label>
            TVA récupérable
            <select name="vat_rate" defaultValue={v("vat_rate", "0")}>
              <option value="0">Aucune</option>
              {expenseVatRates(vatRates, Number(v("vat_rate", "0")) || 0).map((r) => <option key={r} value={String(r)}>{r} %</option>)}
            </select>
          </label>
          <label>
            Justificatif (photo ou PDF)
            <input type="file" accept="image/*,application/pdf" capture="environment" onChange={(e) => pickReceipt(e.target.files?.[0])} aria-label="Justificatif" />
            {receipt ? <span className="muted small">Prêt · {Math.round(receipt.size / 1024)} Ko</span>
              : editing !== "new" && editing?.data.receipt_id ? <span className="muted small">Un justificatif est déjà joint ; en choisir un autre le remplace.</span> : null}
          </label>
          {formError && <p className="error wide" role="alert">{formError}</p>}
          <div className="form-actions">
            {editing !== "new" && (
              <button type="button" className="ghost danger" onClick={async () => {
                if (confirm("Supprimer cette dépense ?")) {
                  await db.remove("expenses", editing.id);
                  setEditing(null);
                }
              }}>Supprimer</button>
            )}
            <button type="button" className="ghost" onClick={() => { setEditing(null); setReceipt(null); }}>Annuler</button>
            <button className="primary">Enregistrer</button>
          </div>
        </form>
      )}

      {approver && pending.length > 0 && (
        <div className="card section-card">
          <h3>{pending.length} dépense(s) à valider</h3>
          <table>
            <tbody>
              {pending.map((e) => (
                <tr key={e.id}>
                  <td>{formatDate(e.data.date)}</td>
                  <td>{text(e.data.created_by_name)}</td>
                  <td>{EXPENSE_CATEGORIES[text(e.data.category)]?.label}</td>
                  <td>{text(e.data.description) || text(e.data.supplier)}</td>
                  <td className="right mono">{formatXaf(Number(e.data.amount))}</td>
                  <td className="right nowrap">
                    <button className="ghost small" onClick={() => decide(e, "rejected")}>Refuser</button>{" "}
                    <button className="small primary" onClick={() => decide(e, "approved")}>Valider</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="toolbar">
        <label className="inline">Mois <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <span className="muted">Total du mois : <strong className="mono">{formatXaf(total)}</strong></span>
      </div>

      {byCategory.size > 0 && (
        <div className="chips">
          {[...byCategory.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => (
            <span key={k} className="chip">{EXPENSE_CATEGORIES[k]?.label ?? k} · <span className="mono">{formatXaf(n)}</span></span>
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        <p className="empty">Aucune dépense ce mois-ci.</p>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Catégorie</th><th>Fournisseur / description</th><th>Saisie par</th><th>Statut</th><th className="right">Montant TTC</th><th /></tr></thead>
            <tbody>
              {rows.map((e) => {
                const st = STATUS[text(e.data.status)] ?? STATUS.approved;
                return (
                  <tr key={e.id}>
                    <td>{formatDate(e.data.date)}</td>
                    <td>{EXPENSE_CATEGORIES[text(e.data.category)]?.label ?? text(e.data.category)}</td>
                    <td>{[text(e.data.supplier), text(e.data.description)].filter(Boolean).join(" · ")}</td>
                    <td className="muted">{text(e.data.created_by_name)}</td>
                    <td><span className={`badge ${st.tone}`}>{st.label}</span></td>
                    <td className="right mono">{formatXaf(Number(e.data.amount))}</td>
                    <td className="right nowrap">
                      {e.data.receipt_id ? <button className="ghost small" onClick={() => setViewing(String(e.data.receipt_id))} aria-label="Voir le justificatif">Justificatif</button> : null}
                      {canEdit(e) && <button className="ghost small" onClick={() => { setEditing(e); setProjectId(text(e.data.project_id)); }}>Modifier</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {viewing && <ReceiptViewer id={viewing} onClose={() => setViewing(null)} />}
    </section>
  );
}
