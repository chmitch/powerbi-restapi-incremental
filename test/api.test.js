import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { createApi } from "../src/api.js";
import {
  appendNextDay, ensureIndexes, initializeData, insertShipments, makeShipments,
} from "../src/fixtures.js";

let mongo;
let client;
let server;
let base;
let collection;
let managementServer;
let managementBase;
let managementCollection;
const token = "test-only-token";
const adminToken = "test-only-management-token";

before(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
  client = new MongoClient(mongo.getUri());
  await client.connect();
  const db = client.db("api_test");
  collection = db.collection("risk_reports");
  await ensureIndexes(collection);
  await insertShipments(collection, makeShipments(Date.parse("2026-11-25T00:00:00Z"), 336));
  server = createApi({ db, token, logger: { info() {}, error() {} } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const managementDb = client.db("management_test");
  managementCollection = managementDb.collection("risk_reports");
  await ensureIndexes(managementCollection);
  managementServer = createApi({ db: managementDb, token, adminToken, logger: { info() {}, error() {} } });
  await new Promise((resolve) => managementServer.listen(0, "127.0.0.1", resolve));
  managementBase = `http://127.0.0.1:${managementServer.address().port}`;
});

after(async () => {
  if (server) {
    server.closeIdleConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  if (managementServer) {
    managementServer.closeIdleConnections();
    await new Promise((resolve) => managementServer.close(resolve));
  }
  if (client) await client.close();
  if (mongo) await mongo.stop();
});

async function manage(path, body, credential = adminToken) {
  return fetch(`${managementBase}/api/manage/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${credential}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function get(query = "", authenticated = true) {
  return fetch(`${base}/api/reports/power-bi/risk${query}`, {
    headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
  });
}

test("requires Bearer authentication but exposes a database health check", async () => {
  assert.equal((await get("", false)).status, 401);
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.equal((await fetch(`${base}/api/reports/power-bi/risk`, {
    headers: { Authorization: "Bearer wrong-token" },
  })).status, 401);
});

test("returns flat JSON and seeds idempotently", async () => {
  assert.equal(await insertShipments(
    collection, makeShipments(Date.parse("2026-11-25T00:00:00Z"), 336),
  ), 0);
  const response = await get();
  assert.equal(response.status, 200);
  const rows = await response.json();
  assert.equal(rows.length, 336);
  assert.equal(rows[0].report_date, "2026-11-25T00:00:00.000Z");
  assert.equal(rows.at(-1).report_date, "2026-12-08T23:00:00.000Z");
  for (const row of rows) {
    assert.ok(!("_id" in row));
    assert.ok(Object.values(row).every((value) => value === null || typeof value !== "object"));
  }
});

test("adjacent UTC date-only partitions have no duplicates or gaps", async () => {
  const first = await (await get("?start_date=2026-12-01&end_date=2026-12-02")).json();
  const second = await (await get("?start_date=2026-12-02&end_date=2026-12-03")).json();
  const combined = await (await get("?start_date=2026-12-01&end_date=2026-12-03")).json();
  assert.equal(first.length, 24);
  assert.equal(second.length, 24);
  assert.deepEqual([...first, ...second], combined);
  assert.equal(new Set(combined.map((row) => row.shipment_id)).size, 48);
});

test("applies sub-day timestamps, milliseconds, and explicit UTC offsets", async () => {
  const utc = await (await get("?start_date=2026-12-01T01:00:00Z&end_date=2026-12-01T03:00:00Z")).json();
  assert.equal(utc.length, 2);
  const offset = new URLSearchParams({
    start_date: "2026-11-30T20:00:00-05:00",
    end_date: "2026-11-30T22:00:00-05:00",
  });
  assert.deepEqual(await (await get(`?${offset}`)).json(), utc);
  const positive = new URLSearchParams({
    start_date: "2026-12-01T03:00:00+02:00",
    end_date: "2026-12-01T05:00:00+02:00",
  });
  assert.deepEqual(await (await get(`?${positive}`)).json(), utc);
  const fractional = await (await get("?start_date=2026-12-01T01:00:00.001Z&end_date=2026-12-01T03:00:00Z")).json();
  assert.equal(fractional.length, 1);
  assert.equal(fractional[0].report_date, "2026-12-01T02:00:00.000Z");
});

test("supports either optional bound and empty results", async () => {
  assert.equal((await (await get("?start_date=2026-12-08")).json()).length, 24);
  assert.equal((await (await get("?end_date=2026-11-26")).json()).length, 24);
  assert.deepEqual(await (await get("?start_date=2027-01-01")).json(), []);
});

test("rejects malformed, ambiguous, reversed, repeated, and unsupported filters", async () => {
  for (const query of [
    "?start_date=",
    "?start_date=2026-02-30",
    "?start_date=2026-12-01T00:00:00",
    "?start_date=2026-12-01T24:00:00Z",
    "?start_date=2026-12-01T00:60:00Z",
    "?start_date=2026-12-01T00:00:00%2B24:00",
    "?start_date=2026-12-02&end_date=2026-12-01",
    "?start_date=2026-12-01&end_date=2026-12-01",
    "?start_date=2026-12-01&start_date=2026-12-02",
    "?startDate=2026-12-01",
    "?start_date[$gte]=2026-12-01",
  ]) {
    const response = await get(query);
    assert.equal(response.status, 400, query);
    assert.equal(typeof (await response.json()).error, "string");
  }
});

test("uses a MongoDB date index for selective range queries", async () => {
  const plan = await collection.find({
    report_date: {
      $gte: new Date("2026-12-01T00:00:00Z"),
      $lt: new Date("2026-12-02T00:00:00Z"),
    },
  }).sort({ report_date: 1, shipment_id: 1 }).explain("executionStats");
  assert.equal(plan.executionStats.nReturned, 24);
  assert.equal(plan.executionStats.totalDocsExamined, 24);
  assert.ok(JSON.stringify(plan.queryPlanner.winningPlan).includes("IXSCAN"));
});

test("returns 404 for unknown paths and 405 for unsupported methods", async () => {
  assert.equal((await fetch(`${base}/missing`)).status, 404);
  const response = await fetch(`${base}/api/reports/power-bi/risk`, { method: "POST" });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
});

test("appends a new day without changing historic partition results", async () => {
  const query = "?start_date=2026-12-01&end_date=2026-12-02";
  const before = await (await get(query)).json();
  assert.equal(await appendNextDay(collection), 24);
  const rows = await (await get("?start_date=2026-12-09&end_date=2026-12-10")).json();
  assert.equal(rows.length, 24);
  assert.equal(rows[0].report_date, "2026-12-09T00:00:00.000Z");
  assert.deepEqual(await (await get(query)).json(), before);
});

test("expands the original 360 shipments to an idempotent full-year dataset", async () => {
  const db = client.db("annual_seed_test");
  const annual = db.collection("risk_reports");
  await insertShipments(annual, makeShipments(Date.parse("2026-11-25T00:00:00Z"), 360));
  await annual.updateOne({ shipment_id: "DEMO-000001" }, { $set: { carrier: "Preserved carrier" } });
  const originals = await annual.find().sort({ shipment_id: 1 }).toArray();
  assert.equal(await initializeData(annual), 19640);
  assert.equal(await annual.countDocuments(), 20000);
  assert.deepEqual(
    await annual.find({ shipment_id: /^DEMO-/ }).sort({ shipment_id: 1 }).toArray(),
    originals,
  );
  assert.equal(await initializeData(annual), 0);
  assert.equal(await annual.countDocuments(), 20000);

  const annualServer = createApi({ db, token, logger: { info() {}, error() {} } });
  await new Promise((resolve) => annualServer.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${annualServer.address().port}/api/reports/power-bi/risk`;
    const headers = { Authorization: `Bearer ${token}` };
    const rows = await (await fetch(
      `${url}?start_date=2026-01-01&end_date=2027-01-01`, { headers },
    )).json();
    assert.equal(rows.length, 20000);
    assert.equal(rows[0].report_date, "2026-01-01T00:00:00.000Z");
    assert.equal(rows.at(-1).report_date, "2026-12-31T23:00:00.000Z");
    assert.equal(new Set(rows.map((row) => row.shipment_id)).size, 20000);
    assert.equal(new Set(rows.map((row) => row.report_date.slice(0, 10))).size, 365);
    const dailyCounts = new Map();
    for (const row of rows) {
      const day = row.report_date.slice(0, 10);
      dailyCounts.set(day, (dailyCounts.get(day) || 0) + 1);
    }
    const volumes = [...dailyCounts.values()];
    assert.ok(new Set(volumes).size >= 20, "Daily volumes should vary substantially.");
    assert.ok(Math.max(...volumes) > 2 * Math.min(...volumes));

    const partitionRows = [];
    for (let month = 1; month <= 12; month++) {
      const start = `2026-${String(month).padStart(2, "0")}-01`;
      const end = month === 12 ? "2027-01-01" : `2026-${String(month + 1).padStart(2, "0")}-01`;
      const partition = await (await fetch(
        `${url}?start_date=${start}&end_date=${end}`, { headers },
      )).json();
      assert.ok(partition.length > 0);
      assert.ok(partition.every((row) => row.report_date >= start && row.report_date < end));
      partitionRows.push(...partition);
    }
    assert.deepEqual(partitionRows, rows);

    assert.equal(await appendNextDay(annual), 24);
    const next = await (await fetch(
      `${url}?start_date=2027-01-01&end_date=2027-01-02`, { headers },
    )).json();
    assert.equal(next.length, 24);
    assert.equal(await annual.countDocuments(), 20024);
  } finally {
    annualServer.closeIdleConnections();
    await new Promise((resolve) => annualServer.close(resolve));
  }
});

test("serves the management page without exposing database data or tokens", async () => {
  const page = await fetch(`${managementBase}/manage`);
  assert.equal(page.status, 200);
  assert.ok(page.headers.get("content-security-policy").includes("frame-ancestors 'none'"));
  const html = await page.text();
  assert.ok(html.includes('id="generate-form"'));
  assert.ok(html.includes('id="today-form"'));
  assert.ok(!html.includes(adminToken));
  for (const path of ["/", "/manage.js", "/manage.css"]) {
    assert.equal((await fetch(`${managementBase}${path}`)).status, 200);
  }
});

test("management requires its own token and reports an empty store correctly", async () => {
  assert.equal((await manage("summary", undefined, token)).status, 401);
  assert.equal((await fetch(`${managementBase}/api/manage/summary`)).status, 401);
  assert.equal((await manage("generate", {}, token)).status, 401);
  assert.equal((await manage("add-today", {}, token)).status, 401);
  assert.deepEqual(await (await manage("summary")).json(), {
    documents: 0, earliest: null, latest: null,
  });
  assert.deepEqual(await (await fetch(`${managementBase}/api/reports/power-bi/risk`, {
    headers: { Authorization: `Bearer ${token}` },
  })).json(), []);
});

test("management generates exactly the requested count with variable daily volumes", async () => {
  const input = {
    start_date: "2024-01-01",
    end_date: "2025-01-01",
    count: 20000,
    request_id: randomUUID(),
  };
  const response = await manage("generate", input);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.inserted, 20000);
  assert.equal(result.summary.documents, 20000);
  assert.equal(result.summary.earliest, "2024-01-01T00:00:00.000Z");
  assert.equal(result.summary.latest, "2024-12-31T23:00:00.000Z");
  const rows = await managementCollection.find().toArray();
  const daily = new Map();
  for (const row of rows) {
    const day = row.report_date.toISOString().slice(0, 10);
    daily.set(day, (daily.get(day) || 0) + 1);
    assert.ok(row.report_date >= new Date(input.start_date));
    assert.ok(row.report_date < new Date(input.end_date));
  }
  assert.equal(daily.size, 366);
  assert.ok(new Set(daily.values()).size > 20);
  assert.equal((await (await manage("generate", input)).json()).inserted, 0);
  assert.equal(await managementCollection.countDocuments(), 20000);
  assert.equal((await manage("generate", { ...input, count: 1 })).status, 409);

  const appended = await (await manage("generate", { ...input, request_id: randomUUID(), count: 1 })).json();
  assert.equal(appended.inserted, 1);
  assert.equal(appended.summary.documents, 20001);
  assert.equal(await managementCollection.countDocuments({
    report_date: { $gte: new Date("2024-01-01"), $lt: new Date("2025-01-01") },
  }), 20001);
});

test("management rejects invalid inputs before writing any generation data", async () => {
  const valid = {
    start_date: "2026-01-01", end_date: "2027-01-01", count: 100, request_id: randomUUID(),
  };
  const count = await managementCollection.countDocuments();
  for (const body of [
    null,
    [],
    { ...valid, start_date: "2026-02-30" },
    { ...valid, start_date: "2026-01-01T00:00:00Z" },
    { ...valid, end_date: valid.start_date },
    { ...valid, end_date: "2025-12-31" },
    { ...valid, end_date: "2040-01-01" },
    { ...valid, count: 0 },
    { ...valid, count: 100001 },
    { ...valid, count: 1.5 },
    { ...valid, count: "100" },
    { ...valid, request_id: "../bad-id" },
    { ...valid, unsupported: true },
  ]) {
    assert.equal((await manage("generate", body)).status, 400, JSON.stringify(body));
  }
  for (const body of [
    { count: 0, request_id: randomUUID() },
    { count: 100001, request_id: randomUUID() },
    { count: 100, request_id: randomUUID(), start_date: "2026-12-08" },
  ]) {
    assert.equal((await manage("add-today", body)).status, 400);
  }
  const headers = { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" };
  assert.equal((await fetch(`${managementBase}/api/manage/generate`, {
    method: "POST", headers, body: "{invalid",
  })).status, 400);
  assert.equal((await fetch(`${managementBase}/api/manage/generate`, {
    method: "POST", headers, body: JSON.stringify({ padding: "x".repeat(4096) }),
  })).status, 413);
  assert.equal((await fetch(`${managementBase}/api/manage/generate`, {
    method: "POST", headers: { Authorization: `Bearer ${adminToken}` }, body: "{}",
  })).status, 415);
  assert.equal((await fetch(`${managementBase}/api/manage/add-today`)).status, 405);
  assert.equal(await managementCollection.countDocuments(), count);
});

test("adding records today makes new rows visible through a current-day reporting request", async () => {
  const historicalBefore = await managementCollection.countDocuments({
    report_date: { $gte: new Date("2024-01-01"), $lt: new Date("2025-01-01") },
  });
  const input = { count: 100, request_id: randomUUID() };
  const before = Date.now();
  const response = await manage("add-today", input);
  const after = Date.now();
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.inserted, 100);
  const records = await managementCollection.find({
    shipment_id: { $regex: `^WEB-${input.request_id}-` },
  }).toArray();
  assert.equal(records.length, 100);
  for (const record of records) {
    assert.ok(record.report_date.getTime() >= before && record.report_date.getTime() <= after);
    assert.equal(record.report_date.getTime(), record.updated_at.getTime());
  }
  const query = new URLSearchParams({ start_date: result.start_date, end_date: result.end_date });
  const report = await fetch(`${managementBase}/api/reports/power-bi/risk?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const rows = await report.json();
  assert.ok(records.every((record) => rows.some((row) => row.shipment_id === record.shipment_id)));
  assert.equal((await (await manage("add-today", input)).json()).inserted, 0);
  const next = await (await manage("add-today", { ...input, request_id: randomUUID() })).json();
  assert.equal(next.inserted, 100);
  assert.equal(next.summary.documents, result.summary.documents + 100);
  assert.equal(await managementCollection.countDocuments({
    report_date: { $gte: new Date("2024-01-01"), $lt: new Date("2025-01-01") },
  }), historicalBefore);
});

test("clearing requires explicit management confirmation and allows repopulation", async () => {
  const batches = client.db("management_test").collection("generation_batches");
  const unrelated = client.db("management_test").collection("unrelated");
  await unrelated.insertOne({ _id: "preserve", value: "Not demo data" });
  const before = await managementCollection.countDocuments();
  const indexes = await managementCollection.indexes();
  assert.ok(before > 0);
  assert.ok(await batches.countDocuments() > 0);
  assert.equal((await manage("clear", { confirmation: "CLEAR" }, token)).status, 401);
  assert.equal((await fetch(`${managementBase}/api/manage/clear`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "CLEAR" }),
  })).status, 401);
  assert.equal((await fetch(`${managementBase}/api/manage/clear`)).status, 405);
  for (const body of [null, [], {}, { confirmation: "clear" }, { confirmation: true }, {
    confirmation: "CLEAR", collection: "unrelated",
  }]) {
    assert.equal((await manage("clear", body)).status, 400, JSON.stringify(body));
  }
  assert.equal(await managementCollection.countDocuments(), before);
  const result = await (await manage("clear", { confirmation: "CLEAR" })).json();
  assert.equal(result.deleted, before);
  assert.deepEqual(result.summary, { documents: 0, earliest: null, latest: null });
  assert.equal(await batches.countDocuments(), 0);
  assert.deepEqual(await managementCollection.indexes(), indexes);
  assert.equal((await unrelated.findOne({ _id: "preserve" })).value, "Not demo data");
  assert.deepEqual(await (await fetch(`${managementBase}/api/reports/power-bi/risk`, {
    headers: { Authorization: `Bearer ${token}` },
  })).json(), []);
  assert.equal((await (await manage("clear", { confirmation: "CLEAR" })).json()).deleted, 0);
  const populated = await (await manage("generate", {
    start_date: "2026-01-01", end_date: "2027-01-01", count: 50, request_id: randomUUID(),
  })).json();
  assert.equal(populated.inserted, 50);
  assert.equal(populated.summary.documents, 50);
  const addedToday = await (await manage("add-today", {
    count: 5, request_id: randomUUID(),
  })).json();
  assert.equal(addedToday.summary.documents, 55);
});

test("clearing and generation cannot run concurrently", async () => {
  const before = await managementCollection.countDocuments();
  const pendingWrite = httpRequest(`${managementBase}/api/manage/generate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
  });
  const completed = new Promise((resolve, reject) => {
    pendingWrite.on("response", (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    pendingWrite.on("error", reject);
  });
  pendingWrite.write("{");
  try {
    let response;
    for (let attempt = 0; attempt < 20; attempt++) {
      response = await manage("clear", {});
      if (response.status === 409) break;
      assert.equal(response.status, 400);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(response.status, 409);
    assert.equal((await manage("clear", { confirmation: "CLEAR" })).status, 409);
    assert.equal((await manage("add-today", { count: 5, request_id: randomUUID() })).status, 409);
    assert.equal(await managementCollection.countDocuments(), before);
  } finally {
    pendingWrite.end();
    assert.equal(await completed, 400);
  }
});

for (const seedSetting of [undefined, "false"]) {
test(`the actual server starts empty with SEED_ON_START ${seedSetting ?? "unset (default)"}`, async () => {
  const databaseName = `empty_startup_test_${seedSetting ?? "default"}`;
  const env = {
    ...process.env,
    MONGODB_URI: mongo.getUri(),
    MONGODB_DATABASE: databaseName,
    API_TOKEN: token,
    ADMIN_TOKEN: adminToken,
    HOST: "127.0.0.1",
    PORT: "0",
  };
  delete env.SEED_ON_START;
  if (seedSetting !== undefined) env.SEED_ON_START = seedSetting;
  const app = spawn(process.execPath, ["src/server.js"], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let errors = "";
  app.stdout.on("data", (chunk) => { output += chunk; });
  app.stderr.on("data", (chunk) => { errors += chunk; });
  try {
    let address;
    for (let attempt = 0; attempt < 100; attempt++) {
      address = /API ready at (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
      if (address) break;
      if (app.exitCode !== null) throw new Error(errors || "Server exited before becoming ready.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(address, errors || "Server did not start.");
    const summary = await (await fetch(`${address}/api/manage/summary`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })).json();
    assert.deepEqual(summary, { documents: 0, earliest: null, latest: null });
    assert.ok((await client.db(databaseName).collection("risk_reports").indexes())
      .some((index) => index.key.report_date === 1));
  } finally {
    if (app.exitCode === null) {
      const exited = once(app, "exit");
      app.kill("SIGTERM");
      await exited;
    }
  }
});
}
