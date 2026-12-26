#!/usr/bin/env bash
set -euo pipefail

# Usage:
#   ./backend/deploy_workers.sh [both|test|prod] [--skip-build]

TARGET="both"
SKIP_BUILD=0

for arg in "$@"; do
  case "$arg" in
    both|test|prod) TARGET="$arg" ;;
    --skip-build) SKIP_BUILD=1 ;;
    -h|--help)
      echo "Usage: $0 [both|test|prod] [--skip-build]"
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      echo "Usage: $0 [both|test|prod] [--skip-build]" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

DIST_DATA_DIR="$REPO_ROOT/frontend/dist/data"
BACKUP_DATA_DIR="$REPO_ROOT/frontend/dist/data.deploy-bak"
TEMP_BUNDLE="$(mktemp "${TMPDIR:-/tmp}/gcmsit-worker-XXXXXX.js")"

cleanup() {
  rm -f "$TEMP_BUNDLE"
  if [ -d "$BACKUP_DATA_DIR" ]; then
    rm -rf "$DIST_DATA_DIR"
    mv "$BACKUP_DATA_DIR" "$DIST_DATA_DIR"
  fi
}
trap cleanup EXIT

echo "[1/3] Compiling Cloudflare Pages Functions (functions/)..."
npx --prefix frontend wrangler pages functions build functions --outfile "$TEMP_BUNDLE"

if [ "$SKIP_BUILD" -eq 0 ] || [ ! -f "$REPO_ROOT/frontend/dist/index.html" ]; then
  echo "[2/3] Building frontend bundle..."
  npm --prefix frontend run build
else
  echo "[2/3] Skipping frontend build (using existing frontend/dist)."
fi

if [ -d "$DIST_DATA_DIR" ]; then
  rm -rf "$BACKUP_DATA_DIR"
  cp -R "$DIST_DATA_DIR" "$BACKUP_DATA_DIR"
fi

deploy_one() {
  local env_name="$1"
  local project="$2"
  local base_url="$3"

  echo "[3/3] Deploying Worker + bundle to $project ($env_name)..."
  if [ -d "$BACKUP_DATA_DIR" ]; then
    rm -rf "$DIST_DATA_DIR"
    cp -R "$BACKUP_DATA_DIR" "$DIST_DATA_DIR"
  fi

  # Preserve each environment's live published CMS JSON files
  for file in achievements.json events.json gallery.json magazines.json members.json results.json site_config.json; do
    if curl -fsSL --retry 2 --retry-delay 1 "$base_url/data/$file" -o "$DIST_DATA_DIR/$file.tmp"; then
      mv "$DIST_DATA_DIR/$file.tmp" "$DIST_DATA_DIR/$file"
    else
      rm -f "$DIST_DATA_DIR/$file.tmp"
      if [ "$env_name" = "prod" ] && [ "$file" = "events.json" ]; then
        echo "Error: failed to fetch live $file from $base_url; aborting prod deploy to protect live events." >&2
        exit 1
      fi
      echo "Warning: could not fetch live $file from $base_url; keeping built copy." >&2
    fi
  done

  npx --prefix frontend wrangler pages deploy frontend/dist --project-name="$project" --branch=main --commit-dirty=true
}

if [ "$TARGET" = "both" ] || [ "$TARGET" = "test" ]; then
  deploy_one "test" "testenvironmentgcmsit" "https://testenvironmentgcmsit.pages.dev"
fi
if [ "$TARGET" = "both" ] || [ "$TARGET" = "prod" ]; then
  deploy_one "prod" "greenovationclubmsit" "https://greenovationclubmsit.pages.dev"
fi

echo "Cloudflare Worker deployment complete ($TARGET)."
