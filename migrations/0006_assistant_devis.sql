-- Assistant devis : nombre de demandes par entreprise et par jour (plafond de coût).
CREATE TABLE ai_usage (
  company_id  TEXT NOT NULL,
  day         TEXT NOT NULL,              -- AAAA-MM-JJ (UTC)
  requests    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, day)
);
