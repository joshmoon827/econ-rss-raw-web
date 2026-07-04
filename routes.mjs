import { corsHeaders } from "./lib/common.mjs";
import { collectEconomyNews, renderNewsPage } from "./lib/rss.mjs";
import { fetchNewsPayload, renderV2Page, isNewsApiConfigured } from "./lib/newsapi.mjs";

/**
 * GET 요청의 pathname·search에 따라 RSS(v1) / NewsAPI(v2) 를 같은 프로세스에서 분기.
 */
export function handleRequest(req, res) {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }

  if (url.pathname === "/api/health" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
    res.end(
      JSON.stringify({
        ok: true,
        service: "econ-rss-raw-web",
        newsapi: { configured: isNewsApiConfigured(), sdk: "newsapi" },
      })
    );
    return;
  }

  if (url.pathname === "/api/news" && req.method === "GET") {
    collectEconomyNews()
      .then((payload) => {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
        res.end(JSON.stringify(payload));
      })
      .catch((error) => {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : "unknown error" }));
      });
    return;
  }

  if (url.pathname === "/api/news/daily" && req.method === "GET") {
    collectEconomyNews({ daily: true, timeWindow: true })
      .then((payload) => {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
        res.end(JSON.stringify(payload));
      })
      .catch((error) => {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : "unknown error" }));
      });
    return;
  }

  if (url.pathname === "/news" && req.method === "GET") {
    collectEconomyNews()
      .then((payload) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...corsHeaders() });
        res.end(renderNewsPage(payload));
      })
      .catch((error) => {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", ...corsHeaders() });
        res.end(`Failed to render /news: ${error instanceof Error ? error.message : "unknown error"}`);
      });
    return;
  }

  if (url.pathname === "/news/daily" && req.method === "GET") {
    collectEconomyNews({ daily: true, timeWindow: true })
      .then((payload) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...corsHeaders() });
        res.end(renderNewsPage(payload));
      })
      .catch((error) => {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", ...corsHeaders() });
        res.end(`Failed to render /news/daily: ${error instanceof Error ? error.message : "unknown error"}`);
      });
    return;
  }

  if (url.pathname === "/api/v2/news" && req.method === "GET") {
    if (!isNewsApiConfigured()) {
      res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
      res.end(
        JSON.stringify({ error: "NEWSAPI_KEY is not set. Set NEWSAPI_KEY in the environment for NewsAPI routes." })
      );
      return;
    }
    fetchNewsPayload(url.searchParams)
      .then((payload) => {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
        res.end(JSON.stringify(payload));
      })
      .catch((error) => {
        res.writeHead(502, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : "unknown error" }));
      });
    return;
  }

  if (url.pathname === "/news/v2" && req.method === "GET") {
    if (!isNewsApiConfigured()) {
      res.writeHead(503, { "Content-Type": "text/html; charset=utf-8", ...corsHeaders() });
      res.end(
        `<!doctype html><html lang="ko"><head><meta charset="utf-8"/><title>v2</title></head><body><p>NEWSAPI_KEY 환경 변수를 설정한 뒤 <code>/news/v2</code>·<code>/api/v2/news</code>를 사용하세요.</p></body></html>`
      );
      return;
    }
    fetchNewsPayload(url.searchParams)
      .then((payload) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...corsHeaders() });
        res.end(renderV2Page(payload));
      })
      .catch((error) => {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8", ...corsHeaders() });
        res.end(String(error instanceof Error ? error.message : error));
      });
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
  res.end(JSON.stringify({ error: "Not found" }));
}
