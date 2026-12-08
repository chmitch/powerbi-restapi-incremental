import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createApi } from "./api.js";
import { openDatabase } from "./database.js";
import { ensureIndexes, initializeData } from "./fixtures.js";

async function loadToken(environmentName, fileName) {
  if (process.env[environmentName]) return process.env[environmentName];
  await mkdir(resolve(".data"), { recursive: true });
  const path = resolve(".data", fileName);
  try {
    await writeFile(path, randomBytes(32).toString("hex"), { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  return (await readFile(path, "utf8")).trim();
}

let database;
try {
  const token = await loadToken("API_TOKEN", "api-token.txt");
  const adminToken = await loadToken("ADMIN_TOKEN", "admin-token.txt");
  database = await openDatabase();
  const collection = database.db.collection("risk_reports");
  await ensureIndexes(collection);
  const inserted = process.env.SEED_ON_START === "true" ? await initializeData(collection) : 0;
  const server = createApi({ db: database.db, token, adminToken });
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 3100);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  console.log(`API ready at http://${host}:${server.address().port}`);
  console.log(`Seeded ${inserted} new records. Collection contains ${await collection.countDocuments()} records.`);
  console.log(`Management page: http://${host}:${server.address().port}/manage`);
  console.log(process.env.API_TOKEN
    ? "Authentication: Bearer token from API_TOKEN."
    : "Authentication: Bearer token stored in .data\\api-token.txt.");
  console.log(process.env.ADMIN_TOKEN
    ? "Management authentication: Bearer token from ADMIN_TOKEN."
    : "Management token stored in .data\\admin-token.txt.");

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    server.closeIdleConnections();
    await new Promise((resolve) => server.close(resolve));
    await database.close();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch (error) {
  console.error("Startup failed:", error.message);
  if (database) await database.close();
  process.exitCode = 1;
}
