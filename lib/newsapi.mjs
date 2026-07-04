import { createRequire } from "module";
import { escapeHtml } from "./common.mjs";

const require = createRequire(import.meta.url);
const NewsAPI = require("newsapi");

const MAX_PAGE_SIZE = 100;

/** Default articles per country for `topHeadlines` (쿼리 `perCountry`·env `NEWSAPI_PER_COUNTRY`로 덮기) */
const _envPer = Number(process.env.NEWSAPI_PER_COUNTRY);
const DEFAULT_PER_COUNTRY =
  Number.isFinite(_envPer) && _envPer >= 1 ? Math.min(Math.floor(_envPer), MAX_PAGE_SIZE) : 30;

/** Set NEWSAPI_KEY in the environment. Do not commit real keys. */
const NEWSAPI_KEY = process.env.NEWSAPI_KEY || "";

/** Default search for global macro / markets style coverage (overridable via ?q=) */
const DEFAULT_Q =
  process.env.NEWSAPI_Q ||
  '(economy OR inflation OR "central bank" OR "interest rate" OR trade OR GDP OR markets OR finance)';

/** v1 7국과 동일 — NewsAPI top-headlines `country` (UK → gb) */
const V1_ALL_REGIONS = ["US", "UK", "DE", "CN", "JP", "IN", "KR"];
const REGION_TO_API_COUNTRY = {
  US: "us",
  UK: "gb",
  DE: "de",
  CN: "cn",
  JP: "jp",
  IN: "in",
  KR: "kr",
};

let newsClient = null;

function getNewsClient() {
  if (!newsClient) {
    newsClient = new NewsAPI(NEWSAPI_KEY);
  }
  return newsClient;
}

function isoDateDaysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * Build options for newsapi.v2.everything({ ... }).
 * @see https://newsapi.org/docs/endpoints/everything
 */
function buildEverythingOptions(incoming) {
  const q = incoming.get("q")?.trim() || DEFAULT_Q;
  const opts = { q };

  const pass = [
    "searchIn",
    "sources",
    "domains",
    "excludeDomains",
    "from",
    "to",
    "language",
    "sortBy",
    "page",
  ];
  for (const key of pass) {
    const v = incoming.get(key);
    if (v != null && v !== "") opts[key] = v;
  }

  let pageSize = Number(incoming.get("pageSize"));
  if (!Number.isFinite(pageSize) || pageSize < 1) pageSize = MAX_PAGE_SIZE;
  opts.pageSize = Math.min(Math.floor(pageSize), MAX_PAGE_SIZE);

  if (!incoming.get("from") && !incoming.get("to")) {
    opts.from = isoDateDaysAgo(1);
  }

  if (!opts.sortBy) {
    opts.sortBy = "publishedAt";
  }

  return opts;
}

function runEverything(opts) {
  return getNewsClient().v2.everything(opts);
}

/**
 * `region=US` | `region=UK,DE` | `region=ALL` — 국가별이면 top-headlines, 없으면 everything.
 * @returns {string[] | null} v1 코드 배열 또는 null(전역 everything)
 */
function parseRegionList(searchParams) {
  const raw = searchParams.get("region") ?? searchParams.get("regions");
  if (raw == null || String(raw).trim() === "") return null;
  const upper = String(raw).trim().toUpperCase();
  if (upper === "ALL") return [...V1_ALL_REGIONS];
  const parts = String(raw)
    .split(/[,\s]+/)
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (REGION_TO_API_COUNTRY[p]) out.push(p);
  }
  return out.length ? out : null;
}

/**
 * 국가당 기사 수: `perCountry` 우선, 없으면 `pageSize`, 둘 다 없으면 `DEFAULT_PER_COUNTRY`(기본 30).
 * @param {number} _regionCount - 호환용(미사용; 예전엔 다중일 때 기본 pageSize를 낮쳤음)
 */
function buildHeadlinesBaseOptions(searchParams, _regionCount) {
  const rawPer = searchParams.get("perCountry");
  const rawPage = searchParams.get("pageSize");
  let n;
  if (rawPer != null && String(rawPer).trim() !== "") {
    n = Number(rawPer);
  } else if (rawPage != null && String(rawPage).trim() !== "") {
    n = Number(rawPage);
  } else {
    n = DEFAULT_PER_COUNTRY;
  }
  if (!Number.isFinite(n) || n < 1) n = DEFAULT_PER_COUNTRY;
  const perCountry = Math.min(Math.floor(n), MAX_PAGE_SIZE);
  const opts = {
    pageSize: perCountry,
    perCountry,
    page: Number(searchParams.get("page") || 1),
  };
  const q = searchParams.get("q")?.trim();
  if (q) opts.q = q;
  /** 비우면 NewsAPI 기본(전체 카테고리) — `business`만 쓰면 UK·DE 등에서 0건이 자주 남. env `NEWSAPI_HEADLINES_CATEGORY`로 기본 제한 가능 */
  const cat = searchParams.get("category")?.trim() || process.env.NEWSAPI_HEADLINES_CATEGORY?.trim() || "";
  if (cat) opts.category = cat;
  return opts;
}

async function runHeadlinesForRegions(searchParams, regionCodes) {
  const base = buildHeadlinesBaseOptions(searchParams, regionCodes.length);
  const { perCountry: _omit, ...forApi } = base;
  const client = getNewsClient();
  const settled = await Promise.allSettled(
    regionCodes.map((rc) => {
      const country = REGION_TO_API_COUNTRY[rc];
      return client.v2.topHeadlines({ ...forApi, country });
    })
  );
  return regionCodes.map((rc, i) => {
    const entry = settled[i];
    const label = `NewsAPI top-headlines${
      base.category ? ` (${base.category})` : " (all categories)"
    }`;
    if (entry.status === "fulfilled") {
      const data = entry.value;
      return {
        country: rc,
        media: label,
        ok: true,
        items: articlesToItems(data.articles),
        totalResults: data.totalResults,
        rawStatus: data.status,
      };
    }
    const err = entry.reason;
    return {
      country: rc,
      media: label,
      ok: false,
      items: [],
      error: err instanceof Error ? err.message : String(err),
    };
  });
}

function articlesToItems(articles) {
  if (!Array.isArray(articles)) return [];
  return articles.map((a) => ({
    title: a.title || "(no title)",
    link: a.url || "",
    publishedAt: a.publishedAt || "",
    summary: a.description ? String(a.description).replace(/\s+/g, " ").trim() : "",
    sourceName: a.source?.name || "",
  }));
}

function buildPayloadEverything(apiResponse, querySnapshot) {
  const collectedAt = new Date().toISOString();
  const items = articlesToItems(apiResponse.articles);
  return {
    version: 2,
    provider: "newsapi",
    sdk: "newsapi",
    endpoint: "everything",
    collectedAt,
    query: querySnapshot,
    totalResults: apiResponse.totalResults ?? 0,
    successCount: 1,
    failedCount: 0,
    results: [
      {
        country: "NEWSAPI",
        media: "NewsAPI /v2/everything",
        ok: true,
        items,
        rawStatus: apiResponse.status,
      },
    ],
  };
}

function buildPayloadHeadlines(regionResults, querySnapshot) {
  const collectedAt = new Date().toISOString();
  const successCount = regionResults.filter((r) => r.ok).length;
  const failedCount = regionResults.length - successCount;
  const totalResults = regionResults.reduce(
    (sum, r) => sum + (r.ok ? (r.totalResults ?? r.items.length) : 0),
    0
  );
  return {
    version: 2,
    provider: "newsapi",
    sdk: "newsapi",
    endpoint: "top-headlines",
    countryFilter: "v1_regions",
    collectedAt,
    query: querySnapshot,
    totalResults,
    successCount,
    failedCount,
    results: regionResults,
  };
}

function buildNewsLinksTextV2(payload) {
  const lines = [];
  const seen = new Set();
  for (const source of payload.results) {
    if (!source.ok || !source.items?.length) continue;
    lines.push(`[${source.country}] ${source.media}`);
    for (const item of source.items) {
      if (!item.link || seen.has(item.link)) continue;
      seen.add(item.link);
      lines.push(item.link);
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}

function buildAnalysisPromptV2(payload) {
  const newsLinks = buildNewsLinksTextV2(payload);
  const modeLine =
    payload.endpoint === "top-headlines"
      ? "수집: official `newsapi` → `v2.topHeadlines` (쿼리 `region=ALL` 등, 국가당 `perCountry`/`pageSize`, `category` 생략 시 NewsAPI 기본=전체 카테고리; `category=business`만 쓰면 일부 국가 0건이 흔함. `NEWSAPI_HEADLINES_CATEGORY`·`NEWSAPI_PER_COUNTRY`). UK=gb."
      : "수집: official `newsapi` → `v2.everything` — `region` 없을 때. sortBy·pageSize·q 등은 쿼리로 제어.";
  return `[v2 / NewsAPI]
${modeLine} 본문은 API의 description/content 일부일 수 있으므로 링크 기준 2차 확인을 권장.

[수집 기준시각(ISO)] ${payload.collectedAt}

[역할 설정]
너는 글로벌 경제 전략 분석가이자 시장 데이터 전문가야. 아래 뉴스 링크를 바탕으로 현재 세계 경제 흐름을 3단계 구조로 정밀 분석해줘.

[분석 가이드라인]
1. 국가·주제별 요약
2. Top 5 심층 분석
3. 영향력 매트릭스(에너지·금융·기술·지정학 등)

[입력: 뉴스 URL만(제목/요약은 프롬프트에 포함하지 않음; 화면은 별도)]
${newsLinks}`;
}

function renderItemsHtmlV2(items) {
  return items
    .map((item) => {
      const when = item.publishedAt ? ` (${escapeHtml(item.publishedAt)})` : "";
      const src = item.sourceName ? ` <small>— ${escapeHtml(item.sourceName)}</small>` : "";
      const summary = item.summary ? `<div>${escapeHtml(item.summary)}</div>` : "";
      return `<li><a href="${escapeHtml(item.link)}" target="_blank" rel="noreferrer">${escapeHtml(
        item.title
      )}</a>${src}${when}${summary}</li>`;
    })
    .join("");
}

async function fetchNewsPayload(searchParams) {
  const regions = parseRegionList(searchParams);
  if (regions) {
    const base = buildHeadlinesBaseOptions(searchParams, regions.length);
    const querySnapshot = {
      mode: "headlines",
      regions,
      ...base,
      category: base.category ?? "all",
    };
    const regionResults = await runHeadlinesForRegions(searchParams, regions);
    return buildPayloadHeadlines(regionResults, querySnapshot);
  }
  const opts = buildEverythingOptions(searchParams);
  const data = await runEverything(opts);
  return buildPayloadEverything(data, { mode: "everything", ...opts });
}

function renderV2Page(payload) {
  const copyText = buildAnalysisPromptV2(payload);
  const copyTextJs = JSON.stringify(copyText);
  const totalItems = payload.results.reduce((n, s) => n + (s.items?.length || 0), 0);
  const qStr = escapeHtml(JSON.stringify(payload.query));
  const modeDesc =
    payload.endpoint === "top-headlines"
      ? "<code>v2.topHeadlines</code> (국가별 <code>region</code>)"
      : "<code>v2.everything</code> (전역 검색, <code>region</code> 없음)";

  const sections = payload.results
    .map((source) => {
      const title = `<h2>[${escapeHtml(source.country)}] ${escapeHtml(source.media)} - ${source.ok ? "OK" : "Failed"} (${source.items?.length ?? 0})</h2>`;
      if (!source.ok) {
        return `${title}<p>수집 실패: ${escapeHtml(source.error || "unknown error")}</p>`;
      }
      if (!source.items?.length) {
        return `${title}<p>표시할 기사가 없습니다.</p>`;
      }
      return `${title}<ul>${renderItemsHtmlV2(source.items)}</ul>`;
    })
    .join("");

  return `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="utf-8" />
    <title>Global Economy — NewsAPI v2</title>
  </head>
  <body>
    <h1>글로벌 경제 뉴스 (NewsAPI v2)</h1>
    <p>SDK: <code>newsapi</code> → ${modeDesc} · 수집 시각: ${escapeHtml(payload.collectedAt)}</p>
    <p>요청 파라미터(스냅샷): <code>${qStr}</code></p>
    <p>총 결과(NewsAPI 합산·또는 everything): ${payload.totalResults} · 표시 기사 수(전체): ${totalItems} · 소스 성공: ${payload.successCount} / 실패: ${payload.failedCount}</p>
    <p><a href="/api/v2/news">JSON</a> — <strong>국가별 (v1 7국)</strong>: <a href="/news/v2?region=ALL"><code>region=ALL</code></a> (기본: 전체 카테고리·국가당 30), <a href="/news/v2?region=ALL&perCountry=20"><code>perCountry=20</code></a>, <a href="/news/v2?region=ALL&category=business"><code>category=business</code> (좁힘)</a>. <code>perCountry</code> 1–100, 미지정 30 (<code>NEWSAPI_PER_COUNTRY</code>). <code>category</code> 미지정 권장(빈 나라 방지). 전역: <a href="/news/v2"><code>region</code> 생략</a> (everything). everything: <code>q</code>, <code>from</code>, <code>to</code> 등.</p>
    <button id="copyPromptBtn" type="button">프롬프트+뉴스 링크 복사</button>
    <span id="copyStatus"></span>
    ${sections}
    <script>
      (function () {
        const copyText = ${copyTextJs};
        const btn = document.getElementById("copyPromptBtn");
        const status = document.getElementById("copyStatus");
        if (!btn || !status) return;
        btn.addEventListener("click", async function () {
          try {
            await navigator.clipboard.writeText(copyText);
            status.textContent = " 복사 완료";
          } catch (_err) {
            status.textContent = " 복사 실패";
          }
        });
      })();
    </script>
  </body>
</html>`;
}

export function isNewsApiConfigured() {
  return Boolean(NEWSAPI_KEY);
}

export { fetchNewsPayload, renderV2Page };
