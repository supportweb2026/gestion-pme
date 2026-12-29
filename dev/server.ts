/**
 * Serveur local : même comportement que Cloudflare (API du Worker + fichiers
 * statiques de dist/ + base SQLite locale), sans compte ni réseau.
 *   npm run local        puis ouvrir http://localhost:8787
 */
import { createServer } from "node:http";
import { mkdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import worker from "../src/worker/index.ts";
import { createLocalD1 } from "./d1-local.ts";
import { createLocalR2 } from "./r2-local.ts";
import type { SendEmail } from "../src/worker/d1.ts";
import { isConnectorPath } from "../src/worker/oauth.ts";

const root = join(import.meta.dirname, "..");
const dist = join(root, "dist");
const port = Number(process.env.PORT ?? 8787);
const dbPath = process.env.DB_PATH ?? join(root, "dev", "data", "local.sqlite");
if (dbPath !== ":memory:") mkdirSync(join(dbPath, ".."), { recursive: true });
const env: { DB: ReturnType<typeof createLocalD1>; FILES: ReturnType<typeof createLocalR2>; JWT_SECRET: string; PLATFORM_COMPANY?: string; EMAIL?: SendEmail } = {
  DB: createLocalD1(dbPath, join(root, "migrations")),
  FILES: createLocalR2(),
  JWT_SECRET: "dev-local-secret-0123456789-0123456789",
  PLATFORM_COMPANY: process.env.PLATFORM_COMPANY,
};
// DEV_EMAIL=console : les e-mails (mot de passe oublié) s'affichent dans le terminal, rien ne part.
if (process.env.DEV_EMAIL === "console") {
  env.EMAIL = { async send(m) { console.log(`\n--- e-mail à ${m.to} : ${m.subject}\n${m.text}\n---\n`); return {}; } };
}

/** En local, la première entreprise créée tient le rôle d'éditeur (comme IDO en production). */
async function resolvePlatform() {
  if (env.PLATFORM_COMPANY) return;
  const first = await env.DB.prepare(`SELECT id FROM companies ORDER BY created_at LIMIT 1`).first<{ id: string }>();
  if (first) env.PLATFORM_COMPANY = first.id;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
  ".png": "image/png",
};

/**
 * En-têtes de dist/_headers (format Cloudflare), appliqués comme en production :
 * motifs « /chemin » exacts ou terminés par « * ». HSTS est ignoré en http local.
 */
function parseHeadersFile(): { pattern: string; headers: Record<string, string> }[] {
  const path = join(dist, "_headers");
  if (!existsSync(path)) return [];
  const rules: { pattern: string; headers: Record<string, string> }[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) rules.push({ pattern: line.trim(), headers: {} });
    else if (rules.length) {
      const i = line.indexOf(":");
      if (i > 0) rules[rules.length - 1].headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
  }
  return rules;
}
const headerRules = parseHeadersFile();
function staticHeaders(pathname: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of headerRules) {
    const match = r.pattern.endsWith("*") ? pathname.startsWith(r.pattern.slice(0, -1)) : pathname === r.pattern;
    if (match) Object.assign(out, r.headers);
  }
  delete out["strict-transport-security"];
  return out;
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  if (url.pathname.startsWith("/api/") || isConnectorPath(url.pathname)) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const response = await worker.fetch(
      new Request(url, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "GET" || req.method === "HEAD" ? undefined : body }),
      env,
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
    await resolvePlatform();
    return;
  }
  // Fichiers statiques, avec repli sur index.html (application monopage).
  let file = normalize(join(dist, url.pathname));
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, "index.html");
  res.writeHead(200, { ...staticHeaders(url.pathname), "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
}).listen(port, () => console.log(`Gestia en local : http://localhost:${port}`));
