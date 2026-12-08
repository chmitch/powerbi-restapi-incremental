import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server-core";

export async function openDatabase() {
  let managed;
  let client;
  try {
    let uri = process.env.MONGODB_URI;
    if (!uri) {
      const dbPath = resolve(".data", "mongo");
      await mkdir(dbPath, { recursive: true });
      managed = new MongoMemoryServer({
        instance: {
          dbPath,
          port: 27018,
          ip: "127.0.0.1",
          storageEngine: "wiredTiger",
          launchTimeout: 60000,
        },
      });
      // Do not silently select another port: the seed command uses this same URI.
      await managed.start(true);
      uri = managed.getUri();
    }
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 60000 });
    await client.connect();
    const db = client.db(process.env.MONGODB_DATABASE || "incremental_refresh_demo");
    return {
      db,
      async close() {
        try {
          await client.close();
        } finally {
          if (managed) await managed.stop({ doCleanup: false });
        }
      },
    };
  } catch (error) {
    if (client) await client.close();
    if (managed) await managed.stop({ doCleanup: false });
    throw error;
  }
}
