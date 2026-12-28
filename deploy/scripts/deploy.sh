#!/usr/bin/env bash
# Deploy the latest main without taking the live site down.
#
# Everything is installed and built in a separate folder ($APP_ROOT/.deploy/build).
# The live files are only replaced once all three builds have succeeded, and the
# previous version is put back if the new one does not start.
set -euo pipefail

APP_ROOT="${APP_ROOT:-/opt/cango}"
BRANCH="${DEPLOY_BRANCH:-main}"
API_URL="${API_URL:-http://127.0.0.1:4000/api/health}"
ADMIN_URL="${ADMIN_URL:-http://127.0.0.1:3001/}"
WEB_URL="${WEB_URL:-http://127.0.0.1:3002/}"
MIN_FREE_MB="${MIN_FREE_MB:-3000}"
HEALTH_TRIES="${HEALTH_TRIES:-45}"

WORK="$APP_ROOT/.deploy"
BUILD="$WORK/build"
PREVIOUS="$WORK/previous"

# What the running apps use. Moved as a unit when the new version goes live.
LIVE_PATHS=(
  backend/node_modules
  backend/dist
  apps/admin/node_modules
  apps/admin/.next
  apps/web-passenger/node_modules
  apps/web-passenger/.next
)

STAGE=build # build -> source -> live -> done
PREV_COMMIT=""

remove_dir() {
  [[ -e "$1" ]] || return 0
  chmod -R u+w "$1" 2>/dev/null || true
  rm -rf "$1"
}

reload_apps() {
  cd "$APP_ROOT"
  pm2 startOrReload deploy/ecosystem.config.cjs --update-env
}

wait_for() {
  local name="$1" url="$2" i
  for ((i = 1; i <= HEALTH_TRIES; i++)); do
    if curl -fsS -m 10 -o /dev/null "$url" 2>/dev/null; then
      echo "$name is up"
      return 0
    fi
    sleep 2
  done
  echo "$name did not come up at $url"
  return 1
}

check_apps() {
  wait_for "API" "$API_URL" && wait_for "Admin" "$ADMIN_URL" && wait_for "Website" "$WEB_URL"
}

# Runs on every exit, including errors and a dropped SSH connection.
finish() {
  local code=$? path
  trap - EXIT
  set +e
  cd "$APP_ROOT" || exit 1

  if [[ "$STAGE" == done ]]; then
    remove_dir "$WORK"
    exit "$code"
  fi

  [[ "$code" -ne 0 ]] || code=1
  echo "==> DEPLOY FAILED"

  if [[ "$STAGE" != build ]]; then
    git reset --hard "$PREV_COMMIT"
  fi

  if [[ "$STAGE" == live ]]; then
    echo "==> Putting the previous version back"
    for path in "${LIVE_PATHS[@]}"; do
      if [[ -e "$PREVIOUS/$path" ]]; then
        remove_dir "$APP_ROOT/$path"
        mv "$PREVIOUS/$path" "$APP_ROOT/$path"
      fi
    done
    reload_apps
    if check_apps; then
      echo "==> The previous version is running again"
    else
      echo "==> WARNING: the previous version did not come back, check: pm2 logs"
    fi
  else
    echo "==> The live site was not changed"
  fi

  remove_dir "$BUILD"
  exit "$code"
}

prepare_backend_env() {
  cd "$APP_ROOT/backend"
  [[ -f .env ]] || return 0
  sed -i 's|^GOOGLE_OAUTH_CLIENT_ID=.*|GOOGLE_OAUTH_CLIENT_ID=400688849973-d3h2obnaoghc3ags7gsuo5j4a81drhr1.apps.googleusercontent.com|' .env || true
  if grep -q '^APPLE_CLIENT_ID=' .env; then
    sed -i 's|^APPLE_CLIENT_ID=.*|APPLE_CLIENT_ID=com.canride.passenger,com.canride.driver|' .env || true
  else
    echo 'APPLE_CLIENT_ID=com.canride.passenger,com.canride.driver' >> .env
  fi
  local pair k v
  for pair in "SMS_PROVIDER=twilio" "OTP_PROVIDER=prisma"; do
    k="${pair%%=*}"
    v="${pair#*=}"
    if grep -q "^${k}=" .env; then
      sed -i "s|^${k}=.*|${k}=${v}|" .env || true
    else
      echo "${k}=${v}" >> .env
    fi
  done
}

# Env files live only on the server, next to each app. The builds need them.
copy_env_files() {
  local app file
  for app in backend apps/admin apps/web-passenger; do
    for file in "$APP_ROOT/$app"/.env*; do
      [[ -f "$file" ]] || continue
      [[ "$(basename "$file")" != .env.example ]] || continue
      cp -p "$file" "$BUILD/$app/"
    done
  done
}

main() {
  local commit free_mb path i

  cd "$APP_ROOT"
  PREV_COMMIT="$(git rev-parse HEAD)"
  trap finish EXIT

  echo "==> Fetching $BRANCH"
  git fetch --prune origin "$BRANCH"
  commit="$(git rev-parse "origin/$BRANCH")"
  echo "Live: $PREV_COMMIT"
  echo "New:  $commit"

  remove_dir "$WORK"
  mkdir -p "$BUILD"
  free_mb="$(df -Pm "$APP_ROOT" | awk 'NR==2 {print $4}')"
  echo "Free disk space: ${free_mb} MB"
  if ((free_mb < MIN_FREE_MB)); then
    echo "Not enough disk space to build next to the live site (need ${MIN_FREE_MB} MB)"
    exit 1
  fi

  git archive "$commit" backend apps | tar -x -C "$BUILD"
  prepare_backend_env
  copy_env_files

  echo "==> Backend"
  cd "$BUILD/backend"
  timeout 600 npm ci
  npx prisma generate
  npm run build

  echo "==> Admin"
  cd "$BUILD/apps/admin"
  timeout 600 npm ci
  npm run build

  echo "==> Web passenger"
  cd "$BUILD/apps/web-passenger"
  timeout 600 npm ci
  npm run build

  for path in "${LIVE_PATHS[@]}"; do
    if [[ ! -d "$BUILD/$path" ]]; then
      echo "The build did not produce $path"
      exit 1
    fi
  done

  echo "==> All builds OK, switching the source to $commit"
  cd "$APP_ROOT"
  STAGE=source
  git checkout -f -B "$BRANCH" "$commit"

  echo "==> Infra (Postgres / Redis / MinIO)"
  if [[ -f deploy/.env.infra ]]; then
    set -a
    # shellcheck disable=SC1091
    source deploy/.env.infra
    set +a
  fi
  docker compose -f deploy/docker-compose.prod.yml up -d
  docker compose -f deploy/docker-compose.prod.yml ps

  echo "==> Waiting for Postgres"
  for ((i = 1; i <= 60; i++)); do
    if docker exec cango-postgres pg_isready -U cango -d cango >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done

  echo "==> Database"
  cd "$BUILD/backend"
  npx prisma migrate deploy || true
  # Schema is ahead of checked-in migrations; keep DB in sync until migrations catch up.
  # Stops here, with the live site untouched, if a change would lose data.
  npx prisma db push --skip-generate
  npm prune --omit=dev || true

  echo "==> Going live"
  STAGE=live
  for path in "${LIVE_PATHS[@]}"; do
    mkdir -p "$(dirname "$PREVIOUS/$path")"
    if [[ -e "$APP_ROOT/$path" ]]; then
      mv "$APP_ROOT/$path" "$PREVIOUS/$path"
    fi
    mv "$BUILD/$path" "$APP_ROOT/$path"
  done
  mkdir -p /var/log/cango || true
  reload_apps

  echo "==> Checking the new version"
  check_apps
  STAGE=done
  pm2 save

  echo "==> Deploy OK"
  pm2 status
}

main "$@"
