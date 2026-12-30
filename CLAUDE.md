# Gestia : consignes pour les agents

Ce projet suit le **Kit IDO** (plugin Claude Code `kit-ido`, marketplace `supportweb2026/central-si`).
Les règles communes sont dans le skill `regles-ido` ; ce fichier ne contient que ce qui est propre au projet.

- Produit : gestion de PME (OHADA), multi-entreprises, hors ligne. En ligne : https://gestia.ido.ga.
- Cadre : `docs/cadre/` ; exploitation : `docs/exploitation.md` ; API : `docs/api.md`.
- Vérifier avant de pousser : `npm run build`, `npm test`, `npm run typecheck` (dette connue : voir `docs/cadre/decisions.md`).
- Chaque push sur `main` met en ligne (Workers Builds). Accord permanent de Jimmy pour publier ce qui est prêt et testé.
- Ne jamais citer un logiciel concurrent dans l'application.
