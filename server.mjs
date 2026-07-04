import http from "http";
import { handleRequest } from "./routes.mjs";

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT) || 8790;

const server = http.createServer(handleRequest);

server.listen(PORT, HOST, () => {
  console.log(`econ-rss-raw-web: http://${HOST}:${PORT}`);
  console.log("  GET /api/health  (RSS + NewsAPI 설정)");
  console.log("  GET /api/news, /api/news/daily, /news, /news/daily  (RSS)");
  console.log("  GET /api/v2/news, /news/v2  (NewsAPI — NEWSAPI_KEY)");
});
