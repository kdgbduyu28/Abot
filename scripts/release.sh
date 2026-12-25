#!/usr/bin/env bash
#
# Build Abot for the web and deploy it to Cloudflare Pages.
#
#   ./scripts/release.sh               # deploy the abot-signal Worker, then build + deploy the site to abot-ph.pages.dev
#   ./scripts/release.sh --no-deploy   # build only
#   ./scripts/release.sh --clean       # clear the bundler cache first
#   ./scripts/release.sh --skip-worker # don't redeploy the abot-signal Worker (needs EXPO_PUBLIC_SIGNAL_URL)
#   ./scripts/release.sh --apk         # Android: tag + push; GitHub builds the APK into Releases
#   ./scripts/release.sh --apk=v1.2.0  # same, with an explicit version (default: app.json)
#
# After a successful deploy the built dist/ folder is deleted (it's on Cloudflare
# now); the bundler cache is kept so the next build is fast. --no-deploy keeps dist/.
#
# Same Cloudflare account and flow as health-platform-fe/scripts/release.sh.
# Always a production deploy, whatever git branch you are on.

set -euo pipefail

PROJECT=abot-ph
WRANGLER=(npx --yes wrangler@4)
# Stops wrangler from pausing on a hidden metrics prompt.
export WRANGLER_SEND_METRICS=false

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY=true
CLEAN=false
APK=false
APK_TAG=
WORKER=true

for arg in "$@"; do
  case "$arg" in
    --no-deploy) DEPLOY=false ;;
    --clean)     CLEAN=true ;;
    --skip-worker) WORKER=false ;;
    --apk)       APK=true ;;
    --apk=*)     APK=true; APK_TAG="${arg#--apk=}" ;;
    -h|--help)   sed -n '3,15p' "$0"; exit 0 ;;
    *) echo "release.sh: unknown option '$arg'" >&2; exit 2 ;;
  esac
done

# --apk: tag this commit and push the tag. GitHub Actions
# (.github/workflows/android-release.yml) builds the APK from that tag and attaches it to
# the repository's Releases page, so nothing is built here and it costs nothing.
release_apk() {
  local tag="$1"
  cd "$ROOT"
  [[ -n "$tag" ]] || tag="v$(node -p 'require("./app.json").expo.version')"
  [[ "$tag" == v* ]] || tag="v$tag"
  if ! git remote get-url origin >/dev/null 2>&1; then
    echo "release.sh: no GitHub remote yet; create the repo and push it first" >&2
    exit 1
  fi
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    echo "release.sh: commit your changes first; the APK is built from GitHub, not this folder" >&2
    exit 1
  fi
  git fetch --quiet origin
  if ! git merge-base --is-ancestor HEAD '@{u}' 2>/dev/null; then
    echo "release.sh: push this branch first (git push); the APK is built from GitHub" >&2
    exit 1
  fi
  if git rev-parse --quiet --verify "refs/tags/$tag" >/dev/null \
      || git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null; then
    echo "release.sh: $tag already exists; bump the version or pass --apk=vX.Y.Z" >&2
    exit 1
  fi
  git tag -a "$tag" -m "$tag"
  git push --quiet origin "refs/tags/$tag"
  local repo
  repo="$(git remote get-url origin | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')"
  echo "Tagged $tag; GitHub Actions is building the APK (15-25 min):"
  echo "  progress: https://github.com/$repo/actions/workflows/android-release.yml"
  echo "  download: https://github.com/$repo/releases/tag/$tag"
}

if [[ "$APK" == true ]]; then
  release_apk "$APK_TAG"
  exit 0
fi

# In CI (an API token plus CLOUDFLARE_ACCOUNT_ID) skip `whoami`: it lists accounts,
# which a token scoped to one account may not be allowed to do; the deploy itself
# checks the token.
if [[ "$DEPLOY" == true && -n "${CLOUDFLARE_API_TOKEN:-}" && -n "${CLOUDFLARE_ACCOUNT_ID:-}" ]]; then
  echo "==> using CLOUDFLARE_API_TOKEN for account $CLOUDFLARE_ACCOUNT_ID"
elif [[ "$DEPLOY" == true ]]; then
  echo "==> checking Cloudflare login"
  if ! whoami_out="$("${WRANGLER[@]}" whoami </dev/null 2>&1)" \
      || ! grep -qi "you are logged in" <<<"$whoami_out"; then
    echo "$whoami_out" >&2
    echo "release.sh: not signed in. Run: npx wrangler@4 login   (or pass --no-deploy)" >&2
    exit 1
  fi
  grep -i "you are logged in" <<<"$whoami_out" | sed 's/^/    /' || true
fi

# The site needs the signaling Worker's URL baked in at build time.
if [[ -z "${EXPO_PUBLIC_SIGNAL_URL:-}" ]]; then
  if [[ "$DEPLOY" == true && "$WORKER" == true ]]; then
    echo "==> deploying the abot-signal Worker"
    worker_out="$(cd "$ROOT/worker" && "${WRANGLER[@]}" deploy </dev/null 2>&1)" || { echo "$worker_out" >&2; exit 1; }
    echo "$worker_out" | tail -5 | sed 's/^/    /'
    EXPO_PUBLIC_SIGNAL_URL="$(grep -oE 'https://abot-signal\.[A-Za-z0-9-]+\.workers\.dev' <<<"$worker_out" | head -1)"
    [[ -n "$EXPO_PUBLIC_SIGNAL_URL" ]] || { echo "release.sh: couldn't find the Worker URL in wrangler's output; set EXPO_PUBLIC_SIGNAL_URL" >&2; exit 1; }
  elif [[ "$DEPLOY" == true ]]; then
    echo "release.sh: --skip-worker needs EXPO_PUBLIC_SIGNAL_URL=https://abot-signal.<you>.workers.dev" >&2
    exit 1
  else
    EXPO_PUBLIC_SIGNAL_URL=http://localhost:8787
    echo "==> no EXPO_PUBLIC_SIGNAL_URL; building against the local Worker ($EXPO_PUBLIC_SIGNAL_URL)"
  fi
fi
export EXPO_PUBLIC_SIGNAL_URL
# Test-only switch (npm run e2e:build); a released site must be able to use STUN and TURN.
unset EXPO_PUBLIC_ICE_HOST_ONLY
echo "    signaling: $EXPO_PUBLIC_SIGNAL_URL"

echo "==> building"
cd "$ROOT"
extra=()
# Metro caches inlined EXPO_PUBLIC_* values, so a new signaling URL needs a cold build.
STAMP=.expo/abot-signal-url
if [[ "$CLEAN" != true && "$(cat "$STAMP" 2>/dev/null)" != "$EXPO_PUBLIC_SIGNAL_URL" ]]; then
  echo "==> signaling URL changed since the last build; clearing the bundler cache"
  CLEAN=true
fi
if [[ "$CLEAN" == true ]]; then
  rm -rf .expo
  extra=(--clear)
fi
rm -rf dist
npx expo export --platform web --output-dir dist ${extra[@]+"${extra[@]}"} </dev/null
mkdir -p .expo && printf %s "$EXPO_PUBLIC_SIGNAL_URL" > "$STAMP"

# Wrangler never uploads folders named node_modules, so fonts Expo exports to
# assets/node_modules/... (the Ionicons font) would 404 and fall through to the
# SPA rewrite, breaking every icon. Move them and point the bundle at the new path.
if [[ -d dist/assets/node_modules ]]; then
  mv dist/assets/node_modules dist/assets/vendor
  grep -rlF '/assets/node_modules/' dist --include='*.js' --include='*.html' --include='*.css' \
    | xargs sed -i.bak 's#/assets/node_modules/#/assets/vendor/#g'
  find dist -name '*.bak' -delete
fi


if [[ "$DEPLOY" == false ]]; then
  echo "Built: $ROOT/dist ($(du -sh dist | cut -f1)), not deployed"
  exit 0
fi

# Create the Pages project on first deploy; later runs skip this. Newer
# wrangler tries to create a Workers project instead and fails on a plain
# assets folder; --force keeps it a classic Pages project like the rowph* apps.
if ! "${WRANGLER[@]}" pages project list </dev/null 2>/dev/null | grep -q "│ ${PROJECT} "; then
  echo "==> creating Pages project ${PROJECT}"
  "${WRANGLER[@]}" pages project create "$PROJECT" --production-branch main --force </dev/null
fi

echo "==> deploying to Cloudflare Pages project ${PROJECT}"
"${WRANGLER[@]}" pages deploy dist --project-name "$PROJECT" --branch main --commit-dirty=true </dev/null

# If abot-ph.pages.dev is taken, Cloudflare gives the project its own
# subdomain. Print whatever it really is.
domain="$("${WRANGLER[@]}" pages project list </dev/null 2>/dev/null | awk -F'│' -v p="$PROJECT" '{gsub(/ /,"",$2)} $2==p {gsub(/ /,"",$3); print $3}')"
echo ""
echo "Live: https://${domain:-${PROJECT}.pages.dev}"
if [[ -n "$domain" && "$domain" != "${PROJECT}.pages.dev" ]]; then
  echo "NOTE: add https://$domain to ALLOWED_ORIGINS in worker/wrangler.toml and redeploy, or sockets will be refused."
fi

# Only reached when the deploy succeeded (set -e stops on any failure above).
rm -rf "$ROOT/dist"
echo "Removed local build (dist/)"
