#!/usr/bin/env sh
# Rehearse a trusted backup in fresh storage. No production service is stopped or contacted.
set -eu
[ "$#" = 1 ] || { echo "Usage : ./scripts/rehearse-restore.sh <archive.tar.gz>" >&2; exit 2; }
[ -f "$1" ] && [ -r "$1" ] || { echo "Archive introuvable ou illisible." >&2; exit 2; }
RECOVERY_ARCHIVE="$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")"
export RECOVERY_ARCHIVE
cd "$(dirname "$0")/.."
project="ouvrivo-recovery-$(date +%s)-$$"
compose() {
  docker compose -p "$project" -f docker-compose.recovery.yml "$@"
}
cleanup() {
  compose down --volumes --rmi local || echo "Nettoyage à terminer : projet Docker $project." >&2
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
compose config --quiet
compose run --build --rm -T --user "$(id -u):$(id -g)" rehearsal
