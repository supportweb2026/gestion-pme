/**
 * Sous-ensemble de l'API Cloudflare D1 utilisé par le Worker.
 * Déclaré ici pour ne dépendre d'aucun paquet de types, et implémenté
 * localement par dev/d1-local.ts pour les tests sans compte Cloudflare.
 */
export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: Record<string, unknown>;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

/** Sous-ensemble de l'API Cloudflare R2 utilisé pour les justificatifs (implémenté par dev/r2-local.ts). */
export interface R2ObjectBody {
  httpMetadata?: { contentType?: string };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2Bucket {
  head(key: string): Promise<unknown | null>;
  get(key: string): Promise<R2ObjectBody | null>;
  put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ): Promise<unknown>;
}

export interface Env {
  DB: D1Database;
  /** Stockage R2 des justificatifs et pièces jointes (photos, PDF). */
  FILES?: R2Bucket;
  /** Entreprise éditrice : ses administrateurs gèrent la plateforme (abonnements, comptes). */
  PLATFORM_COMPANY?: string;
  /** Secret de signature des jetons : `wrangler secret put JWT_SECRET`. */
  JWT_SECRET?: string;
  /**
   * Envoi d'e-mails (Cloudflare Email Service, binding `send_email`). Absent : le lien
   * « Mot de passe oublié » par e-mail est désactivé et l'administrateur garde la main.
   */
  EMAIL?: SendEmail;
  /** Expéditeur des e-mails, sur un domaine validé dans Email Service (par défaut noreply@ido.ga). */
  MAIL_FROM?: string;
  /** Adresse publique de l'application, pour les liens envoyés par e-mail. */
  APP_URL?: string;
  /** Workers AI (assistant devis). Absent en local : l'appareil prépare alors le devis seul. */
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
}

/** Sous-ensemble de l'API d'envoi de Cloudflare Email Service utilisé par le Worker. */
export interface SendEmail {
  send(message: {
    from: string | { email: string; name?: string };
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<{ messageId?: string }>;
}

/** Contexte d'exécution : travail à finir après la réponse (envoi d'e-mail). */
export interface WorkContext {
  waitUntil(promise: Promise<unknown>): void;
}
