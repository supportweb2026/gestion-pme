# Décisions

| Date      | Décision                                                            | Pourquoi                      |
| --------- | ------------------------------------------------------------------- | ----------------------------- |
| nov. 2026 | Cloudflare Worker + D1 (`gestion-pme`, `gestion-pme-fichiers`)      | Offre gratuite, structure IDO |
| nov. 2026 | Application utilisable hors ligne (copie locale chiffrée en option) | Connexions mobiles lentes     |

## Dette connue (contrôles informatifs en CI, à rendre bloquants)

- Types : 112 erreurs, presque toutes dans `dev/` et `test/` (types Node et Bun non déclarés).
- Tests : 2 tests dépendent de la date du jour (saisie de temps sur 7 jours, balance âgée) et échouent avec le temps.
- Recherche de secrets : le secret factice des tests (`test-secret-0123456789-…`) est exclu par `.gitleaks.toml`, valeur exacte seulement.
- Pas de lint configuré ; pas de bibliothèque de validation des entrées (contrôles écrits à la main).
- Fichiers de plus de 800 lignes dans `src/web/screens/`.
