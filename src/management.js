import { InputError, parseDate } from "./dates.js";
import { insertShipments, makeRangeShipments } from "./fixtures.js";

function inputError(message, statusCode = 400) {
  const error = new InputError(message);
  error.statusCode = statusCode;
  return error;
}

export async function readJsonBody(request) {
  if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw inputError("Content-Type must be application/json.", 415);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes <= 4096) chunks.push(chunk);
  }
  if (bytes > 4096) throw inputError("Request body must not exceed 4 KB.", 413);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw inputError("Request body must be valid JSON.");
  }
}

function validateGeneration(input, currentDay) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw inputError("A JSON object is required.");
  }
  const allowed = currentDay ? ["count", "request_id"] : ["start_date", "end_date", "count", "request_id"];
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw inputError(`Only ${allowed.join(", ")} are supported.`);
  }
  let start;
  let end;
  if (!currentDay) {
    for (const key of ["start_date", "end_date"]) {
      if (typeof input[key] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input[key])) {
        throw inputError(`${key} must be a YYYY-MM-DD date.`);
      }
    }
    start = parseDate(input.start_date, "start_date");
    end = parseDate(input.end_date, "end_date");
    const days = (end - start) / 86400000;
    if (days < 1 || days > 3660) {
      throw inputError("The range must cover between 1 and 3,660 UTC days; end_date is exclusive.");
    }
  }
  if (!Number.isSafeInteger(input.count) || input.count < 1 || input.count > 100000) {
    throw inputError("count must be a whole number between 1 and 100,000.");
  }
  if (typeof input.request_id !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.request_id)) {
    throw inputError("request_id must be a UUID v4.");
  }
  return { start, end };
}

export async function getSummary(collection) {
  const [summary] = await collection.aggregate([
    {
      $group: {
        _id: null,
        documents: { $sum: 1 },
        earliest: { $min: "$report_date" },
        latest: { $max: "$report_date" },
      },
    },
    { $project: { _id: 0 } },
  ]).toArray();
  return summary || { documents: 0, earliest: null, latest: null };
}

export async function clearDemoData(db, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
      || input.confirmation !== "CLEAR"
      || Object.keys(input).some((key) => key !== "confirmation")) {
    throw inputError('To delete all demo records, send confirmation: "CLEAR".');
  }
  const collection = db.collection("risk_reports");
  const result = await collection.deleteMany({});
  await db.collection("generation_batches").deleteMany({});
  return { deleted: result.deletedCount, summary: await getSummary(collection) };
}

async function generate(db, input, currentDay) {
  const range = validateGeneration(input, currentDay);
  const requestId = input.request_id.toLowerCase();
  const batches = db.collection("generation_batches");
  const batch = {
    mode: currentDay ? "today" : "range",
    ...(!currentDay ? { start_date: input.start_date, end_date: input.end_date } : {}),
    count: input.count,
  };
  await batches.updateOne(
    { _id: requestId },
    { $setOnInsert: { ...batch, created_at: new Date() } },
    { upsert: true },
  );
  const previous = await batches.findOne({ _id: requestId });
  if (Object.keys(batch).some((key) => batch[key] !== previous[key])) {
    throw inputError("This request_id was already used with different generation settings.", 409);
  }
  const collection = db.collection("risk_reports");
  const timestamp = previous.created_at.getTime();
  const start = currentDay ? Date.parse(`${previous.created_at.toISOString().slice(0, 10)}T00:00:00Z`) : range.start.getTime();
  const end = currentDay ? start + 86400000 : range.end.getTime();
  const records = makeRangeShipments(start, end, input.count, requestId);
  if (currentDay) {
    for (const record of records) {
      record.report_date = new Date(timestamp);
      record.updated_at = new Date(timestamp);
    }
  }
  const inserted = await insertShipments(collection, records);
  return {
    ...batch,
    inserted,
    requested: input.count,
    start_date: new Date(start).toISOString(),
    end_date: new Date(end).toISOString(),
    summary: await getSummary(collection),
  };
}

export const generateRange = (db, input) => generate(db, input, false);
export const generateToday = (db, input) => generate(db, input, true);
