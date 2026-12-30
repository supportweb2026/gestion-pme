/**
 * Test de bout en bout : deux appareils, coupures réseau, cycle de vente complet.
 *
 * Prérequis : `npm run build` (ou `bun dev/build-bun.ts`), Playwright installé.
 *   node test/e2e/two-devices.mjs
 * Lance le serveur local sur une base en mémoire et ouvre deux navigateurs
 * indépendants (deux appareils).
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? "playwright");

const root = join(import.meta.dirname, "..", "..");
const PORT = 8799;
const BASE = `http://localhost:${PORT}`;
const shots = process.env.SHOTS_DIR;
const YEAR = new Date().getFullYear();

const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "dev/server.ts"], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), DB_PATH: ":memory:" },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise((resolve) => server.stdout.on("data", (d) => String(d).includes("localhost") && resolve()));

const browser = await chromium.launch();
const step = (msg) => console.log(`• ${msg}`);
const errors = [];

async function device(name) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 860 }, locale: "fr-FR" });
  // Modules « Bientôt » (projets, dépenses, comptabilité) ouverts pour la recette complète.
  await context.addInitScript(() => localStorage.setItem("gestia:apercu-modules", "1"));
  const page = await context.newPage();
  page.on("dialog", (d) => d.accept());
  page.on("pageerror", (e) => errors.push(`[${name}] ${e.message}`));
  return { name, context, page };
}

const pill = (p) => p.getByTestId("sync-pill");
async function waitSynced(p) {
  await pill(p).click();
  await pill(p).filter({ hasText: "À jour" }).waitFor({ timeout: 10_000 });
}
// Le menu replie de lui-même les sections qui ne tiennent pas à l'écran : on rouvre la bonne.
async function nav(p, label) {
  const btn = p.getByRole("navigation").getByRole("button", { name: label, exact: true });
  if (!(await btn.isVisible().catch(() => false))) {
    const closed = p.locator("nav .nav-group-toggle[aria-expanded='false']");
    for (let i = (await closed.count()) - 1; i >= 0 && !(await btn.isVisible().catch(() => false)); i--) await closed.nth(i).click();
  }
  await btn.click();
}
const shot = async (p, file) => shots && p.screenshot({ path: join(shots, file), fullPage: true });
/** Attend que le reste dû affiché atteigne la valeur attendue (l'écran se met à jour après l'écriture). */
const expectDue = (p, value) => p.getByTestId("due").filter({ hasText: new RegExp(`^${value}$`) }).waitFor({ timeout: 10_000 });

let A, B;
try {
  A = await device("A");
  B = await device("B");

  step("A : création de l'entreprise, réglages, client et article");
  await A.page.goto(BASE);
  await A.page.getByRole("heading", { name: "Connexion" }).waitFor();
  await shot(A.page, "accueil.png");
  await A.page.getByRole("button", { name: "Créer mon entreprise" }).click();
  await A.page.getByLabel("Nom de l'entreprise").fill("Sodepsi");
  await A.page.getByLabel("Votre nom").fill("Johann");
  await A.page.getByLabel("Téléphone").fill("+241 077 00 00 00");
  await A.page.getByLabel("E-mail").fill("admin@sodepsi.ga");
  await A.page.getByLabel("Mot de passe", { exact: true }).fill("motdepasse1");
  await A.page.getByLabel("Confirmer le mot de passe").fill("motdepasse1");
  await shot(A.page, "inscription.png");
  await A.page.getByRole("button", { name: "Démarrer l'essai gratuit" }).click();
  await waitSynced(A.page);

  await nav(A.page, "Réglages");
  await A.page.getByRole("tab", { name: "Entreprise" }).click();
  await A.page.getByLabel("Raison sociale").fill("Sodepsi SARL");
  await A.page.getByLabel("NIF").fill("2026 0001 G");
  await A.page.getByLabel("Ville").fill("Libreville");
  await A.page.getByLabel("Mobile money").fill("Airtel Money 077 00 00 00");
  await A.page.getByRole("button", { name: "Enregistrer" }).first().click();

  await nav(A.page, "Clients");
  await A.page.getByRole("button", { name: "Nouveau client" }).click();
  await A.page.getByLabel("Raison sociale").fill("Total Gabon");
  await A.page.getByLabel("Téléphone").fill("+241 01 55 00 00");
  await A.page.getByLabel("Ville").fill("Port-Gentil");
  await A.page.getByRole("button", { name: "Enregistrer" }).click();

  await nav(A.page, "Produits");
  await A.page.getByRole("button", { name: "Nouveau produit" }).click();
  await A.page.getByLabel("Désignation").fill("Audit informatique");
  await A.page.getByLabel("Prix unitaire HT (FCFA)").fill("150000");
  await A.page.getByRole("button", { name: "Enregistrer" }).click();
  await waitSynced(A.page);

  step("B : connexion, reçoit client, article et réglages");
  await B.page.goto(BASE);
  await B.page.getByLabel("E-mail").fill("admin@sodepsi.ga");
  await B.page.getByLabel("Mot de passe").fill("motdepasse1");
  await B.page.getByRole("button", { name: "Se connecter" }).click();
  await waitSynced(B.page);
  await nav(B.page, "Produits");
  await B.page.getByRole("cell", { name: "Audit informatique" }).waitFor();
  await B.page.evaluate(() => navigator.serviceWorker.ready);

  step("B hors ligne : devis depuis le catalogue, conversion en facture, encaissement partiel");
  await B.context.setOffline(true);
  await nav(B.page, "Devis");
  await B.page.getByRole("button", { name: "Nouveau devis" }).first().click();
  await B.page.getByLabel("Désignation").fill("Audit informatique");
  await B.page.getByLabel("Quantité").fill("2");
  assert.equal(await B.page.getByTestId("total-ttc").textContent(), "354 000 FCFA", "prix repris du catalogue");
  await B.page.getByRole("button", { name: "Finaliser le devis" }).click();
  await B.page.getByRole("heading", { name: `Devis DV-${YEAR}-00051` }).waitFor();
  await B.page.getByRole("button", { name: "Marquer accepté" }).click();
  await B.page.getByRole("button", { name: "Convertir en facture" }).click();
  await B.page.getByText(`Issue du devis`).waitFor();
  await B.page.getByRole("button", { name: "Valider la facture" }).click();
  await B.page.getByRole("heading", { name: `Facture FA-${YEAR}-00051` }).waitFor();
  await B.page.getByLabel("Montant encaissé").fill("100000");
  await B.page.getByLabel("Mode").selectOption("airtel");
  await B.page.getByRole("button", { name: "Enregistrer l'encaissement" }).click();
  await expectDue(B.page, "254 000 FCFA");
  await pill(B.page).filter({ hasText: /Hors ligne · \d+ à envoyer/ }).waitFor();

  step("B rouvre l'application sans réseau : tout est là");
  await B.page.reload();
  await nav(B.page, "Factures");
  await B.page.getByRole("cell", { name: `FA-${YEAR}-00051` }).waitFor();

  step("Retour du réseau : A reçoit la facture et crée un avoir partiel");
  await B.context.setOffline(false);
  await waitSynced(B.page);
  await waitSynced(A.page);
  await nav(A.page, "Factures");
  await A.page.getByRole("cell", { name: `FA-${YEAR}-00051` }).click();
  await expectDue(A.page, "254 000 FCFA");
  await A.page.getByRole("button", { name: "Créer un avoir" }).click();
  await A.page.getByLabel("Quantité").fill("1");
  await A.page.getByRole("button", { name: "Valider l'avoir" }).click();
  await A.page.getByRole("heading", { name: `Avoir AV-${YEAR}-00001` }).waitFor();
  await A.page.getByRole("button", { name: `FA-${YEAR}-00051` }).click();
  await expectDue(A.page, "77 000 FCFA");

  step("Encaissements simultanés hors ligne sur les deux appareils : aucun ne se perd");
  await waitSynced(A.page);
  await waitSynced(B.page);
  await B.page.getByRole("cell", { name: `FA-${YEAR}-00051` }).click();
  await B.context.setOffline(true);
  await A.context.setOffline(true);
  for (const p of [A.page, B.page]) {
    await p.getByLabel("Montant encaissé").fill("10000");
    await p.getByRole("button", { name: "Enregistrer l'encaissement" }).click();
  }
  await B.context.setOffline(false);
  await A.context.setOffline(false);
  await waitSynced(B.page);
  await waitSynced(A.page);
  await waitSynced(B.page);
  await expectDue(A.page, "57 000 FCFA");
  await expectDue(B.page, "57 000 FCFA");

  step("Impression : en-tête entreprise, montant en lettres");
  await A.page.getByRole("button", { name: "Aperçu / imprimer" }).click();
  await A.page.getByText("trois cent cinquante-quatre mille francs CFA").waitFor();
  await A.page.getByText("NIF 2026 0001 G").waitFor();
  await shot(A.page, "facture-apercu.png");
  await A.page.getByRole("button", { name: "Fermer" }).click();
  await shot(A.page, "facture.png");

  step("Tableau de bord");
  await nav(A.page, "Tableau de bord");
  await A.page.getByRole("heading", { name: "Performance" }).waitFor();
  await shot(A.page, "tableau-de-bord.png");
  await nav(A.page, "Factures");
  await shot(A.page, "factures.png");

  step("Projet : tâches en Kanban, temps passé, facturation du temps");
  await nav(A.page, "Projets");
  await A.page.getByRole("button", { name: "Nouveau projet" }).click();
  await A.page.getByLabel("Nom du projet").fill("Site web Total");
  await A.page.getByRole("combobox", { name: /^Client/ }).selectOption({ label: "Total Gabon" });
  await A.page.getByRole("button", { name: /^Montant vendu et taux/ }).click();
  await A.page.getByLabel("Budget HT (FCFA)").fill("2000000");
  await A.page.getByLabel("Taux de facturation (FCFA / h)").fill("25000");
  await A.page.getByLabel("Coût horaire interne (FCFA / h)").fill("10000");
  await A.page.getByRole("button", { name: "Créer le projet" }).click();
  await A.page.getByRole("heading", { name: "Site web Total" }).waitFor();
  for (const t of ["Maquettes", "Développement"]) {
    await A.page.getByLabel("Nouvelle tâche").fill(t);
    await A.page.getByRole("button", { name: "Ajouter la tâche" }).click();
  }
  const card = A.page.locator(".task-card", { hasText: "Maquettes" });
  await card.getByRole("button", { name: "Commencer" }).click();
  await card.getByRole("button", { name: "Terminer" }).click();
  await A.page.getByTestId("col-done").getByText("Maquettes").waitFor();
  await A.page.getByRole("tab", { name: "Temps" }).click();
  await A.page.locator("select[name=task_id]").selectOption({ label: "Maquettes" });
  await A.page.getByLabel("Durée (heures)").fill("8");
  await A.page.getByRole("button", { name: "Enregistrer le temps" }).click();
  await A.page.getByRole("cell", { name: "8 h" }).waitFor();
  await A.page.getByRole("tab", { name: "Facturation" }).click();
  await A.page.getByTestId("project-margin").filter({ hasText: /^-80 000 FCFA$/ }).waitFor();
  await shot(A.page, "projet.png");
  await A.page.getByRole("button", { name: "Facturer le temps passé" }).click();
  await A.page.getByTestId("total-ttc").filter({ hasText: /^236 000 FCFA$/ }).waitFor();

  step("Facture en euros : montants au centime, contre-valeur en FCFA");
  await nav(A.page, "Factures");
  await A.page.getByRole("button", { name: "Nouvelle facture" }).first().click();
  await A.page.getByLabel("Devise").selectOption("EUR");
  await A.page.getByLabel("Désignation").fill("Hébergement annuel");
  await A.page.getByLabel("Prix unitaire").fill("100.5");
  await A.page.getByTestId("total-ttc").filter({ hasText: /^118,59 €$/ }).waitFor();
  await A.page.getByText("77 790 FCFA").waitFor();
  await A.page.getByRole("button", { name: "← Factures" }).click();

  step("Comptabilité : balance équilibrée, TVA, résultat, écriture de capital");
  await nav(A.page, "Comptabilité");
  await A.page.getByTestId("balance-check").filter({ hasText: "Équilibrée" }).waitFor();
  await shot(A.page, "balance.png");
  await A.page.getByRole("tab", { name: "TVA" }).click();
  await A.page.getByTestId("vat-due").filter({ hasText: /^27 000 FCFA$/ }).waitFor();
  await A.page.getByRole("tab", { name: "Résultat et bilan" }).click();
  await A.page.getByTestId("result").filter({ hasText: /^150 000 FCFA$/ }).waitFor();
  await A.page.getByRole("tab", { name: "Écritures diverses" }).click();
  await A.page.getByRole("button", { name: "Nouvelle écriture" }).click();
  await A.page.getByLabel("Libellé", { exact: true }).fill("Apport en capital");
  const accounts = A.page.getByLabel("Compte");
  await accounts.nth(0).fill("521");
  await A.page.getByLabel("Débit").nth(0).fill("1000000");
  await accounts.nth(1).fill("101");
  await A.page.getByLabel("Crédit").nth(1).fill("1000000");
  await A.page.getByRole("button", { name: "Enregistrer l'écriture" }).click();
  await A.page.getByRole("cell", { name: "Apport en capital" }).waitFor();
  await A.page.getByRole("tab", { name: "Résultat et bilan" }).click();
  await A.page.getByText("Bilan équilibré.").waitFor();
  await shot(A.page, "resultat-bilan.png");

  step("Clôture du mois : le serveur et l'appareil refusent toute modification datée");
  await A.page.getByRole("tab", { name: "Clôture" }).click();
  const lastDay = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0);
  const iso = `${lastDay.getFullYear()}-${String(lastDay.getMonth() + 1).padStart(2, "0")}-${String(lastDay.getDate()).padStart(2, "0")}`;
  await A.page.getByLabel("Clôturer jusqu'au").fill(iso);
  await A.page.getByRole("button", { name: "Clôturer", exact: true }).click();
  await A.page.getByText("Les opérations sont verrouillées").waitFor();
  await waitSynced(A.page);
  await waitSynced(B.page);
  // B, sur la facture du mois clôturé, tente un encaissement daté d'aujourd'hui.
  await B.page.getByLabel("Montant encaissé").fill("5000");
  await B.page.getByRole("button", { name: "Enregistrer l'encaissement" }).click();
  await B.page.getByText(/Période clôturée jusqu'au/).waitFor();

  step("Import CSV de clients (export Excel, point-virgule)");
  await nav(A.page, "Clients");
  await A.page.getByLabel("Fichier à importer (CSV ou Excel)").setInputFiles({
    name: "clients.csv", mimeType: "text/csv",
    buffer: Buffer.from("Raison sociale;Ville;Téléphone\r\nTotal Gabon;Port-Gentil;\r\nAssala Energy;Port-Gentil;+241 01 00 00 01\r\nComilog;Moanda;\r\n"),
  });
  await A.page.getByTestId("import-summary").filter({ hasText: /2 à ajouter/ }).waitFor();
  await A.page.getByRole("button", { name: /^Importer 2/ }).click();
  await A.page.getByRole("cell", { name: "Comilog" }).waitFor();

  step("Import d'articles exportés d'un autre logiciel : prix, description et unité reconnus");
  await nav(A.page, "Produits");
  await A.page.getByLabel("Fichier à importer (CSV ou Excel)").setInputFiles({
    name: "produits.csv", mimeType: "text/csv",
    buffer: Buffer.from("ID,Nom,TVA,Prix d'achat HT,TVA,PU H.T.,PU T.T.C.,Description,Unité\r\n9,Audit réseau complet,,,18,150000.0,177000.0,\"Diagnostic\n'- Rapport\",FORFAIT\r\n"),
  });
  await A.page.getByTestId("import-summary").filter({ hasText: /1 à ajouter/ }).waitFor();
  assert.equal(await A.page.getByLabel("Colonne pour Prix de vente HT").evaluate((el) => el.selectedOptions[0].textContent.startsWith("PU H.T.")), true);
  await A.page.getByRole("button", { name: /^Importer 1/ }).click();
  const artRow = A.page.locator("tbody tr", { hasText: "Audit réseau complet" });
  await artRow.waitFor();
  assert.match(await artRow.innerText(), /forfait[\s\S]*Diagnostic[\s\S]*150\s000\sFCFA/);

  step("Justificatif photographié, envoyé, puis consulté depuis l'autre appareil");
  const next = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 2);
  const nextIso = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-02`;
  await nav(A.page, "Dépenses");
  await A.page.getByRole("button", { name: "Nouvelle dépense" }).click();
  await A.page.getByLabel("Date").fill(nextIso);
  await A.page.getByLabel("Montant TTC (FCFA)").fill("25000");
  await A.page.getByLabel("Fournisseur").fill("Total Energies station");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await A.page.getByLabel("Justificatif", { exact: true }).setInputFiles({ name: "recu.png", mimeType: "image/png", buffer: png });
  await A.page.getByText(/Prêt · \d+ Ko/).waitFor();
  await A.page.getByRole("button", { name: "Enregistrer" }).click();
  await waitSynced(A.page);
  await waitSynced(B.page);
  await nav(B.page, "Dépenses");
  await B.page.getByLabel("Mois").fill(nextIso.slice(0, 7));
  await B.page.getByRole("button", { name: "Voir le justificatif" }).click();
  await B.page.getByRole("img", { name: "Justificatif de dépense" }).waitFor();
  await B.page.getByRole("button", { name: "Fermer" }).click();

  step("Code PIN sur B : données chiffrées sur l'appareil, déverrouillage hors ligne");
  await nav(B.page, "Réglages");
  await B.page.getByLabel("Nouveau code PIN").fill("2468");
  await B.page.getByLabel("Confirmer le code").fill("2468");
  await B.page.getByRole("button", { name: "Activer le code PIN" }).click();
  await B.page.getByText("Code PIN activé").waitFor();
  const plain = await B.page.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open("gestion-pme"); r.onsuccess = () => res(r.result); });
    const all = await new Promise((res) => { const r = db.transaction("records").objectStore("records").getAll(); r.onsuccess = () => res(r.result); });
    const session = await new Promise((res) => { const r = db.transaction("meta").objectStore("meta").get("session"); r.onsuccess = () => res(r.result); });
    return { count: all.length, sealed: all.filter((x) => x.sealed).length, leak: JSON.stringify(all).includes("Total Gabon") || JSON.stringify(session).includes("token") };
  });
  assert.ok(plain.count > 0 && plain.sealed === plain.count, "toutes les lignes chiffrées");
  assert.equal(plain.leak, false, "aucun nom de client ni jeton lisible");
  await B.context.setOffline(true);
  await B.page.reload();
  await B.page.getByText("Appareil verrouillé").waitFor();
  await B.page.getByLabel("Code PIN").fill("1111");
  await B.page.getByRole("button", { name: "Déverrouiller" }).click();
  await B.page.getByText("Code incorrect.").waitFor();
  await B.page.getByLabel("Code PIN").fill("2468");
  await B.page.getByRole("button", { name: "Déverrouiller" }).click();
  await nav(B.page, "Factures");
  await B.page.getByRole("cell", { name: `FA-${YEAR}-00051` }).waitFor();
  await B.context.setOffline(false);
  await waitSynced(B.page);
  await shot(B.page, "b-apres-pin.png");

  step("Utilisateurs : mot de passe provisoire imposé puis remplacé, réinitialisation par l'administrateur");
  await nav(A.page, "Réglages");
  await A.page.getByRole("tab", { name: "Équipe" }).click();
  await A.page.getByRole("button", { name: "Ajouter un utilisateur" }).click();
  await A.page.getByLabel("Nom", { exact: true }).fill("Awa");
  await A.page.locator("form.form-grid").getByLabel("E-mail").fill("awa@sodepsi.ga");
  await A.page.locator("form.form-grid select[name=role]").selectOption("employee");
  await A.page.getByLabel("Mot de passe provisoire").fill("provisoire1");
  await A.page.getByRole("button", { name: "Créer le compte" }).click();
  await A.page.getByRole("cell", { name: "awa@sodepsi.ga" }).waitFor();
  const C = await device("C");
  await C.page.goto(BASE);
  await C.page.getByLabel("E-mail").fill("awa@sodepsi.ga");
  await C.page.getByLabel("Mot de passe").fill("provisoire1");
  await C.page.getByRole("button", { name: "Se connecter" }).click();
  await C.page.getByRole("heading", { name: "Choisissez votre mot de passe" }).waitFor();
  await C.page.getByLabel("Mot de passe provisoire").fill("provisoire1");
  await C.page.getByLabel("Nouveau mot de passe").fill("awa-secret-2026");
  await C.page.getByLabel("Confirmer").fill("awa-secret-2026");
  await C.page.getByRole("button", { name: "Enregistrer" }).click();
  await waitSynced(C.page);
  assert.equal(await C.page.getByRole("navigation").getByRole("button", { name: "Plateforme" }).count(), 0, "pas de console pour un employé");
  await A.page.getByRole("row", { name: /awa@sodepsi\.ga/ }).getByRole("button", { name: "Réinitialiser le mot de passe" }).click();
  const temp = await A.page.getByTestId("temp-password").textContent();
  assert.match(temp ?? "", /^[A-Za-z0-9]{10}$/);
  await C.page.getByTestId("sync-pill").click();
  await C.page.getByRole("heading", { name: "Connexion" }).waitFor({ timeout: 10_000 });

  step("Deuxième entreprise : inscription séparée, données isolées");
  const D = await device("D");
  await D.page.goto(`${BASE}/#inscription`);
  await D.page.getByLabel("Nom de l'entreprise").fill("Boutique Owendo");
  await D.page.getByLabel("Votre nom").fill("Marie");
  await D.page.getByLabel("E-mail").fill("marie@owendo.ga");
  await D.page.getByLabel("Mot de passe", { exact: true }).fill("owendo-2026");
  await D.page.getByLabel("Confirmer le mot de passe").fill("owendo-2026");
  await D.page.getByRole("button", { name: "Démarrer l'essai gratuit" }).click();
  await waitSynced(D.page);
  await nav(D.page, "Clients");
  await D.page.getByText(/Aucun client/).waitFor();
  assert.equal(await D.page.getByText("Total Gabon").count(), 0, "aucune donnée de Sodepsi");
  await nav(D.page, "Réglages");
  await D.page.getByRole("tab", { name: "Entreprise" }).click();
  await D.page.getByText("Formule Essai gratuit").waitFor();

  step("Console Plateforme (éditeur) : paiement enregistré pour la nouvelle entreprise");
  const E = await device("E");
  await E.page.goto(BASE);
  await E.page.getByLabel("E-mail").fill("admin@sodepsi.ga");
  await E.page.getByLabel("Mot de passe").fill("motdepasse1");
  await E.page.getByRole("button", { name: "Se connecter" }).click();
  await nav(E.page, "Plateforme");
  await E.page.getByRole("cell", { name: /Boutique Owendo/ }).click();
  const panel = E.page.getByTestId("company-panel");
  await panel.getByLabel("Durée (mois)").fill("12");
  await panel.getByLabel("Montant (FCFA)").fill("120000");
  await panel.getByLabel("Référence").fill("AM-778899");
  await panel.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await panel.getByText("Paiement enregistré").waitFor();
  await E.page.getByRole("row", { name: /Boutique Owendo/ }).getByText("Actif").waitFor();
  await shot(E.page, "plateforme.png");
  await waitSynced(D.page);
  await D.page.getByText(/Formule Pro/).waitFor({ timeout: 10_000 });

  assert.deepEqual(errors, [], "aucune erreur JavaScript dans les pages");
  console.log("\nOK : cycle de vente complet sur deux appareils, avec coupures, sans perte.");
} catch (e) {
  console.error("\nÉCHEC :", e.message);
  if (shots) for (const d of [A, B]) if (d) await d.page.screenshot({ path: join(shots, `echec-${d.name}.png`), fullPage: true }).catch(() => {});
  if (errors.length) console.error(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
}
