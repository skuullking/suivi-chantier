#!/usr/bin/env sh
# Restores a backup of the Docker stack (replaces ALL current data).
#   ./scripts/restore.sh backups/chantierlink-20261122-023000.tar.gz
set -eu
cd "$(dirname "$0")/.."
ARCHIVE="${1:?Usage : ./scripts/restore.sh backups/chantierlink-AAAAMMJJ-HHMMSS.tar.gz}"
NAME="$(basename "$ARCHIVE")"
if [ ! -f "backups/$NAME" ]; then
  echo "L'archive doit se trouver dans le dossier backups/ (monté dans le conteneur)." >&2
  exit 1
fi
printf "Toutes les données actuelles vont être remplacées par %s. Continuer ? [oui/non] " "$NAME"
read -r answer
[ "$answer" = "oui" ] || { echo "Annulé."; exit 1; }
docker compose stop app worker
if ! docker compose run --rm --no-deps -T --user "$(id -u):$(id -g)" app \
  tsx scripts/restore.ts "backups/$NAME" --yes --verify; then
  echo "Échec : application et worker restent arrêtés. Vérifiez la cible avant de redémarrer." >&2
  exit 1
fi
docker compose start app worker
echo "Restauration terminée."
