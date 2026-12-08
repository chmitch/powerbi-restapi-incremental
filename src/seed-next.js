import { MongoClient } from "mongodb";
import { appendNextDay } from "./fixtures.js";

const client = new MongoClient(
  process.env.MONGODB_URI || "mongodb://127.0.0.1:27018",
  { serverSelectionTimeoutMS: 5000 },
);
try {
  await client.connect();
  const collection = client.db(process.env.MONGODB_DATABASE || "incremental_refresh_demo")
    .collection("risk_reports");
  const inserted = await appendNextDay(collection);
  console.log(`Added ${inserted} records for the next UTC day. Existing records were not changed.`);
} catch (error) {
  console.error("Unable to append data. Start the API first.", error.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
