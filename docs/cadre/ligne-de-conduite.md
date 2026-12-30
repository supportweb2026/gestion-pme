# Ligne de conduite

- Aucune requête ne lit hors de l'entreprise du jeton ; chaque appareil ne reçoit que les données de son rôle.
- Migrations D1 dans `migrations/`, jamais modifiées une fois appliquées ; point de restauration avant toute
  opération risquée (`docs/exploitation.md`).
- Interface : fond blanc, « Bientôt » pour ce qui n'est pas fini, logo de hauteur fixe.
- Toute modification passe par une pull request et la CI « Qualité ». Accord permanent de Jimmy : publier
  dès que c'est prêt et testé (recette, vérification en ligne, retour arrière prêt), puis le lui dire.
