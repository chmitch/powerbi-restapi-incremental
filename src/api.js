import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { buildDateFilter, InputError } from "./dates.js";
import { clearDemoData, generateRange, generateToday, getSummary, readJsonBody } from "./management.js";

const assets = new Map(await Promise.all([
  ["/manage", "index.html", "text/html; charset=utf-8"],
  ["/manage.js", "manage.js", "text/javascript; charset=utf-8"],
  ["/manage.css", "manage.css", "text/css; charset=utf-8"],
].map(async ([route, file, contentType]) => [
  route, { body: await readFile(new URL(`../public/${file}`, import.meta.url)), contentType },
])));

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(value));
}

function authorized(header, token) {
  const actual = Buffer.from(header || "");
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createApi({ db, token, adminToken, logger = console }) {
  if (!token) throw new Error("An API token is required.");
  if (adminToken && adminToken === token) throw new Error("ADMIN_TOKEN must differ from API_TOKEN.");
  const collection = db.collection("risk_reports");
  let mutating = false;
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      const asset = assets.get(url.pathname === "/" ? "/manage" : url.pathname);
      const managementRoute = ["/api/manage/summary", "/api/manage/generate", "/api/manage/add-today", "/api/manage/clear"].includes(url.pathname);
      if (!asset && !managementRoute && !["/health", "/api/reports/power-bi/risk"].includes(url.pathname)) {
        sendJson(response, 404, { error: "Not found." });
        return;
      }
      const method = managementRoute && url.pathname !== "/api/manage/summary" ? "POST" : "GET";
      if (request.method !== method) {
        sendJson(response, 405, { error: `Only ${method} is supported.` }, { Allow: method });
        return;
      }
      if (asset) {
        response.writeHead(200, {
          "Content-Type": asset.contentType,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        });
        response.end(asset.body);
        return;
      }
      if (url.pathname === "/health") {
        await db.command({ ping: 1 });
        sendJson(response, 200, { status: "ok" });
        return;
      }
      if (managementRoute) {
        if (!adminToken || !authorized(request.headers.authorization, adminToken)) {
          sendJson(response, 401, { error: "A valid management Bearer token is required." }, {
            "WWW-Authenticate": "Bearer",
          });
          return;
        }
        if (url.pathname === "/api/manage/summary") {
          sendJson(response, 200, await getSummary(collection));
          return;
        }
        if (mutating) {
          sendJson(response, 409, { error: "Another database change is running. Retry shortly." });
          return;
        }
        mutating = true;
        try {
          const action = url.pathname === "/api/manage/clear"
            ? clearDemoData
            : url.pathname === "/api/manage/add-today" ? generateToday : generateRange;
          const result = await action(db, await readJsonBody(request));
          logger.info(JSON.stringify(url.pathname === "/api/manage/clear" ? {
            event: "clear-demo-data", deleted: result.deleted,
          } : {
            event: "generate-records", start_date: result.start_date,
            end_date: result.end_date, inserted: result.inserted,
          }));
          sendJson(response, 200, result);
        } finally {
          mutating = false;
        }
        return;
      }
      if (!authorized(request.headers.authorization, token)) {
        sendJson(response, 401, { error: "A valid Bearer token is required." }, {
          "WWW-Authenticate": "Bearer",
        });
        return;
      }
      const filter = buildDateFilter(url.searchParams);
      const records = await collection.find(filter, { projection: { _id: 0 } })
        .sort({ report_date: 1, shipment_id: 1 }).toArray();
      logger.info(JSON.stringify({
        event: "risk-report",
        start_date: url.searchParams.get("start_date"),
        end_date: url.searchParams.get("end_date"),
        rows: records.length,
      }));
      sendJson(response, 200, records);
    } catch (error) {
      if (error instanceof InputError) {
        sendJson(response, error.statusCode || 400, { error: error.message });
      } else {
        logger.error("Request failed:", error.message);
        sendJson(response, 500, { error: "Unable to complete the request." });
      }
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  return server;
}
