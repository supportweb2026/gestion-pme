/**
 * Agents : la force de vente. Chaque fiche réunit l'identité, le contrat et ses
 * échéances RH, les clients dont l'agent est le chef de marque et son objectif
 * commercial de l'année, avec la progression.
 *
 * La direction et le directeur commercial voient toute l'équipe ; un agent ne reçoit
 * du serveur que sa propre fiche et ses propres ventes.
 */
import { useMemo, useState, type FormEvent } from "react";
import { can, formatDate, normalize, text, today, useApp, useTable } from "../context.ts";
import { formatXaf } from "../../shared/invoice.ts";
import { agentName, agentTarget, CONTRACT_TYPES, daysUntil, hrDeadlines, type HrDeadline } from "../../shared/sales.ts";
import type { SyncRecord } from "../../shared/sync.ts";
import { assignClient, proratedTarget, revenueByAgent, useSalesFacts } from "../salesStats.ts";
import { Initials } from "./ProjectIcons.tsx";

/** Fenêtre d'alerte des échéances RH (contrats à renouveler, fins d'essai…). */
export const HR_WINDOW_DAYS = 60;

export function Agents() {
  const { session } = useApp();
  const agents = useTable("agents");
  const clients = useTable("clients");
  const sales = useSalesFacts();
  const [open, setOpen] = useState<SyncRecord | "new" | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const role = session.user.role;
  const manage = can.manageAgents(role);
  const day = today();
  const year = Number(day.slice(0, 4));
  const revenue = useMemo(() => revenueByAgent(sales, `${year}-01-01`, `${year}-12-31`), [sales, year]);

  const list = useMemo(() => [...agents]
    .filter((a) => showInactive || a.data.active !== false)
    .sort((a, b) => Number(a.data.active === false) - Number(b.data.active === false) || agentName(a).localeCompare(agentName(b), "fr")), [agents, showInactive]);
  const active = agents.filter((a) => a.data.active !== false);
  const clientCount = (id: string) => clients.filter((c) => c.data.agent_id === id && !c.data._deleted).length;
  const nextDeadline = (a: SyncRecord): HrDeadline | null => hrDeadlines(a).find((d) => d.date >= day) ?? null;
  const dueSoon = active.flatMap((a) => hrDeadlines(a).filter((d) => d.date >= day && daysUntil(day, d.date) <= HR_WINDOW_DAYS));
  const teamTarget = active.reduce((n, a) => n + agentTarget(a, year), 0);
  const teamRevenue = active.reduce((n, a) => n + (revenue.get(a.id) ?? 0), 0);
  const unassigned = clients.filter((c) => !c.data.agent_id && !c.data._deleted).length;

  if (open) {
    return <AgentSheet record={open === "new" ? null : open} manage={manage} revenue={open === "new" ? 0 : revenue.get(open.id) ?? 0} year={year} onClose={() => setOpen(null)} />;
  }

  return (
    <section className="agents">
      <div className="page-head">
        <div>
          <h2>Agents</h2>
          <p className="muted small">{manage ? "La force de vente : contrats, clients suivis et objectifs de l'année" : "Votre fiche, vos clients et votre objectif de l'année"}</p>
        </div>
        {manage && <div className="actions"><button className="primary" onClick={() => setOpen("new")}>Nouvel agent</button></div>}
      </div>

      {manage && (
        <div className="kpis">
          <div className="kpi"><div className="kpi-label">Agents actifs</div><div className="kpi-value">{active.length}</div><div className="kpi-sub">{unassigned > 0 ? `${unassigned} client${unassigned > 1 ? "s" : ""} sans chef de marque` : "chaque client a son chef de marque"}</div></div>
          <div className="kpi"><div className="kpi-label">Ventes de l'équipe {year} (HT)</div><div className="kpi-value mono">{formatXaf(teamRevenue)}</div><div className="kpi-sub">{teamTarget ? `${Math.round((teamRevenue / teamTarget) * 100)} % de l'objectif cumulé` : "aucun objectif fixé"}</div></div>
          <div className="kpi"><div className="kpi-label">Objectifs cumulés {year}</div><div className="kpi-value mono">{teamTarget ? formatXaf(teamTarget) : "—"}</div><div className="kpi-sub">somme des objectifs des agents actifs</div></div>
          <div className="kpi"><div className="kpi-label">Échéances RH à {HR_WINDOW_DAYS} jours</div><div className="kpi-value">{dueSoon.length}</div><div className={`kpi-sub${dueSoon.length ? " danger" : ""}`}>{dueSoon.length ? "contrats ou essais à traiter" : "rien à renouveler"}</div></div>
        </div>
      )}

      {agents.length > active.length && (
        <div className="toolbar">
          <label className="check-inline"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />Afficher les agents partis</label>
        </div>
      )}

      {list.length === 0 ? (
        <p className="empty">{manage ? "Aucun agent pour l'instant. Créez une fiche par commercial, puis répartissez les clients." : "Votre fiche agent n'a pas encore été créée."}</p>
      ) : (
        <div className="card table-wrap">
          <table className="agents-table">
            <thead><tr><th>Agent</th><th>Contrat</th><th>Prochaine échéance RH</th><th className="right">Clients</th><th>Ventes {year} / objectif</th><th className="col-action"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {list.map((a) => {
                const next = nextDeadline(a);
                const target = agentTarget(a, year);
                const done = revenue.get(a.id) ?? 0;
                const ratio = target ? done / target : 0;
                const expected = target ? proratedTarget(target, day) : 0;
                return (
                  <tr key={a.id} className={a.data.active === false ? "inactive" : ""}>
                    <td>
                      <span className="person">
                        <Initials name={agentName(a)} />
                        <span><button className="link-name" onClick={() => setOpen(a)}>{agentName(a) || "Sans nom"}</button>{a.data.job ? <span className="muted small">{text(a.data.job)}</span> : null}</span>
                      </span>
                    </td>
                    <td>{CONTRACT_TYPES[text(a.data.contract_type)] ?? <span className="muted">—</span>}{a.data.hire_date ? <span className="muted small"> · depuis {formatDate(a.data.hire_date)}</span> : null}</td>
                    <td>{next ? <>{next.label} <span className={`badge${daysUntil(day, next.date) <= HR_WINDOW_DAYS ? " warn" : ""}`}>{formatDate(next.date)}</span></> : <span className="muted">—</span>}</td>
                    <td className="right mono">{clientCount(a.id) || "—"}</td>
                    <td className="agent-progress">
                      <span className="mono">{formatXaf(done)}</span>
                      {target > 0 ? (
                        <>
                          <span className="muted small"> / {formatXaf(target)} · {Math.round(ratio * 100)} %</span>
                          <div className="split-bar" role="progressbar" aria-label={`Objectif de ${agentName(a)}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(ratio * 100))}>
                            {done > 0 && <span className={done >= expected ? "soon" : "late"} style={{ width: `${Math.min(100, Math.max(2, ratio * 100))}%` }} />}
                          </div>
                        </>
                      ) : <span className="muted small"> · objectif non fixé</span>}
                    </td>
                    <td className="right col-action"><button className="ghost small" onClick={() => setOpen(a)}>{manage ? "Modifier" : "Ouvrir"}</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {manage && <p className="muted small">Barre bleue : l'agent est en avance sur son objectif au prorata de l'année ; rouge : en retard.</p>}
    </section>
  );
}

const CONTRACTS_WITH_END = ["cdd", "stage", "apprentissage", "freelance", "consultant"];

/** Fiche d'un agent : lecture pour l'agent, saisie pour la direction. */
function AgentSheet({ record, manage, revenue, year, onClose }: { record: SyncRecord | null; manage: boolean; revenue: number; year: number; onClose: () => void }) {
  const { db, session } = useApp();
  const team = useTable("team_members");
  const clients = useTable("clients");
  const agents = useTable("agents");
  const quotes = useTable("quotes");
  const invoices = useTable("invoices");
  const credits = useTable("credit_notes");
  const d = record?.data ?? {};
  const [contract, setContract] = useState(text(d.contract_type));
  const [deadlines, setDeadlines] = useState<HrDeadline[]>(() => (Array.isArray(d.hr_deadlines) ? (d.hr_deadlines as HrDeadline[]) : []).map((x) => ({ ...x })));
  // null : pas encore touché, la sélection suit les clients de l'agent (chargés après l'ouverture).
  const [picked, setAssigned] = useState<Set<string> | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mine = useMemo(() => (record ? clients.filter((c) => c.data.agent_id === record.id) : []), [clients, record]);
  const assigned = picked ?? new Set(mine.map((c) => c.id));
  const accounts = team.filter((m) => m.data.user_id && m.data.active !== false);
  const agentOf = (id: string) => agents.find((a) => a.id === id);
  const target = agentTarget(record, year);
  const q = normalize(query.trim());
  const pickable = clients
    .filter((c) => !c.data._deleted && (!q || normalize(`${text(c.data.name)} ${text(c.data.city)}`).includes(q)))
    .sort((a, b) => Number(assigned.has(b.id)) - Number(assigned.has(a.id)) || text(a.data.name).localeCompare(text(b.data.name), "fr"))
    .slice(0, 60);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    if (!f.last_name.trim() && !f.first_name.trim()) return setError("Indiquez au moins le nom de l'agent.");
    const goal = f.target.replace(/\s/g, "");
    if (goal !== "" && !(Number(goal) >= 0)) return setError("Indiquez l'objectif en FCFA, sans décimales.");
    const clean = deadlines.filter((x) => x.label.trim() && x.date).map((x) => ({ label: x.label.trim().slice(0, 80), date: x.date }));
    if (deadlines.some((x) => (x.label.trim() && !x.date) || (!x.label.trim() && x.date))) return setError("Chaque échéance RH a un libellé et une date.");
    const targets = { ...((d.targets as Record<string, number>) ?? {}) };
    if (goal === "") delete targets[String(year)];
    else targets[String(year)] = Math.round(Number(goal));
    const patch: Record<string, unknown> = {
      first_name: f.first_name.trim(), last_name: f.last_name.trim(), job: f.job.trim(), user_id: f.user_id,
      hire_date: f.hire_date, contract_type: f.contract_type, contract_end: CONTRACTS_WITH_END.includes(f.contract_type) ? f.contract_end ?? "" : "",
      trial_end: f.trial_end, hr_deadlines: clean, targets,
    };
    if (!record) Object.assign(patch, { active: true, created_by: session.user.id, created_at: new Date().toISOString() });
    if (patch.user_id && agents.some((a) => a.id !== record?.id && a.data.user_id === patch.user_id && a.data.active !== false)) {
      return setError("Ce compte Gestia est déjà rattaché à une autre fiche agent.");
    }
    setBusy(true);
    try {
      const id = record?.id ?? db.newId("ag");
      await db.write("agents", id, patch);
      // Répartition des clients : ceux cochés passent à cet agent, ceux décochés n'ont plus de chef de marque.
      const docs = { quotes, invoices, credits };
      for (const c of clients) {
        const has = c.data.agent_id === id;
        if (assigned.has(c.id) && !has) await assignClient(db, c, id, docs);
        else if (!assigned.has(c.id) && has) await assignClient(db, c, "", docs);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "La fiche n'a pas pu être enregistrée.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive() {
    if (!record) return;
    const leaving = record.data.active !== false;
    if (leaving && !confirm(`Marquer ${agentName(record)} comme parti ? Sa fiche et ses ventes restent consultables ; ses clients gardent leur chef de marque tant que vous ne les répartissez pas.`)) return;
    await db.write("agents", record.id, { active: !leaving });
    onClose();
  }

  if (!manage) {
    // Lecture seule : l'agent consulte sa fiche.
    const next = record ? hrDeadlines(record) : [];
    return (
      <section className="agent-sheet">
        <button className="link back-link" onClick={onClose}>← Agents</button>
        <h2>{agentName(record) || "Ma fiche"}</h2>
        <div className="kpis three">
          <div className="kpi"><div className="kpi-label">Mes ventes {year} (HT)</div><div className="kpi-value mono">{formatXaf(revenue)}</div><div className="kpi-sub">factures validées, avoirs déduits</div></div>
          <div className="kpi"><div className="kpi-label">Objectif {year}</div><div className="kpi-value mono">{target ? formatXaf(target) : "—"}</div><div className="kpi-sub">{target ? `${Math.round((revenue / target) * 100)} % atteint` : "pas encore fixé"}</div></div>
          <div className="kpi"><div className="kpi-label">Mes clients</div><div className="kpi-value">{mine.length}</div><div className="kpi-sub">dont je suis le chef de marque</div></div>
        </div>
        <div className="card section-card">
          <dl className="facts">
            <div><dt>Poste</dt><dd>{text(d.job) || "—"}</dd></div>
            <div><dt>Contrat</dt><dd>{CONTRACT_TYPES[text(d.contract_type)] ?? "—"}{d.hire_date ? `, depuis le ${formatDate(d.hire_date)}` : ""}</dd></div>
            {next.map((x) => <div key={`${x.label}${x.date}`}><dt>{x.label}</dt><dd>{formatDate(x.date)}</dd></div>)}
          </dl>
          {mine.length > 0 && <p className="muted small">Clients : {mine.map((c) => text(c.data.name)).join(", ")}</p>}
        </div>
      </section>
    );
  }

  return (
    <section className="agent-sheet">
      <button className="link back-link" onClick={onClose}>← Agents</button>
      <form className="card form-grid section-card" onSubmit={save} aria-label="Fiche agent">
        <h3 className="wide">{record ? agentName(record) : "Nouvel agent"}</h3>
        <label>Prénoms<input name="first_name" defaultValue={text(d.first_name)} autoFocus={!record} /></label>
        <label>Nom<input name="last_name" defaultValue={text(d.last_name)} /></label>
        <label>Poste<input name="job" defaultValue={text(d.job)} placeholder="Ex. : Chef de marque" /></label>
        <label>
          Compte Gestia
          <select name="user_id" defaultValue={text(d.user_id)}>
            <option value="">Aucun</option>
            {accounts.map((m) => <option key={m.id} value={text(m.data.user_id)}>{text(m.data.name)}</option>)}
          </select>
          <small className="hint">L'agent verra alors ses ventes et sa progression, et rien d'autre.</small>
        </label>
        <label>Date d'embauche<input name="hire_date" type="date" defaultValue={text(d.hire_date)} /></label>
        <label>
          Type de contrat
          <select name="contract_type" value={contract} onChange={(e) => setContract(e.target.value)}>
            <option value="">Non précisé</option>
            {Object.entries(CONTRACT_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        {CONTRACTS_WITH_END.includes(contract) && <label>Fin du contrat<input name="contract_end" type="date" defaultValue={text(d.contract_end)} /></label>}
        <label>Fin de la période d'essai<input name="trial_end" type="date" defaultValue={text(d.trial_end)} /></label>
        <label>Objectif commercial {year} (FCFA HT)<input name="target" inputMode="numeric" defaultValue={target || ""} placeholder="Ex. : 60000000" /></label>

        <fieldset className="wide hr-deadlines">
          <legend>Autres échéances RH</legend>
          {deadlines.map((x, i) => (
            <div className="hr-row" key={i}>
              <input aria-label="Échéance" placeholder="Ex. : Visite médicale, entretien annuel" value={x.label} onChange={(e) => setDeadlines((l) => l.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} />
              <input aria-label="Date de l'échéance" type="date" value={x.date} onChange={(e) => setDeadlines((l) => l.map((y, j) => (j === i ? { ...y, date: e.target.value } : y)))} />
              <button type="button" className="ghost small" onClick={() => setDeadlines((l) => l.filter((_, j) => j !== i))}>Retirer</button>
            </div>
          ))}
          <button type="button" className="link small" onClick={() => setDeadlines((l) => [...l, { label: "", date: "" }])}>+ Ajouter une échéance</button>
        </fieldset>

        <fieldset className="wide assign-clients">
          <legend>Clients assignés ({assigned.size})</legend>
          <p className="hint">L'agent devient le chef de marque des clients cochés : leurs nouvelles ventes lui sont attribuées. Les ventes passées gardent leur agent.</p>
          <input type="search" placeholder="Rechercher un client" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Rechercher un client à assigner" />
          <ul className="check-list">
            {pickable.map((c) => {
              const other = c.data.agent_id && c.data.agent_id !== record?.id ? agentOf(text(c.data.agent_id)) : undefined;
              return (
                <li key={c.id}>
                  <label className="check-inline">
                    <input type="checkbox" checked={assigned.has(c.id)} onChange={(e) => { const n = new Set(assigned); if (e.target.checked) n.add(c.id); else n.delete(c.id); setAssigned(n); }} />
                    {text(c.data.name)}
                    {other && !assigned.has(c.id) && <span className="muted small"> · suivi par {agentName(other)}</span>}
                  </label>
                </li>
              );
            })}
          </ul>
          {clients.length > pickable.length && <p className="muted small">Affinez la recherche pour voir les autres clients.</p>}
        </fieldset>

        {error && <p className="error wide" role="alert">{error}</p>}
        <div className="form-actions">
          {record && <button type="button" className="ghost" onClick={toggleActive}>{record.data.active === false ? "Réactiver" : "Marquer comme parti"}</button>}
          <button type="button" className="ghost" onClick={onClose}>Annuler</button>
          <button className="primary" disabled={busy}>Enregistrer</button>
        </div>
      </form>
    </section>
  );
}
