/**
 * Recette de la force de vente :
 *  - l'administrateur crée un directeur commercial et deux agents ;
 *  - le directeur commercial crée les fiches agents (contrat, échéances RH, objectif)
 *    et répartit les clients (chef de marque) ;
 *  - un devis prend l'agent du client ; le directeur peut l'attribuer à un autre agent ;
 *  - un agent ne voit que ses ventes, sa fiche, et ni les fiches ni les ventes des autres ;
 *  - tableaux de bord : commercial (meilleurs vendeurs, objectifs), agent (ses seules ventes),
 *    direction (calendrier fiscal, actions, tendance, classements) ;
 *  - assistant devis : demande écrite, devis prérempli ouvert, vérifié puis finalisé.
 *
 * Prérequis : `npm run build`, Playwright.
 *   node test/e2e/agents.mjs
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? "playwright");
const root = join(import.meta.dirname, "..", "..");
const PORT = 8813;
const BASE = `http://localhost:${PORT}`;
const shots = process.env.SHOTS_DIR;
const YEAR = new Date().getFullYear();
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const IN_30_DAYS = iso(new Date(Date.now() + 30 * 864e5));

const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "dev/server.ts"], {
  cwd: root, env: { ...process.env, PORT: String(PORT), DB_PATH: ":memory:" }, stdio: ["ignore", "pipe", "inherit"],
});
await new Promise((resolve) => server.stdout.on("data", (d) => String(d).includes("localhost") && resolve()));
const browser = await chromium.launch();
const step = (msg) => console.log(`• ${msg}`);
const errors = [];

async function device(name) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: "fr-FR" });
  const page = await context.newPage();
  page.on("dialog", (d) => d.accept());
  page.on("pageerror", (e) => errors.push(`[${name}] ${e.message}`));
  const nav = (label) => page.getByRole("navigation").getByRole("button", { name: label, exact: true }).click();
  const synced = async () => {
    await page.getByTestId("sync-pill").click();
    await page.getByTestId("sync-pill").filter({ hasText: "À jour" }).waitFor({ timeout: 15_000 });
  };
  const shot = async (file) => shots && page.screenshot({ path: join(shots, file), fullPage: true });
  return { page, nav, synced, shot };
}
async function firstLogin(d, email, password) {
  await d.page.goto(BASE);
  await d.page.getByLabel("E-mail").fill(email);
  await d.page.getByLabel("Mot de passe").fill("provisoire1");
  await d.page.getByRole("button", { name: "Se connecter" }).click();
  await d.page.getByLabel("Mot de passe provisoire").fill("provisoire1");
  await d.page.getByLabel("Nouveau mot de passe").fill(password);
  await d.page.getByLabel("Confirmer").fill(password);
  await d.page.getByRole("button", { name: "Enregistrer" }).click();
  await d.page.getByTestId("sync-pill").waitFor();
}

try {
  const A = await device("admin");
  const a = A.page;
  step("Administrateur : entreprise, comptes du directeur commercial et de deux agents, trois clients");
  await a.goto(BASE);
  await a.getByRole("button", { name: "Créer mon entreprise" }).click();
  await a.getByLabel("Nom de l'entreprise").fill("SODEPSI");
  await a.getByLabel("Votre nom").fill("Johann");
  await a.getByLabel("Téléphone").fill("+241 077 00 00 00");
  await a.getByLabel("E-mail").fill("dg@sodepsi.example");
  await a.getByLabel("Mot de passe", { exact: true }).fill("motdepasse1");
  await a.getByLabel("Confirmer le mot de passe").fill("motdepasse1");
  await a.getByRole("button", { name: "Démarrer l'essai gratuit" }).click();
  await A.synced();
  await A.nav("Réglages");
  await a.getByRole("tab", { name: "Équipe" }).click();
  for (const [name, email, role] of [["Marc Obiang", "dm@sodepsi.example", "sales_manager"], ["Awa Ndong", "awa@sodepsi.example", "sales"], ["Paul Mba", "paul@sodepsi.example", "sales"]]) {
    await a.getByRole("button", { name: "Ajouter un utilisateur" }).click();
    await a.getByLabel("Nom", { exact: true }).fill(name);
    await a.locator("form.form-grid").getByLabel("E-mail").fill(email);
    await a.locator("form.form-grid select[name=role]").selectOption(role);
    await a.getByLabel("Mot de passe provisoire").fill("provisoire1");
    await a.getByRole("button", { name: "Créer le compte" }).click();
    await a.getByRole("cell", { name: email }).waitFor();
  }
  await A.nav("Clients");
  for (const n of ["Sobraga", "Total Gabon", "Comilog"]) {
    await a.getByRole("button", { name: "Nouveau client" }).click();
    await a.getByLabel("Raison sociale").fill(n);
    await a.getByRole("button", { name: "Enregistrer" }).click();
    await a.getByRole("button", { name: n }).waitFor();
  }
  // Les fiches d'annuaire (comptes) se créent à l'ouverture des projets.
  await A.nav("Projets");
  await A.synced();

  step("Directeur commercial : fiches agents, échéances RH, objectifs, répartition des clients");
  const M = await device("directeur commercial");
  const m = M.page;
  await firstLogin(M, "dm@sodepsi.example", "directeur-2026");
  await M.synced();
  await M.nav("Agents");
  for (const [first, last, account, contract, target, clients] of [["Awa", "Ndong", "Awa Ndong", "cdd", "60000000", ["Sobraga", "Comilog"]], ["Paul", "Mba", "Paul Mba", "cdi", "40000000", ["Total Gabon"]]]) {
    await m.getByRole("button", { name: "Nouvel agent" }).click();
    await m.getByLabel("Prénoms").fill(first);
    await m.getByLabel("Nom", { exact: true }).fill(last);
    await m.getByLabel("Poste").fill("Chef de marque");
    await m.locator("select[name=user_id]").selectOption({ label: account });
    await m.getByLabel("Date d'embauche").fill(`${YEAR - 1}-03-01`);
    await m.locator("select[name=contract_type]").selectOption(contract);
    if (contract === "cdd") await m.getByLabel("Fin du contrat").fill(IN_30_DAYS);
    await m.getByLabel(`Objectif commercial ${YEAR} (FCFA HT)`).fill(target);
    if (first === "Awa") {
      await m.getByRole("button", { name: "+ Ajouter une échéance" }).click();
      await m.getByLabel("Échéance", { exact: true }).fill("Visite médicale");
      await m.getByLabel("Date de l'échéance").fill(`${YEAR + 1}-06-30`);
    }
    for (const c of clients) await m.getByLabel(c).check();
    await m.getByRole("button", { name: "Enregistrer" }).click();
    await m.getByRole("button", { name: `${first} ${last}` }).waitFor();
  }
  await m.getByRole("row", { name: /Awa Ndong/ }).getByText("Fin du CDD").waitFor();
  assert.match(await m.locator(".kpis").textContent(), /Échéances RH à 60 jours1/);
  await M.shot("agents.png");
  await M.nav("Clients");
  await m.getByRole("row", { name: /Sobraga.*Awa Ndong/ }).waitFor();
  await m.getByRole("row", { name: /Total Gabon.*Paul Mba/ }).waitFor();

  step("Devis : l'agent du client par défaut, réattribuable par le directeur commercial");
  await M.nav("Devis");
  await m.getByRole("button", { name: "Nouveau devis" }).first().click();
  await m.getByLabel("Client", { exact: true }).selectOption({ label: "Total Gabon" });
  assert.match(await m.getByLabel("Vente attribuée à").locator("option:checked").textContent(), /Chef de marque : Paul Mba/);
  await m.getByLabel("Désignation").first().fill("Campagne d'affichage");
  await m.getByLabel("Prix unitaire").first().fill("2000000");
  await m.getByRole("button", { name: "Finaliser le devis" }).click();
  await m.getByRole("button", { name: "Télécharger le PDF" }).first().waitFor();
  await m.getByRole("button", { name: "← Devis" }).click().catch(() => {});
  await M.nav("Devis");
  await m.getByRole("button", { name: "Nouveau devis" }).first().click();
  await m.getByLabel("Client", { exact: true }).selectOption({ label: "Sobraga" });
  await m.getByLabel("Désignation").first().fill("Reportage photo");
  await m.getByLabel("Prix unitaire").first().fill("500000");
  await m.getByRole("button", { name: "Finaliser le devis" }).click();
  await m.getByRole("button", { name: "Télécharger le PDF" }).first().waitFor();
  // Devis de Sobraga (Awa) attribué à Paul après validation.
  await m.getByLabel("Vente attribuée à").selectOption({ label: "Paul Mba" });
  await M.synced();

  step("Agent : ses ventes et sa fiche seulement");
  const W = await device("agent Awa");
  const w = W.page;
  await firstLogin(W, "awa@sodepsi.example", "awa-ndong-2026");
  await W.synced();
  await W.nav("Devis");
  await w.waitForTimeout(500);
  assert.equal(await w.locator("table tbody").getByText("Total Gabon").count(), 0, "pas le devis du client de Paul");
  assert.equal(await w.locator("table tbody").getByText("Sobraga").count(), 0, "pas le devis réattribué à Paul");
  await W.nav("Agents");
  await w.getByRole("button", { name: "Awa Ndong" }).waitFor();
  assert.equal(await w.getByRole("button", { name: "Paul Mba" }).count(), 0, "pas la fiche de Paul");
  assert.equal(await w.getByRole("button", { name: "Nouvel agent" }).count(), 0);
  await w.getByRole("button", { name: "Awa Ndong" }).click();
  await w.getByText("Mes ventes").waitFor();
  await W.shot("agent-fiche.png");
  // Elle crée un devis pour son client : il lui revient.
  await W.nav("Devis");
  await w.getByRole("button", { name: "Nouveau devis" }).first().click();
  await w.getByLabel("Client", { exact: true }).selectOption({ label: "Comilog" });
  await w.getByLabel("Désignation").first().fill("Community management");
  await w.getByLabel("Prix unitaire").first().fill("400000");
  await w.getByRole("button", { name: "Finaliser le devis" }).click();
  await w.getByRole("button", { name: "Télécharger le PDF" }).first().waitFor();
  await W.synced();
  assert.ok(!(await w.getByTestId("sync-pill").textContent()).includes("refus"));

  const P = await device("agent Paul");
  const p = P.page;
  await firstLogin(P, "paul@sodepsi.example", "paul-mba-2026");
  await P.synced();
  await P.nav("Devis");
  const rows = p.locator("table tbody");
  await rows.getByText("Total Gabon").first().waitFor();
  await rows.getByText("Sobraga").first().waitFor();
  assert.equal(await rows.getByText("Comilog").count(), 0, "pas le devis d'Awa");

  step("Tableau de bord commercial : meilleurs vendeurs du mois, objectifs, dernières ventes, RH");
  await M.nav("Devis");
  await m.getByRole("row", { name: /Total Gabon/ }).first().click();
  await m.getByRole("button", { name: "Convertir en facture" }).click();
  await m.getByRole("button", { name: "Valider la facture" }).click();
  await m.getByRole("heading", { name: new RegExp(`Facture FA-${YEAR}-`) }).waitFor();
  await M.synced();
  await M.nav("Tableau de bord");
  const podium = m.getByTestId("podium");
  await podium.getByText("Paul Mba").waitFor();
  assert.match(await podium.textContent(), /2 000 000 FCFA/);
  assert.match(await m.getByTestId("team-target").textContent(), /2 000 000/);
  await m.getByTestId("last-sold").getByText("Campagne d'affichage").waitFor();
  await m.getByTestId("last-deals").getByText("Total Gabon").waitFor();
  await m.getByTestId("hr").getByText("Awa Ndong").waitFor();
  assert.equal(await m.getByText("Trésorerie à venir").count(), 0, "pas la trésorerie de l'entreprise");
  await M.shot("tableau-commercial.png");

  step("Tableau de bord de l'agent : ses ventes et son objectif, rien des autres");
  await W.page.reload();
  await W.synced();
  await W.nav("Tableau de bord");
  await w.getByTestId("my-target").getByText(/60 000 000/).waitFor();
  await w.getByTestId("last-quotes").getByText("Comilog").waitFor();
  assert.equal(await w.getByTestId("podium").count(), 0, "pas de classement de l'équipe");
  const awaText = await w.locator("main").textContent();
  assert.ok(!awaText.includes("Paul Mba") && !awaText.includes("Campagne d'affichage") && !awaText.includes("Total Gabon"), "rien des ventes de Paul");
  assert.equal(await w.getByText("Trésorerie à venir").count(), 0);
  await W.shot("tableau-agent.png");

  step("Tableau de bord Direction : calendrier fiscal, actions, tendance, classements");
  await a.reload();
  await A.synced();
  await A.nav("Réglages");
  await a.getByRole("tab", { name: "Fiscalité" }).click();
  await a.getByRole("button", { name: "Proposer le calendrier type (Gabon)" }).click();
  await a.getByRole("form", { name: "Calendrier fiscal" }).getByRole("button", { name: "Enregistrer" }).click();
  await a.getByRole("form", { name: "Calendrier fiscal" }).getByText("Enregistré").waitFor();
  await A.nav("Tableau de bord");
  await a.getByTestId("taxes").getByText(/Retenues sur salaires/).waitFor();
  await a.getByTestId("collect").getByText("Total Gabon").waitFor();
  await a.getByTestId("top-clients").getByText("Total Gabon").waitFor();
  await a.getByTestId("top-products").getByText("Campagne d'affichage").waitFor();
  assert.match(await a.getByTestId("trend").textContent(), /2 000 000 FCFA/);
  await a.getByTestId("actions").waitFor();
  await a.getByTestId("hr").getByText("Awa Ndong").waitFor();
  await a.getByText("Trésorerie à venir").waitFor();
  await A.shot("tableau-direction.png");

  step("Assistant devis : l'agent écrit sa demande, ouvre le devis prérempli et le finalise");
  await A.nav("Produits");
  await a.getByRole("button", { name: "Nouveau produit" }).click();
  await a.getByLabel("Désignation").fill("Reportage photo");
  await a.getByLabel("Prix unitaire HT (FCFA)").fill("250000");
  await a.getByRole("button", { name: "Enregistrer" }).click();
  await a.getByRole("cell", { name: "Reportage photo" }).first().waitFor();
  await A.synced();
  await W.synced();
  await W.nav("Devis");
  await w.getByRole("button", { name: "Faire un devis avec l'assistant" }).click();
  const qa = w.getByTestId("quote-assistant");
  await qa.getByLabel("Votre demande").fill("Devis pour Comilog : 3 jours de reportage photo, remise 10 %");
  await qa.getByRole("button", { name: "Envoyer" }).click();
  const draft = qa.getByTestId("qa-draft");
  await draft.getByText("Comilog").waitFor();
  await draft.getByText("Reportage photo").waitFor();
  assert.match(await draft.textContent(), /3 × 250 000 FCFA/);
  assert.match(await draft.textContent(), /675 000 FCFA/, "remise de 10 % comprise");
  await W.shot("assistant-devis.png");
  await qa.getByRole("button", { name: "Ouvrir le devis" }).click();
  assert.equal(await w.getByLabel("Client", { exact: true }).locator("option:checked").textContent(), "Comilog");
  assert.equal(await w.getByLabel("Désignation").first().inputValue(), "Reportage photo");
  await w.getByRole("button", { name: "Finaliser le devis" }).click();
  await w.getByRole("button", { name: "Télécharger le PDF" }).first().waitFor();
  await W.synced();
  assert.ok(!(await w.getByTestId("sync-pill").textContent()).includes("refus"));

  assert.deepEqual(errors, []);
  console.log("\nRecette de la force de vente, des tableaux de bord et de l'assistant devis réussie.");
} finally {
  await browser.close();
  server.kill();
}
