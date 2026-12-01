#!/usr/bin/env bash
# Packages gymData/ into a tarball and publishes it as a new GitHub Release
# asset, for the Dockerfile to fetch at build time (see Dockerfile's
# GYM_DATA_URL comment and docs/gym-test-data-storage-research.md for why
# gymData isn't committed to git directly).
#
# Run this after adding/changing problems locally (e.g. after running
# ingestNeercContest.mjs), then update the Dockerfile's GYM_DATA_URL default
# to point at the new release - that ARG change is what busts Docker's
# build cache for the fetch layer, so don't skip it.
#
# Usage: scripts/packageGymDataRelease.sh <version-tag>
#   e.g. scripts/packageGymDataRelease.sh gym-data-v2

set -euo pipefail

VERSION="${1:?Usage: $0 <version-tag> (e.g. gym-data-v2)}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ASSET_NAME="gymData-${VERSION#gym-data-}.tar.gz"
TARBALL="/tmp/${ASSET_NAME}"

cd "$REPO_ROOT"

echo "[package] Creating ${TARBALL} from gymData/ ..."
tar -czf "$TARBALL" gymData
SIZE=$(du -h "$TARBALL" | cut -f1)
SHA=$(sha256sum "$TARBALL" | cut -d' ' -f1)
echo "[package] ${TARBALL} (${SIZE}), sha256: ${SHA}"

echo "[verify] Extracting to a temp dir and diffing against the source ..."
VERIFY_DIR=$(mktemp -d)
tar -xzf "$TARBALL" -C "$VERIFY_DIR"
if diff -rq "$VERIFY_DIR/gymData" "$REPO_ROOT/gymData" > /dev/null; then
  echo "[verify] OK - extracted tree is byte-identical to gymData/."
else
  echo "[verify] FAILED - extracted tree differs from gymData/. Not publishing." >&2
  rm -rf "$VERIFY_DIR"
  exit 1
fi
rm -rf "$VERIFY_DIR"

echo "[release] Creating GitHub release ${VERSION} with ${ASSET_NAME} ..."
gh release create "$VERSION" "$TARBALL" \
  --title "Gym test data ${VERSION#gym-data-}" \
  --notes "Static test data bundle for the Gym feature (gymData/). SHA256: ${SHA}"

DOWNLOAD_URL="https://github.com/$(gh repo view --json nameWithOwner -q .nameWithOwner)/releases/download/${VERSION}/${ASSET_NAME}"
echo ""
echo "Done. Update the Dockerfile's GYM_DATA_URL default to:"
echo "  ${DOWNLOAD_URL}"
