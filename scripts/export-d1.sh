#!/usr/bin/env bash
# Export hebdomadaire des bases D1 de Gestia, hors Cloudflare (voir docs/exploitation.md, section 1).
#
# À lancer sur une machine d'IDO (par exemple le serveur SNEC Cloud), par cron, une fois
# par semaine, la nuit : l'export bloque brièvement les écritures pendant qu'il tourne.
#
# Rien de secret dans ce fichier. Le jeton se lit dans un fichier réservé à root :
#   /etc/gestia-export.env   (propriétaire root, droits 600)
#     CLOUDFLARE_API_TOKEN=…     jeton Cloudflare « D1 : Modifier », limité à ce compte
#                               (Cloudflare exige ce droit pour un export)
#     CLOUDFLARE_ACCOUNT_ID=…
#     HEARTBEAT_URL=…            facultatif : adresse « push » de la surveillance, appelée
#                               seulement si l'export a réussi (alerte s'il manque)
#
# Les fichiers (données clients) vont dans un dossier réservé à root, compressés,
# gardés 12 mois. Ne jamais les mettre dans le dépôt Git (il est public).
#
# Outils : bash, curl, python3, gzip. Aucune installation.
set -euo pipefail
umask 077

CONF="${GESTIA_EXPORT_CONF:-/etc/gestia-export.env}"
OUT="${GESTIA_EXPORT_DIR:-/var/backups/gestia}"
KEEP_DAYS="${GESTIA_EXPORT_KEEP_DAYS:-365}"
# Bases de production (identifiants publics, déjà dans wrangler.jsonc).
DATABASES=(
  "gestion-pme:a8ccf93a-4610-4b36-aab6-6cbddc4dfdbd"
)
# Les pièces jointes sont dans le stockage R2 gestia-fichiers, hors de ce script.

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }

[ -r "$CONF" ] || { log "fichier de configuration illisible : $CONF"; exit 2; }
perm=$(stat -c '%a' "$CONF")
[ "$perm" = "600" ] || [ "$perm" = "400" ] || { log "$CONF doit avoir les droits 600 (actuellement $perm)"; exit 2; }
# Lecture sans exécuter le fichier : seules ces trois clés sont prises.
read_conf() { sed -n "s/^$1=//p" "$CONF" | tail -n 1 | tr -d '\r'; }
TOKEN=$(read_conf CLOUDFLARE_API_TOKEN)
ACCOUNT=$(read_conf CLOUDFLARE_ACCOUNT_ID)
HEARTBEAT=$(read_conf HEARTBEAT_URL)
[ -n "$TOKEN" ] && [ -n "$ACCOUNT" ] || { log "CLOUDFLARE_API_TOKEN ou CLOUDFLARE_ACCOUNT_ID manquant dans $CONF"; exit 2; }
[[ "$ACCOUNT" =~ ^[0-9a-f]{32}$ ]] || { log "CLOUDFLARE_ACCOUNT_ID invalide"; exit 2; }

mkdir -p "$OUT"
chmod 700 "$OUT"

# Appel de l'API Cloudflare : le jeton passe par l'entrée standard de curl, jamais dans
# la ligne de commande (visible par les autres utilisateurs avec ps).
cf_post() {
  local url="$1" body="$2"
  printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
    curl --silent --show-error --fail-with-body --max-time 60 --config - \
      --header 'Content-Type: application/json' --data "$body" "$url"
}

# Champ du JSON de réponse (result.<champ>), vide s'il manque.
field() { python3 -I -c 'import json,sys
d=json.load(sys.stdin)
if not d.get("success", False): sys.exit("échec API : " + json.dumps(d.get("errors", []))[:300])
v=(d.get("result") or {}).get(sys.argv[1])
print("" if v is None else v)' "$1"; }

export_one() {
  local name="$1" id="$2"
  local url="https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/d1/database/$id/export"
  local stamp; stamp=$(date -u +%F)
  local dest="$OUT/$name-$stamp.sql.gz"
  log "export de $name"
  local res bookmark signed=""
  res=$(cf_post "$url" '{"output_format":"polling"}')
  bookmark=$(printf '%s' "$res" | field at_bookmark)
  [ -n "$bookmark" ] || { log "$name : pas de bookmark dans la réponse"; return 1; }
  signed=$(printf '%s' "$res" | field signed_url)
  # Attente de la fin de l'export (jusqu'à 15 minutes).
  for _ in $(seq 1 90); do
    [ -n "$signed" ] && break
    sleep 10
    res=$(cf_post "$url" "{\"output_format\":\"polling\",\"current_bookmark\":\"$bookmark\"}")
    signed=$(printf '%s' "$res" | field signed_url)
  done
  [ -n "$signed" ] || { log "$name : export pas prêt après 15 minutes"; return 1; }
  [[ "$signed" == https://* ]] || { log "$name : adresse de téléchargement inattendue"; return 1; }
  # Lien signé temporaire : téléchargé sans le jeton.
  curl --silent --show-error --fail --max-time 600 "$signed" | gzip -9 > "$dest.part"
  # Un export vide ou tronqué ne remplace rien.
  if ! gzip -dc "$dest.part" | head -c 4096 | grep -q 'CREATE TABLE'; then
    rm -f "$dest.part"; log "$name : fichier reçu sans CREATE TABLE, ignoré"; return 1
  fi
  mv "$dest.part" "$dest"
  log "$name : $(du -h "$dest" | cut -f1) dans $dest"
}

status=0
for entry in "${DATABASES[@]}"; do
  export_one "${entry%%:*}" "${entry#*:}" || status=1
done

# Rotation : les fichiers de plus de 12 mois sont retirés (seulement les nôtres).
find "$OUT" -maxdepth 1 -type f -name 'gestion-pme*.sql.gz' -mtime +"$KEEP_DAYS" -delete
find "$OUT" -maxdepth 1 -type f -name '*.part' -mtime +1 -delete

if [ "$status" -eq 0 ] && [ -n "$HEARTBEAT" ]; then
  curl --silent --show-error --fail --max-time 30 "$HEARTBEAT" > /dev/null || log "surveillance injoignable"
fi
exit "$status"
