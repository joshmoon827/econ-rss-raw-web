# econ-rss-raw-web

경제 RSS를 수집해서 CSS 없이 원문 리스트로 보여주는 최소 서버입니다.

## 실행

```bash
npm install
npm run dev
```

`dev`는 `node --watch` 모드로 실행되어 `server.mjs`가 변경되면 자동 재시작됩니다.

기본 주소: `http://127.0.0.1:8790`

## 엔드포인트

- `GET /api/health` : 서버 상태
- `GET /api/news` : 수집 결과 JSON
- `GET /news` : CSS 없는 원문 리스트 HTML
- `GET /api/news/daily` : 데일리 — US는 Yahoo Finance 뉴스 RSS, **수집 기준시각으로부터 `DAILY_ROLLING_HOURS`(기본 24)시간** 이내의 `pubDate`만(롤링, 달력 “오늘”이 아님)
- `GET /news/daily` : 위 JSON과 동일 + 상단에 **한계/보완(시맨틱 HTML)** 안내

환경 변수: `DAILY_ROLLING_HOURS`(기본 24), `DAILY_TIMEZONE`(기본 `Asia/Seoul`, `reportDate`·표시용), `MAX_ITEMS_PER_SOURCE_DAILY`(기본 400).