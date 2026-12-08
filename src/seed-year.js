import { MongoClient } from "mongodb";
import { initializeData } from "./fixtures.js";

const client = new MongoClient(
  process.env.MONGODB_URI || "mongodb://127.0.0.1:27018",
  { serverSelectionTimeoutMS: 5000 },
);
try {
  await client.connect();
  const collection = client.db(process.env.MONGODB_DATABASE || "incremental_refresh_demo")
    .collection("risk_reports");
  const inserted = await initializeData(collection);
  console.log(`Added ${inserted} annual fixture records. Existing records were not changed.`);
  console.log(`Collection now contains ${await collection.countDocuments()} documents.`);
} catch (error) {
  console.error("Unable to seed the year. Start the API first.", error.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
