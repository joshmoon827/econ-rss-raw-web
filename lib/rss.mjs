import { escapeHtml } from "./common.mjs";

const REQUEST_TIMEOUT_MS = 10000;
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 400;
const MAX_ITEMS_PER_SOURCE = 100;
const MAX_ITEMS_PER_SOURCE_DAILY = Number(process.env.MAX_ITEMS_PER_SOURCE_DAILY) || 400;
const DAILY_TIMEZONE = process.env.DAILY_TIMEZONE || "Asia/Seoul";
const DAILY_ROLLING_HOURS = Number(process.env.DAILY_ROLLING_HOURS) || 24;

const SOURCES = [
  {
    country: "US",
    media: "CNBC Economy",
    url: "https://www.cnbc.com/id/20910258/device/rss/rss.html",
  },
  { country: "UK", media: "Financial Times Global Economy", url: "https://www.ft.com/global-economy?format=rss" },
  { country: "DE", media: "DW Business", url: "https://rss.dw.com/rdf/rss-en-bus" },
  { country: "CN", media: "SCMP China", url: "https://www.scmp.com/rss/4/feed" },
  { country: "JP", media: "Nikkei Asia", url: "https://asia.nikkei.com/rss/feed/nar" },
  { country: "IN", media: "Livemint Markets", url: "https://www.livemint.com/rss/markets" },
  { country: "KR", media: "Korea Herald Business", url: "https://m.koreaherald.com/rss/kh_Business" },
];

/** US만 Yahoo Finance 뉴스 RSS(최신성) — /topic/economic-news 는 공개 RSS가 없어 동일 사이트의 /news/rss 를 사용 */
const SOURCES_DAILY = [
  { country: "US", media: "Yahoo Finance News", url: "https://finance.yahoo.com/news/rss" },
  ...SOURCES.slice(1),
];

function decodeXmlEntities(text) {
  return text
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function stripTags(text) {
  return text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function extractTagAny(block, tagNames) {
  const tags = Array.isArray(tagNames) ? tagNames : [tagNames];
  for (const rawTag of tags) {
    const escaped = rawTag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "i"),
      new RegExp(`<(?:[\\w-]+:)?${escaped}[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${escaped}>`, "i"),
    ];
    for (const regex of patterns) {
      const match = block.match(regex);
      if (match) {
        return decodeXmlEntities(match[1]);
      }
    }
  }
  return "";
}

function parseItemBlocks(xml) {
  const blockPattern = /<(?:[\w-]+:)?(item|entry)\b[\s\S]*?<\/(?:[\w-]+:)?\1>/gi;
  const matches = [...xml.matchAll(blockPattern)].map((m) => m[0]);
  if (matches.length > 0) return matches;

  // Some feeds expose only rdf:li resources under channel/items.
  const rdfLiResources = [...xml.matchAll(/<rdf:li\b[^>]*resource=["']([^"']+)["'][^>]*\/?>/gi)].map((m) => m[1]);
  return rdfLiResources.map((link) => `<item><title>${link}</title><link>${link}</link></item>`);
}

function extractLink(block) {
  const directLink = extractTagAny(block, ["link", "id", "guid", "url"]);
  if (directLink.startsWith("http://") || directLink.startsWith("https://")) return directLink;
  const hrefMatch = block.match(/<(?:[\w-]+:)?link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  return hrefMatch ? decodeXmlEntities(hrefMatch[1]) : "";
}

function uniqueByLink(items) {
  const seen = new Set();
  const deduped = [];
  for (const item of items) {
    if (!item.link || seen.has(item.link)) continue;
    seen.add(item.link);
    deduped.push(item);
  }
  return deduped;
}

function publishedItemTime(item) {
  if (!item.publishedAt) return 0;
  const t = new Date(item.publishedAt);
  return Number.isNaN(t.getTime()) ? 0 : t.getTime();
}

function parseFeedItems(xml, limit = 100) {
  const blocks = parseItemBlocks(xml);
  const parsed = blocks
    .map((block) => {
      const title = extractTagAny(block, ["title", "dc:title", "media:title"]);
      const link = extractLink(block);
      const publishedAt = extractTagAny(block, ["pubDate", "published", "updated", "dc:date", "date"]);
      const summaryRaw = extractTagAny(block, [
        "description",
        "summary",
        "content:encoded",
        "content",
        "media:description",
      ]);
      const summary = stripTags(summaryRaw);
      if (!title || !link) return null;
      return { title, link, publishedAt, summary };
    })
    .filter(Boolean);

  const u = uniqueByLink(parsed);
  u.sort((a, b) => publishedItemTime(b) - publishedItemTime(a));
  return u.slice(0, limit);
}

function sortItemsByRecencyDesc(items) {
  return [...items].sort((a, b) => publishedItemTime(b) - publishedItemTime(a));
}

/**
 * 수집 시각(now) 기준 지난 windowHours시간 이내에 발행(또는 updated)로 파싱되는 항목만 유지.
 * 캘린더 "오늘"보다 타임존 혼선이 적다.
 */
function filterItemsRollingWindow(items, now, windowHours) {
  const ms = windowHours * 60 * 60 * 1000;
  const start = now.getTime() - ms;
  return items.filter((item) => {
    if (!item.publishedAt) return false;
    const t = new Date(item.publishedAt);
    if (Number.isNaN(t.getTime())) return false;
    return t.getTime() >= start && t.getTime() <= now.getTime();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientError(message) {
  if (!message) return false;
  return /HTTP 429|HTTP 503|HTTP 502|HTTP 504|timed out|aborted|fetch failed/i.test(message);
}

function buildRequestHeaders(sourceUrl) {
  return {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    Accept: "application/rss+xml, application/xml, text/xml, application/atom+xml, */*",
    "Accept-Language": "en-US,en;q=0.9,ko;q=0.8",
    Referer: sourceUrl,
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
  };
}

async function fetchTextWithTimeout(url) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: buildRequestHeaders(url),
      cache: "no-store",
      redirect: "follow",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchWithRetry(url) {
  let lastError = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      return await fetchTextWithTimeout(url);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("unknown error");
      if (attempt === MAX_RETRIES || !isTransientError(lastError.message)) {
        throw lastError;
      }
      const jitter = Math.floor(Math.random() * 200);
      const delay = RETRY_BASE_DELAY_MS * 2 ** attempt + jitter;
      await sleep(delay);
    }
  }
  throw lastError || new Error("fetch failed");
}

async function collectSource(source, options = {}) {
  const { maxItems = MAX_ITEMS_PER_SOURCE } = options;
  const xml = await fetchWithRetry(source.url);
  const items = parseFeedItems(xml, maxItems);
  if (!items.length) {
    return {
      ...source,
      ok: false,
      items: [],
      error: "No items parsed from feed",
    };
  }
  return {
    ...source,
    ok: true,
    items,
  };
}

async function collectEconomyNews(options = {}) {
  const { daily = false, timeWindow = false } = options;
  const sourceList = daily ? SOURCES_DAILY : SOURCES;
  const perSourceLimit = daily && timeWindow ? MAX_ITEMS_PER_SOURCE_DAILY : MAX_ITEMS_PER_SOURCE;
  const settled = await Promise.allSettled(
    sourceList.map((source) => collectSource(source, { maxItems: perSourceLimit }))
  );
  let results = settled.map((entry, idx) => {
    const source = sourceList[idx];
    if (entry.status === "fulfilled") {
      return entry.value;
    }
    return {
      ...source,
      ok: false,
      items: [],
      error: entry.reason instanceof Error ? entry.reason.message : "unknown error",
    };
  });
  if (timeWindow) {
    const now = new Date();
    results = results.map((r) => {
      if (!r.ok) return r;
      const recency = sortItemsByRecencyDesc(r.items);
      const filtered = filterItemsRollingWindow(recency, now, DAILY_ROLLING_HOURS);
      return {
        ...r,
        items: filtered.slice(0, MAX_ITEMS_PER_SOURCE),
        timeWindow: { kind: "rolling", hours: DAILY_ROLLING_HOURS },
      };
    });
  }
  const successCount = results.filter((r) => r.ok).length;
  const collectedAt = new Date().toISOString();
  const out = {
    collectedAt,
    totalSources: sourceList.length,
    successCount,
    failedCount: sourceList.length - successCount,
    results,
  };
  if (daily) {
    out.daily = true;
    out.timezone = DAILY_TIMEZONE;
    out.reportDate = new Intl.DateTimeFormat("en-CA", { timeZone: DAILY_TIMEZONE }).format(new Date());
  }
  if (timeWindow) {
    out.timeFilter = { mode: "rolling_24h", hours: DAILY_ROLLING_HOURS, reference: collectedAt };
  }
  return out;
}

function sourceStatusLabel(source) {
  if (!source.ok) return "Failed";
  return "OK";
}

function renderItemsHtml(items) {
  return items
    .map((item) => {
      const when = item.publishedAt ? ` (${escapeHtml(item.publishedAt)})` : "";
      const summary = item.summary ? `<div>${escapeHtml(item.summary)}</div>` : "";
      return `<li><a href="${escapeHtml(item.link)}" target="_blank" rel="noreferrer">${escapeHtml(item.title)}</a>${when}${summary}</li>`;
    })
    .join("");
}

function buildNewsLinksText(payload) {
  const lines = [];
  const seen = new Set();

  for (const source of payload.results) {
    if (!source.ok || !source.items.length) continue;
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

function buildAnalysisPromptWithLinks(payload) {
  const newsLinks = buildNewsLinksText(payload);
  const dailyPreamble =
    payload.daily && payload.timeFilter?.mode === "rolling_24h" && payload.collectedAt
      ? `[데일리 수집 전제]
이 링크 목록은 수집 기준시각(아래)으로부터 **과거 ${payload.timeFilter.hours}시간 이내**로 파싱된 pubDate(또는 published/updated)에 해당하는 항목만 남겼다. 달력 "오늘"이 아니라 롤링 윈도우이며, 타임존 혼선을 줄이기 위한 기준이다. pubDate가 없는 항목은 제외되었다. 2단계(본문 추출)에서는 Trafilatura 등으로 메타 발행일을 보강하는 것이 좋다.

[수집·분석 힌트] 아래는 데일리 브리핑: 최근 흐름, 수치·정책·시장 반응·지정학이 겹친 뉴스에 우선순위를 두고 분석해 달라.

[수집 기준시각(ISO)] ${payload.collectedAt}

`
      : "";
  return `${dailyPreamble}[역할 설정]
너는 글로벌 경제 전략 분석가이자 시장 데이터 전문가야. 제공되는 RSS 뉴스 원문 리스트를 바탕으로 현재 세계 경제의 흐름을 3단계 구조로 정밀 분석해줘.

[분석 가이드라인]
1. 국가별 요약: 각 국가의 핵심 현안을 예시 형식에 맞춰 정리할 것.
2. Top 5 심층 분석: 가장 파급력이 큰 뉴스를 선정해 현상, 원인, 전망을 깊이 있게 다룰 것.
3. 영향력 매트릭스: 개별 국가 내에서의 영향과 전 세계적 파급 효과를 비교 분석할 것.

[분석 요청 양식]
1. 국가별 정리
- [국가명]
  - 핵심 요약: (현재 해당 국가의 가장 큰 경제적 화두 1문장)
  - 세부 항목 1: (구체적 사건 및 데이터)
  - 세부 항목 2: (관련 정책 및 기업 동향)

2. 중요도 TOP 5 뉴스 심층 분석
1) [뉴스 제목]
  - 상황: 뉴스에서 다루는 구체적인 상황 기술
  - 분석: 이 사건이 발생한 경제적/지정학적 배경
  - 전망: 향후 시장이나 지표에 미칠 단기/장기적 변화

3. 국가별 | 세계적 영향 분석
- 에너지/공급망: 국가적 영향 vs 세계적 파급 효과
- 통화/금융 정책: 국가적 영향 vs 세계적 파급 효과
- 기술/산업(AI): 국가적 영향 vs 세계적 파급 효과
- 지정학/안보: 국가적 영향 vs 세계적 파급 효과

[입력할 RSS 뉴스 원문 데이터]
${newsLinks}`;
}

/**
 * /news/daily 전용: 구조·규격 한계와 롤링 24h, 2단계(본문/메타) 보강에 대한 정적 안내(시맨틱 마크업만, 별도 CSS 없음)
 */
function renderDailyIntroSection(payload) {
  const h = payload.timeFilter?.hours ?? DAILY_ROLLING_HOURS;
  const ref = escapeHtml(String(payload.collectedAt || ""));
}

function renderNewsPage(payload) {
  const copyText = buildAnalysisPromptWithLinks(payload);
  const copyTextJs = JSON.stringify(copyText);
  const h1 = payload.daily
    ? `데일리 글로벌 경제 RSS (최근 ${DAILY_ROLLING_HOURS}시간)`
    : "글로벌 경제 RSS 원문 리스트";
  const dailyInfo =
    payload.daily && payload.timeFilter
      ? `<p><strong>시간 필터</strong>: 수집 기준 <code>collectedAt</code> 기준, 과거 <strong>${escapeHtml(
          String(DAILY_ROLLING_HOURS)
        )}시간</strong> 이내(롤링). <code>pubDate</code> / <code>updated</code>로 판단. <strong>날짜 없는 항목은 제외</strong>.</p><p>미국(US) 소스(데일리): <strong>Yahoo Finance</strong> <a href="https://finance.yahoo.com/news/rss" target="_blank" rel="noreferrer">뉴스 RSS</a> (토픽 페이지는 공개 RSS가 제한적일 수 있음).</p><p>한국 캘린더 참고(리포트용): <code>${escapeHtml(
          DAILY_TIMEZONE
        )}</code> 날짜 = ${escapeHtml(String(payload.reportDate || ""))}</p>`
      : "";
  const introDoc = payload.daily ? renderDailyIntroSection(payload) : "";
  const sections = payload.results
    .map((source) => {
      const title = `<h2>[${escapeHtml(source.country)}] ${escapeHtml(source.media)} - ${sourceStatusLabel(source)} (${source.items.length})</h2>`;
      if (!source.ok) {
        return `${title}<p>수집 실패: ${escapeHtml(source.error || "unknown error")}</p>`;
      }
      if (!source.items.length) {
        return `${title}<p>표시할 기사가 없습니다.</p>`;
      }
      return `${title}<ul>${renderItemsHtml(source.items)}</ul>`;
    })
    .join("");

  return `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="utf-8" />
    <title>Global Economy RSS${payload.daily ? " Daily" : ""}</title>
  </head>
  <body>
    <h1>${h1}</h1>
    ${introDoc}
    <p>수집 시각: ${escapeHtml(payload.collectedAt)}</p>
    <p>소스 수: ${payload.totalSources}</p>
    <p>성공: ${payload.successCount} / 실패: ${payload.failedCount}</p>
    ${dailyInfo}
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

export { collectEconomyNews, renderNewsPage };
