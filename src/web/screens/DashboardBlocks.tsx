/**
 * Blocs des tableaux de bord par interface (débrief du 30/12).
 *  - Direction : actions comptables, échéances fiscales (30 j) et RH (60 j), tendance des
 *    ventes sur 3 mois contre N-1, 5 premiers clients et produits, dernières ventes, tâches.
 *  - Commercial : dernières ventes, 3 meilleurs vendeurs du mois, objectifs, tâches, RH.
 *  - Agent : ses ventes et sa progression ; il ne reçoit du serveur que ses propres ventes.
 * Rien n'est cliquable en dehors des lignes et des boutons qui mènent quelque part.
 */
import { useMemo } from "react";
import { formatDate, tabsFor, text, today, useApp, useSettings, useSyncStatus, useTable, type Tab } from "../context.ts";
import { formatXaf } from "../../shared/invoice.ts";
import { agentName, agentTarget, hrDeadlines } from "../../shared/sales.ts";
import { quoteTypeOf, isSlipType } from "../../shared/documents.ts";
import {
  accountingActions, collectPriorities, daysBetween, lastSentQuotes, lastSignedDeals, lastSoldLines,
  pendingWork, salesTrend, taxCalendar, topBy, upcomingTaxes, type ActionKey, type WorkItem,
} from "../../shared/dashboard.ts";
import type { SyncRecord } from "../../shared/sync.ts";
import { netXafOf } from "../ledger.ts";
import { proratedTarget, revenueByAgent, useSalesFacts } from "../salesStats.ts";
import { Initials } from "./ProjectIcons.tsx";
import { Gains } from "./Gains.tsx";

const HR_DAYS = 60;
const TAX_DAYS = 30;

type GoIf = (t: Tab, id?: string) => (() => void) | undefined;

const monthLabel = (ym: string, opts: Intl.DateTimeFormatOptions = { month: "long" }) =>
  new Date(`${ym}-15T12:00:00Z`).toLocaleDateString("fr-FR", { ...opts, timeZone: "UTC" });
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const inDaysText = (d: number) => (d < 0 ? `${-d} j de retard` : d === 0 ? "aujourd'hui" : d === 1 ? "demain" : `dans ${d} j`);

/** Écran d'un document de la table des devis selon son type (devis, commande, bon). */
function quoteTab(q: SyncRecord): Tab {
  const t = quoteTypeOf(q.data);
  if (isSlipType(t)) return "deliveries";
  return t === "order" || t === "intervention" ? "orders" : "quotes";
}

/** Ligne de liste : cliquable seulement si elle mène quelque part. */
function Row({ onOpen, title, sub, right, rightSub, rightTone }: {
  onOpen?: () => void; title: string; sub?: React.ReactNode; right?: string; rightSub?: string; rightTone?: string;
}) {
  const body = (
    <>
      <span className="grow">
        <b>{title}</b>
        {sub ? <small>{sub}</small> : null}
      </span>
      {(right || rightSub) && (
        <span className="grow row-end">
          {right ? <b className="mono">{right}</b> : null}
          {rightSub ? <small className={rightTone}>{rightSub}</small> : null}
        </span>
      )}
    </>
  );
  return <li>{onOpen ? <button className="row-link" onClick={onOpen}>{body}</button> : <div className="row-static">{body}</div>}</li>;
}

function Empty({ children, ok = false }: { children: React.ReactNode; ok?: boolean }) {
  return (
    <p className="empty-inline">
      {ok && <span className="ok-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5 9-10" /></svg></span>}
      {children}
    </p>
  );
}

function ListCard({ title, count, tone, action, children, testid }: {
  title: string; count?: number; tone?: string; action?: { label: string; onClick?: () => void }; children: React.ReactNode; testid?: string;
}) {
  return (
    <div className="card dash-list" data-testid={testid}>
      <div className="card-head">
        <h3>{title}</h3>
        <span className="card-head-end">
          {count ? <span className={`badge ${tone ?? ""}`}>{count}</span> : null}
          {action?.onClick && <button className="link small" onClick={action.onClick}>{action.label}</button>}
        </span>
      </div>
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Direction                                                            */
/* ------------------------------------------------------------------ */

export interface Collect { id: string; number: string; clientId: string; due: number; dueDate: string; overdue: boolean }

/** Les 5 factures à encaisser en priorité : retards d'abord, puis échéances proches. */
export function CollectCard({ list, clientName, open }: { list: Collect[]; clientName: (id: string) => string; open: (id: string) => void }) {
  const top = collectPriorities(list, 5);
  const day = today();
  return (
    <ListCard title="À encaisser en priorité" count={list.filter((c) => c.overdue).length} tone="danger" testid="collect">
      {top.length === 0 ? <Empty ok>Aucune facture à encaisser : vos clients sont à jour.</Empty> : (
        <ul className="list-rows">
          {top.map((c) => {
            const d = c.dueDate ? daysBetween(day, c.dueDate) : 0;
            return (
              <Row key={c.id} onOpen={() => open(c.id)} title={clientName(c.clientId)}
                sub={<><span className="mono">{c.number}</span>{c.dueDate ? ` · échéance le ${formatDate(c.dueDate)}` : ""}</>}
                right={formatXaf(c.due)} rightSub={c.overdue ? `${Math.max(1, -d)} j de retard` : inDaysText(d)} rightTone={c.overdue ? "danger-text" : "muted"} />
            );
          })}
        </ul>
      )}
    </ListCard>
  );
}

const ACTIONS: Record<ActionKey, { label: (n: number) => string; hint: string; tab: Tab }> = {
  invoice: { label: (n) => `Faire ${n > 1 ? `les ${n} factures` : "la facture"} des ventes conclues`, hint: "Devis acceptés ou bons signés, pas encore facturés", tab: "quotes" },
  delivery: { label: (n) => `Faire ${n > 1 ? `les ${n} bons de livraison` : "le bon de livraison"}`, hint: "Commandes confirmées, rien de livré ni facturé", tab: "orders" },
  drafts: { label: (n) => `Valider ${plural(n, "facture en brouillon", "factures en brouillon")}`, hint: "Non comptées tant qu'elles ne sont pas validées", tab: "invoices" },
  remind: { label: (n) => `Relancer ${plural(n, "facture en retard", "factures en retard")}`, hint: "Échéance dépassée, reste à payer", tab: "reminders" },
  close: { label: () => "Clôturer le mois écoulé", hint: "Contrôler puis verrouiller les écritures du mois", tab: "accounting" },
};

export function DirectionBlocks({ overdueIds, goIf }: { overdueIds: string[]; goIf: GoIf }) {
  const quotes = useTable("quotes");
  const invoices = useTable("invoices");
  const clients = useTable("clients");
  const settings = useSettings();
  const sales = useSalesFacts();
  const day = today();

  const actions = useMemo(() => accountingActions({ quotes, invoices, overdueIds, closedUntil: text(settings.closed_until), today: day }), [quotes, invoices, overdueIds, settings, day]);
  const quoteById = useMemo(() => new Map(quotes.map((q) => [q.id, q])), [quotes]);
  const taxes = useMemo(() => upcomingTaxes(taxCalendar(settings), day, TAX_DAYS), [settings, day]);
  const trend = useMemo(() => salesTrend(sales.facts, day), [sales, day]);
  const yearAgo = new Date(Date.parse(`${day}T12:00:00Z`) - 364 * 86_400_000).toISOString().slice(0, 10);
  const topClients = useMemo(() => topBy(sales.facts, (f) => f.clientId, yearAgo, day), [sales, yearAgo, day]);
  const topProducts = useMemo(() => topBy(sales.facts, (f) => f.articleKey, yearAgo, day), [sales, yearAgo, day]);
  const clientName = (id: string) => text(clients.find((c) => c.id === id)?.data.name) || "—";

  /** Une action mène au document s'il est seul, sinon à la liste. */
  const openAction = (key: ActionKey, ids: string[]) => {
    const conf = ACTIONS[key];
    if ((key === "invoice" || key === "delivery") && ids.length) {
      const q = quoteById.get(ids[0]);
      const tab = q ? quoteTab(q) : conf.tab;
      return goIf(tab, ids.length === 1 ? ids[0] : undefined);
    }
    if (key === "drafts" || key === "remind") return goIf(conf.tab, ids.length === 1 && key === "drafts" ? ids[0] : undefined);
    return goIf(conf.tab);
  };

  return (
    <>
      <h3 className="section-title">Actions et échéances</h3>
      <div className="dash-trio">
        <ListCard title="Actions prioritaires" count={actions.length} testid="actions">
          {actions.length === 0 ? <Empty ok>Rien en attente : factures, livraisons et clôture sont à jour.</Empty> : (
            <ul className="list-rows">
              {actions.map((a) => <Row key={a.key} onOpen={openAction(a.key, a.docIds)} title={ACTIONS[a.key].label(a.count)} sub={ACTIONS[a.key].hint} />)}
            </ul>
          )}
        </ListCard>
        <ListCard title={`Échéances fiscales à ${TAX_DAYS} jours`} count={taxes.length} tone="warn" testid="taxes"
          action={{ label: "Calendrier", onClick: goIf("settings") }}>
          {taxCalendar(settings).length === 0 ? (
            <Empty>Le calendrier fiscal n'est pas encore réglé. Renseignez-le dans Réglages, avec votre comptable.</Empty>
          ) : taxes.length === 0 ? <Empty ok>Aucune échéance fiscale dans les {TAX_DAYS} prochains jours.</Empty> : (
            <ul className="list-rows">
              {taxes.slice(0, 5).map((t) => <Row key={`${t.label}-${t.date}`} title={t.label} sub={formatDate(t.date)} rightSub={inDaysText(t.inDays)} rightTone={t.inDays <= 7 ? "danger-text" : "muted"} />)}
            </ul>
          )}
        </ListCard>
        <HrCard goIf={goIf} />
      </div>

      <h3 className="section-title">Ventes</h3>
      <div className="dash-trio">
        <TrendCard trend={trend} />
        <RankCard title="5 premiers clients" testid="top-clients" items={topClients.map((t) => ({ key: t.key, label: clientName(t.key), net: t.net }))}
          onOpen={(k) => goIf("clients", k)} note="Chiffre d'affaires HT facturé sur 12 mois" />
        <RankCard title="5 premiers produits" testid="top-products" items={topProducts.map((t) => ({ key: t.key, label: t.label, net: t.net }))}
          note="Chiffre d'affaires HT facturé sur 12 mois" />
      </div>

      <RecentSales goIf={goIf} />
      <WorkCard goIf={goIf} />
    </>
  );
}

/** Ventes HT des 3 derniers mois contre les mêmes mois de l'an dernier. */
function TrendCard({ trend }: { trend: { month: string; current: number; previous: number }[] }) {
  const max = Math.max(1, ...trend.flatMap((t) => [t.current, t.previous]));
  const total = trend.reduce((n, t) => n + t.current, 0);
  const totalPrev = trend.reduce((n, t) => n + t.previous, 0);
  const delta = totalPrev > 0 ? Math.round(((total - totalPrev) / totalPrev) * 100) : null;
  const pct = (n: number) => `${n > 0 ? Math.max(2, (n / max) * 100) : 0}%`;
  return (
    <div className="card dash-list" data-testid="trend">
      <div className="card-head">
        <h3>Tendance sur 3 mois</h3>
        {delta !== null && <span className={`badge ${delta >= 0 ? "ok" : "danger"}`}>{delta >= 0 ? "+" : "−"}{Math.abs(delta)} % vs N-1</span>}
      </div>
      <div className="legend trend-legend">
        <span><i className="swatch s1 current" />Cette année</span>
        <span><i className="swatch s1" />Année précédente</span>
      </div>
      <ul className="trend-rows">
        {trend.map((t) => (
          <li key={t.month} title={`${monthLabel(t.month, { month: "long", year: "numeric" })} : ${formatXaf(t.current)} HT, contre ${formatXaf(t.previous)} un an plus tôt`}>
            <span className="trend-month">{monthLabel(t.month, { month: "short" })}</span>
            <span className="trend-bars" aria-hidden="true">
              <span className="trend-bar now" style={{ width: pct(t.current) }} />
              <span className="trend-bar prev" style={{ width: pct(t.previous) }} />
            </span>
            <span className="trend-values">
              <b className="mono">{formatXaf(t.current)}</b>
              <small className="mono muted">{formatXaf(t.previous)}</small>
            </span>
          </li>
        ))}
      </ul>
      <p className="muted small">Ventes HT validées, avoirs déduits ; le mois en cours est comparé au même jour de l'an dernier.</p>
    </div>
  );
}

function RankCard({ title, items, onOpen, note, testid }: {
  title: string; items: { key: string; label: string; net: number }[]; onOpen?: (key: string) => (() => void) | undefined; note: string; testid: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.net));
  return (
    <div className="card dash-list" data-testid={testid}>
      <div className="card-head"><h3>{title}</h3></div>
      {items.length === 0 ? <Empty>Aucune vente sur la période.</Empty> : (
        <ol className="list-rows rank-list">
          {items.map((it, i) => {
            const body = (
              <>
                <span className="rank-n" aria-hidden="true">{i + 1}</span>
                <span className="grow">
                  <b>{it.label}</b>
                  <span className="rank-bar"><span style={{ width: `${Math.max(2, (it.net / max) * 100)}%` }} /></span>
                </span>
                <b className="mono rank-val">{formatXaf(it.net)}</b>
              </>
            );
            const open = onOpen?.(it.key);
            return <li key={it.key}>{open ? <button className="row-link" onClick={open}>{body}</button> : <div className="row-static">{body}</div>}</li>;
          })}
        </ol>
      )}
      <p className="muted small">{note}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Blocs communs                                                        */
/* ------------------------------------------------------------------ */

/** Derniers produits vendus, contrats validés et devis envoyés (ce que l'utilisateur peut lire). */
function RecentSales({ goIf }: { goIf: GoIf }) {
  const quotes = useTable("quotes");
  const clients = useTable("clients");
  const sales = useSalesFacts();
  const clientName = (id: string) => text(clients.find((c) => c.id === id)?.data.name) || "—";
  const sold = useMemo(() => lastSoldLines(sales.facts), [sales]);
  const deals = useMemo(() => lastSignedDeals(quotes), [quotes]);
  const sent = useMemo(() => lastSentQuotes(quotes), [quotes]);
  return (
    <>
      <h3 className="section-title">Dernières ventes</h3>
      <div className="dash-trio">
        <ListCard title="Derniers produits vendus" testid="last-sold">
          {sold.length === 0 ? <Empty>Aucune facture validée pour l'instant.</Empty> : (
            <ul className="list-rows">
              {sold.map((f, i) => <Row key={`${f.docId}-${i}`} onOpen={goIf("invoices", f.docId)} title={f.label} sub={`${clientName(f.clientId)} · ${formatDate(f.date)}`} right={formatXaf(f.net)} rightSub={`qté ${f.qty.toLocaleString("fr-FR")}`} rightTone="muted" />)}
            </ul>
          )}
        </ListCard>
        <ListCard title="Derniers contrats validés" testid="last-deals">
          {deals.length === 0 ? <Empty>Aucun devis ni commande accepté pour l'instant.</Empty> : (
            <ul className="list-rows">
              {deals.map((q) => <Row key={q.id} onOpen={goIf(quoteTab(q), q.id)} title={clientName(text(q.data.client_id))} sub={<><span className="mono">{text(q.data.number)}</span> · {formatDate(text(q.data.decided_at) || text(q.data.date))}</>} right={formatXaf(netXafOf(q))} rightSub="HT" rightTone="muted" />)}
            </ul>
          )}
        </ListCard>
        <ListCard title="Derniers devis envoyés" testid="last-quotes">
          {sent.length === 0 ? <Empty>Aucun devis envoyé pour l'instant.</Empty> : (
            <ul className="list-rows">
              {sent.map((q) => <Row key={q.id} onOpen={goIf(quoteTab(q), q.id)} title={clientName(text(q.data.client_id))} sub={<><span className="mono">{text(q.data.number)}</span> · {formatDate(text(q.data.sent_at) || text(q.data.date))}</>} right={formatXaf(netXafOf(q))} rightSub="HT" rightTone="muted" />)}
            </ul>
          )}
        </ListCard>
      </div>
    </>
  );
}

const WORK_STATUS: Record<string, string> = { todo: "À faire", doing: "En cours", review: "À vérifier", blocked: "Bloquée", planned: "Planifié", active: "En cours", on_hold: "En pause" };

/** Tâches et projets en attente ou à échéance proche. */
function WorkCard({ goIf, mine }: { goIf: GoIf; mine?: string }) {
  const tasks = useTable("tasks");
  const projects = useTable("projects");
  const day = today();
  const items = useMemo(() => pendingWork({ tasks, projects, today: day, mine }), [tasks, projects, day, mine]);
  const projectName = (id: string) => text(projects.find((p) => p.id === id)?.data.name);
  const sub = (w: WorkItem) => [w.kind === "project" ? "Projet" : projectName(w.projectId), WORK_STATUS[w.status] ?? ""].filter(Boolean).join(" · ");
  return (
    <>
      <h3 className="section-title">Tâches et projets</h3>
      <ListCard title={mine ? "Mes tâches en attente ou proches" : "En attente ou à échéance proche"} count={items.length} testid="work" action={{ label: "Ma journée", onClick: goIf("my_day") }}>
        {items.length === 0 ? <Empty ok>Aucune tâche en retard ni à rendre cette semaine.</Empty> : (
          <ul className="list-rows">
            {items.map((w) => (
              <Row key={`${w.kind}-${w.id}`} onOpen={goIf("projects", w.projectId)} title={w.title || "(sans titre)"} sub={sub(w)}
                rightSub={w.date ? `${w.kind === "project" ? "fin " : ""}${inDaysText(w.inDays)}` : "sans date"} rightTone={w.inDays < 0 ? "danger-text" : "muted"} />
            ))}
          </ul>
        )}
      </ListCard>
    </>
  );
}

/** Contrats et échéances RH des agents dans les 60 jours. */
function HrCard({ goIf, own }: { goIf: GoIf; own?: boolean }) {
  const agents = useTable("agents");
  const day = today();
  const items = useMemo(() => agents
    .filter((a) => a.data.active !== false && !a.data._deleted)
    .flatMap((a) => hrDeadlines(a).map((d) => ({ agent: a, ...d, inDays: daysBetween(day, d.date) })))
    .filter((d) => d.inDays >= 0 && d.inDays <= HR_DAYS)
    .sort((a, b) => a.date.localeCompare(b.date)), [agents, day]);
  return (
    <ListCard title={own ? `Mes échéances RH à ${HR_DAYS} jours` : `Contrats à renouveler à ${HR_DAYS} jours`} count={items.length} tone="warn" testid="hr"
      action={{ label: own ? "Ma fiche" : "Agents", onClick: goIf("agents") }}>
      {items.length === 0 ? <Empty ok>Aucun contrat ni échéance RH dans les {HR_DAYS} prochains jours.</Empty> : (
        <ul className="list-rows">
          {items.slice(0, 5).map((d, i) => <Row key={`${d.agent.id}-${i}`} onOpen={goIf("agents")} title={own ? d.label : agentName(d.agent)} sub={own ? formatDate(d.date) : `${d.label} · ${formatDate(d.date)}`} rightSub={inDaysText(d.inDays)} rightTone={d.inDays <= 15 ? "danger-text" : "muted"} />)}
        </ul>
      )}
    </ListCard>
  );
}

/* ------------------------------------------------------------------ */
/* Commercial et agent                                                  */
/* ------------------------------------------------------------------ */

/**
 * Tableau de bord commercial. `team` : directeur commercial (ventes de l'équipe,
 * meilleurs vendeurs du mois) ; sinon agent (ses ventes et sa progression seulement).
 */
export function SalesDashboard({ team }: { team: boolean }) {
  const { go, session } = useApp();
  const allowed = tabsFor(session.user.role);
  const goIf: GoIf = (t, id) => (allowed.includes(t) ? () => go(t, id) : undefined);
  const sync = useSyncStatus();
  const agents = useTable("agents");
  const sales = useSalesFacts();
  const day = today();
  const year = Number(day.slice(0, 4));
  const monthStart = `${day.slice(0, 7)}-01`;
  const monthName = monthLabel(day.slice(0, 7));

  const active = agents.filter((a) => a.data.active !== false && !a.data._deleted);
  const me = active.find((a) => a.data.user_id === session.user.id);
  const month = useMemo(() => revenueByAgent(sales, monthStart, day), [sales, monthStart, day]);
  const ytd = useMemo(() => revenueByAgent(sales, `${year}-01-01`, day), [sales, year, day]);
  const podium = active
    .map((a) => ({ agent: a, net: month.get(a.id) ?? 0, target: Math.round(agentTarget(a, year) / 12) }))
    .filter((x) => x.net > 0)
    .sort((a, b) => b.net - a.net)
    .slice(0, 3);

  // Agent : ses propres chiffres. Le serveur ne lui envoie que ses ventes : la somme de tout ce qu'il voit est la sienne.
  const own = (m: Map<string, number>) => (me ? m.get(me.id) ?? 0 : [...m.values()].reduce((n, v) => n + v, 0));
  const target = agentTarget(me, year);
  const teamTarget = active.reduce((n, a) => n + agentTarget(a, year), 0);
  const teamYtd = active.reduce((n, a) => n + (ytd.get(a.id) ?? 0), 0);

  const synced = sync.lastSync
    ? `Synchronisé à ${new Date(sync.lastSync).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`
    : "Pas encore synchronisé";

  return (
    <section className="dashboard">
      <div className="page-head">
        <div>
          <h2>Tableau de bord</h2>
          <p className="muted small">{synced}</p>
        </div>
        <div className="quick">
          <button className="primary" onClick={() => go("quotes", "new")}>Nouveau devis</button>
        </div>
      </div>

      {team ? (
        <>
          <h3 className="section-title">Équipe commerciale</h3>
          <div className="dash-grid">
            <ListCard title={`Meilleurs vendeurs de ${monthName}`} testid="podium" action={{ label: "Agents", onClick: goIf("agents") }}>
              {podium.length === 0 ? <Empty>Aucune vente attribuée ce mois-ci.</Empty> : (
                <ol className="list-rows rank-list">
                  {podium.map((p, i) => (
                    <li key={p.agent.id}>
                      <div className="row-static">
                        <span className="rank-n" aria-hidden="true">{i + 1}</span>
                        <Initials name={agentName(p.agent)} />
                        <span className="grow">
                          <b>{agentName(p.agent)}</b>
                          <small>{p.target > 0 ? `${Math.round((p.net / p.target) * 100)} % de l'objectif du mois` : "pas d'objectif fixé"}</small>
                        </span>
                        <b className="mono rank-val">{formatXaf(p.net)}</b>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
              <p className="muted small">Ventes HT validées du mois, avoirs déduits, attribuées au chef de marque ou à l'agent désigné.</p>
            </ListCard>
            <Progress title={`Objectif de l'équipe ${year}`} achieved={teamYtd} target={teamTarget} day={day} testid="team-target" />
          </div>
        </>
      ) : (
        <>
          <h3 className="section-title">Mes ventes</h3>
          <div className="dash-grid">
            <Progress title={`Mon objectif ${year}`} achieved={own(ytd)} target={target} day={day} testid="my-target" />
            <Progress title={`Mes ventes de ${monthName}`} achieved={own(month)} target={Math.round(target / 12)} day={day} month testid="my-month" />
          </div>
        </>
      )}

      <RecentSales goIf={goIf} />
      <WorkCard goIf={goIf} mine={team ? undefined : session.user.id} />
      <h3 className="section-title">Ressources humaines</h3>
      <HrCard goIf={goIf} own={!team} />
      {/* Analyse détaillée : calculée sur ce que le serveur envoie, donc ses seules ventes pour un agent. */}
      <Gains />
    </section>
  );
}

/** Progression vers un objectif, avec le repère « où l'on devrait être aujourd'hui ». */
function Progress({ title, achieved, target, day, month = false, testid }: { title: string; achieved: number; target: number; day: string; month?: boolean; testid: string }) {
  const expected = target > 0 ? (month ? Math.round(target * (Number(day.slice(8, 10)) / new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate())) : proratedTarget(target, day)) : 0;
  const ratio = target > 0 ? achieved / target : 0;
  const ahead = achieved >= expected;
  return (
    <div className="card dash-list progress-card" data-testid={testid}>
      <div className="card-head"><h3>{title}</h3>{target > 0 && <span className={`badge ${ahead ? "ok" : "warn"}`}>{ahead ? "En avance" : "En retard"}</span>}</div>
      <div className="receivable-amount mono">{formatXaf(achieved).replace(/ FCFA$/, "")}<span className="cur">FCFA HT</span></div>
      {target > 0 ? (
        <>
          <div className="goal-bar" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(ratio * 100))}>
            <span className={ahead ? "ok" : "late"} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
            <i style={{ left: `${Math.min(100, (expected / target) * 100)}%` }} title={`Repère du jour : ${formatXaf(expected)}`} />
          </div>
          <p className="muted small">{Math.round(ratio * 100)} % de {formatXaf(target)} · repère du jour {formatXaf(expected)}</p>
        </>
      ) : <p className="muted small">Aucun objectif fixé sur la fiche agent.</p>}
    </div>
  );
}
