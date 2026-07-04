#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

# 아래에서 필요한 값만 설정하세요. 이미 셸에 export 된 변수는 그대로 씁니다.
export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-8790}"

# NewsAPI v2 — NEWSAPI_KEY 는 루트 `.env` 에 한 줄로 넣는 방식을 권장합니다:
#   NEWSAPI_KEY=발급받은_키
# 스크립트에 직접 넣을 때만 아래 주석을 해제하세요.
# export NEWSAPI_KEY="발급받은_키"
# export NEWSAPI_Q=""
# export NEWSAPI_PER_COUNTRY=""
# export NEWSAPI_HEADLINES_CATEGORY=""

# RSS daily (선택)
# export MAX_ITEMS_PER_SOURCE_DAILY="400"
# export DAILY_TIMEZONE="Asia/Seoul"
# export DAILY_ROLLING_HOURS="24"

exec npm run dev
