/**
 * Recette du catalogue et de la remise convenue :
 *  - un produit porte un domaine d'activité et une formule (contrat annuel ou prestation ponctuelle) ;
 *  - les filtres par formule et par domaine ;
 *  - la remise convenue d'un client s'applique d'office aux lignes de ses devis, suit un
 *    changement de client et reste modifiable ligne par ligne.
 *
 * Prérequis : `npm run build`, Playwright.
 *   node test/e2e/catalogue.mjs
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? "playwright");
const root = join(import.meta.dirname, "..", "..");
const PORT = 8812;
const BASE = `http://localhost:${PORT}`;
const shots = process.env.SHOTS_DIR;

const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "dev/server.ts"], {
  cwd: root, env: { ...process.env, PORT: String(PORT), DB_PATH: ":memory:" }, stdio: ["ignore", "pipe", "inherit"],
});
await new Promise((resolve) => server.stdout.on("data", (d) => String(d).includes("localhost") && resolve()));
const browser = await chromium.launch();
const step = (msg) => console.log(`• ${msg}`);
const errors = [];
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "fr-FR" })).newPage();
page.on("dialog", (d) => d.accept());
page.on("pageerror", (e) => errors.push(e.message));
const nav = (label) => page.getByRole("navigation").getByRole("button", { name: label, exact: true }).click();
const shot = async (file) => shots && page.screenshot({ path: join(shots, file), fullPage: true });

async function product(label, price, domain, offer) {
  await page.getByRole("button", { name: "Nouveau produit" }).click();
  await page.getByLabel("Désignation").fill(label);
  await page.getByLabel("Prix unitaire HT (FCFA)").fill(String(price));
  await page.locator('select[name="domain"]').selectOption(domain);
  await page.locator('select[name="offer"]').selectOption(offer);
  await page.getByRole("button", { name: "Enregistrer" }).click();
}
async function client(name, discount) {
  await page.getByRole("button", { name: "Nouveau client" }).click();
  await page.getByLabel("Raison sociale").fill(name);
  if (discount) await page.getByLabel("Remise commerciale convenue (%)").fill(discount);
  await page.getByRole("button", { name: "Enregistrer" }).click();
}

try {
  await page.goto(BASE);
  await page.getByRole("button", { name: "Créer mon entreprise" }).click();
  await page.getByLabel("Nom de l'entreprise").fill("SODEPSI");
  await page.getByLabel("Votre nom").fill("Jimmy");
  await page.getByLabel("Téléphone").fill("+241 077 00 00 00");
  await page.getByLabel("E-mail").fill("dnt@sodepsi.example");
  await page.getByLabel("Mot de passe", { exact: true }).fill("motdepasse1");
  await page.getByLabel("Confirmer le mot de passe").fill("motdepasse1");
  await page.getByRole("button", { name: "Démarrer l'essai gratuit" }).click();
  await page.getByTestId("sync-pill").waitFor();

  step("Produits : domaine d'activité et formule, filtres");
  await nav("Produits");
  await page.getByRole("heading", { name: "Produits" }).waitFor();
  await product("Community management (mois)", 400000, "Community management / communication", "annual");
  await product("Reportage photo", 250000, "Vidéo / photo", "one_off");
  await product("Charte graphique", 600000, "Création graphique", "one_off");
  const rows = () => page.locator("table tbody tr");
  /** Attend que le tableau affiche n lignes (rechargement asynchrone de la copie locale). */
  const expectRows = async (n) => {
    for (let i = 0; i < 50 && (await rows().count()) !== n; i++) await page.waitForTimeout(100);
    assert.equal(await rows().count(), n);
  };
  await expectRows(3);
  await page.getByRole("button", { name: /^Contrats annuels/ }).click();
  await expectRows(1);
  assert.match(await rows().first().textContent(), /Community management \(mois\).*Contrat annuel/);
  await page.getByRole("button", { name: /^Prestations ponctuelles/ }).click();
  await expectRows(2);
  await page.getByLabel("Filtrer par domaine d'activité").selectOption("Vidéo / photo");
  await expectRows(1);
  await shot("produits.png");
  await page.getByRole("button", { name: "Tous", exact: true }).click();
  await page.getByLabel("Filtrer par domaine d'activité").selectOption("");
  await expectRows(3);

  step("Domaines : la direction ajoute un domaine, proposé aussitôt");
  await page.getByRole("button", { name: "Domaines" }).click();
  const box = page.getByLabel("Domaines d'activité, un par ligne");
  await box.fill(`${await box.inputValue()}\nÉvénementiel`);
  await page.getByRole("form", { name: "Domaines d'activité" }).getByRole("button", { name: "Enregistrer" }).click();
  await page.getByRole("button", { name: "Nouveau produit" }).click();
  assert.ok((await page.locator('select[name="domain"]').locator("option").allTextContents()).includes("Événementiel"));
  await page.getByRole("button", { name: "Annuler" }).click();

  step("Clients : remise convenue bornée, affichée sur la fiche");
  await nav("Clients");
  await client("Sans remise SA");
  await page.getByRole("button", { name: "Nouveau client" }).click();
  await page.getByLabel("Raison sociale").fill("Erreur SA");
  await page.getByLabel("Remise commerciale convenue (%)").fill("120");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  // Le navigateur bloque la saisie hors bornes (max = 100) : la fiche reste ouverte.
  assert.equal(await page.getByLabel("Raison sociale").count(), 1);
  await page.getByRole("button", { name: "Annuler" }).click();
  await client("Sobraga", "10");
  await page.getByRole("button", { name: "Sobraga" }).click();
  await page.getByText("10 %, appliquée à ses nouveaux devis et factures").waitFor();
  await page.getByRole("button", { name: "← Clients" }).click();

  step("Devis : remise convenue appliquée d'office, suit le changement de client");
  await nav("Devis");
  await page.getByRole("button", { name: "Nouveau devis" }).first().click();
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Sobraga" });
  await page.getByTestId("agreed-discount").waitFor();
  await page.getByLabel("Désignation").first().fill("Community management (mois)");
  assert.equal(await page.getByLabel("Remise", { exact: true }).first().inputValue(), "10");
  await page.getByRole("button", { name: "+ Ajouter une ligne" }).click();
  assert.equal(await page.getByLabel("Remise", { exact: true }).nth(1).inputValue(), "10");
  // Une remise saisie à la main est gardée au changement de client.
  await page.getByLabel("Remise", { exact: true }).nth(1).fill("25");
  await page.getByLabel("Désignation").nth(1).fill("Reportage photo");
  assert.equal(await page.getByTestId("discount").textContent(), "-102 500 FCFA");
  await shot("devis-remise-convenue.png");
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Sans remise SA" });
  assert.equal(await page.getByLabel("Remise", { exact: true }).first().inputValue(), "0");
  assert.equal(await page.getByLabel("Remise", { exact: true }).nth(1).inputValue(), "25");
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Sobraga" });
  assert.equal(await page.getByLabel("Remise", { exact: true }).first().inputValue(), "10");

  assert.deepEqual(errors, []);
  console.log("\nRecette du catalogue et de la remise convenue réussie.");
} finally {
  await browser.close();
  server.kill();
}
