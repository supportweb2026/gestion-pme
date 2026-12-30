-- Mot de passe oublié par e-mail (noreply@ido.ga, Cloudflare Email Service).
-- Migration additive : deux tables nouvelles, rien de modifié.
-- Seule l'empreinte SHA-256 du lien est stockée ; le lien expire après 30 minutes
-- et ne sert qu'une fois.
CREATE TABLE password_resets (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT
);
CREATE INDEX password_resets_user ON password_resets(user_id);

-- Demandes par heure, par adresse e-mail et par adresse IP, contre les envois en masse.
CREATE TABLE reset_limits (
  key    TEXT NOT NULL,
  hour   TEXT NOT NULL,
  count  INTEGER NOT NULL,
  PRIMARY KEY (key, hour)
);
