#!/bin/sh
# Van Rein Farms · Label Studio — one-line installer.
#
#   curl -fsSL https://raw.githubusercontent.com/robertboot/vanrein/main/install.sh | sh
#
# Works two ways:
#   1. Piped from curl with no repo present  -> clones into ./vanrein (or $VANREIN_DIR)
#   2. Run from inside an existing checkout   -> sets up the current directory
#
# Environment overrides:
#   VANREIN_REPO    git URL to clone        (default: https://github.com/robertboot/vanrein.git)
#   VANREIN_BRANCH  branch to check out     (default: main)
#   VANREIN_DIR     target directory        (default: ./vanrein)
#   VANREIN_NO_DEV  set to 1 to skip the "npm run dev" prompt at the end

set -eu

REPO="${VANREIN_REPO:-https://github.com/robertboot/vanrein.git}"
BRANCH="${VANREIN_BRANCH:-main}"
TARGET_DIR="${VANREIN_DIR:-vanrein}"
MIN_NODE_MAJOR=18

# --- pretty output ---------------------------------------------------------
if [ -t 1 ]; then
  BOLD=$(printf '\033[1m'); GREEN=$(printf '\033[32m')
  YELLOW=$(printf '\033[33m'); RED=$(printf '\033[31m'); RESET=$(printf '\033[0m')
else
  BOLD=''; GREEN=''; YELLOW=''; RED=''; RESET=''
fi

info()  { printf '%s==>%s %s\n' "$GREEN$BOLD" "$RESET" "$1"; }
warn()  { printf '%s!  %s%s\n' "$YELLOW" "$1" "$RESET"; }
fail()  { printf '%sERROR:%s %s\n' "$RED$BOLD" "$RESET" "$1" >&2; exit 1; }

have()  { command -v "$1" >/dev/null 2>&1; }

# --- prerequisite checks ---------------------------------------------------
info "Checking prerequisites"

have git || fail "git is required but not installed. Install git and re-run."
have node || fail "Node.js is required but not installed. Install Node.js ${MIN_NODE_MAJOR}+ from https://nodejs.org and re-run."
have npm || fail "npm is required but not installed (it ships with Node.js)."

NODE_VERSION=$(node -v 2>/dev/null | sed 's/^v//')
NODE_MAJOR=$(printf '%s' "$NODE_VERSION" | cut -d. -f1)
if [ "${NODE_MAJOR:-0}" -lt "$MIN_NODE_MAJOR" ]; then
  fail "Node.js ${MIN_NODE_MAJOR}+ is required (Vite 6 needs it); found v${NODE_VERSION}."
fi
info "git $(git --version | awk '{print $3}'), Node v${NODE_VERSION}, npm $(npm -v) — OK"

# --- locate or clone the project ------------------------------------------
is_vanrein_checkout() {
  [ -f "$1/package.json" ] && grep -q '"name": *"van-rein-labels"' "$1/package.json" 2>/dev/null
}

IN_SUBDIR=0
if is_vanrein_checkout "."; then
  PROJECT_DIR=$(pwd)
  info "Existing checkout detected — installing into $PROJECT_DIR"
else
  IN_SUBDIR=1
  if [ -e "$TARGET_DIR" ]; then
    if is_vanrein_checkout "$TARGET_DIR"; then
      info "Reusing existing checkout at ./$TARGET_DIR"
    else
      fail "./$TARGET_DIR already exists and is not a Van Rein checkout. Move it or set VANREIN_DIR."
    fi
  else
    info "Cloning $REPO (branch: $BRANCH) into ./$TARGET_DIR"
    git clone --depth 1 --branch "$BRANCH" "$REPO" "$TARGET_DIR" \
      || fail "git clone failed. Check the URL/branch or your network connection."
  fi
  PROJECT_DIR=$(cd "$TARGET_DIR" && pwd)
fi

cd "$PROJECT_DIR"

# --- environment file ------------------------------------------------------
if [ -f .env.local ]; then
  info ".env.local already present — leaving it untouched"
elif [ -f .env.example ]; then
  cp .env.example .env.local
  warn "Created .env.local from .env.example — add your Supabase keys before signing in."
  warn "See SUPABASE_SETUP.md for the ~10 minute one-time setup."
fi

# --- dependencies ----------------------------------------------------------
info "Installing dependencies (npm ci if a lockfile exists, otherwise npm install)"
if [ -f package-lock.json ]; then
  npm ci || npm install
else
  npm install
fi

# --- done ------------------------------------------------------------------
printf '\n'
info "${BOLD}Van Rein Farms · Label Studio is ready${RESET}"
printf '\n'
printf '  Project:  %s\n' "$PROJECT_DIR"
printf '  Next:\n'
if [ "$IN_SUBDIR" = "1" ]; then printf '    cd %s\n' "$TARGET_DIR"; fi
printf '    npm run dev      # http://localhost:5173\n'
printf '    npm run build    # production build to ./dist\n'
printf '\n'
printf '  Supabase (accounts + shared inventory): see SUPABASE_SETUP.md\n'
printf '\n'

if [ "${VANREIN_NO_DEV:-0}" != "1" ] && [ -t 0 ]; then
  printf 'Start the dev server now? [y/N] '
  read -r answer
  case "$answer" in
    [yY]|[yY][eE][sS]) info "Starting dev server — press Ctrl+C to stop"; exec npm run dev ;;
    *) info "Skipped. Run 'npm run dev' when you're ready." ;;
  esac
fi
