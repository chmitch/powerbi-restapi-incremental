const HOUR = 60 * 60 * 1000;
const INITIAL_START = Date.parse("2026-11-25T00:00:00Z");
const YEAR_START = Date.parse("2026-01-01T00:00:00Z");
const YEAR_END = Date.parse("2027-01-01T00:00:00Z");
const ANNUAL_COUNT = 20000;
const PRESERVED_HOURS = 15 * 24;
const carriers = ["Cedar Freight", "Bluebird Logistics", "Prairie Transport"];
const origins = ["Chicago", "Atlanta", "Dallas", "Seattle"];
const destinations = ["Denver", "Boston", "Phoenix", "Portland"];

function makeShipment(reportDate, sequence, shipmentId) {
  const riskScore = (sequence * 17 + 13) % 101;
  return {
    shipment_id: shipmentId,
    report_date: reportDate,
    updated_at: new Date(reportDate.getTime() + 15 * 60 * 1000),
    carrier: carriers[sequence % carriers.length],
    origin: origins[sequence % origins.length],
    destination: destinations[sequence % destinations.length],
    status: riskScore >= 70 ? "Delayed" : "Delivered",
    risk_score: riskScore,
    distance_miles: 100 + (sequence * 37) % 1900,
    freight_cost_usd: Number((250 + (sequence * 19.75) % 4000).toFixed(2)),
  };
}

export function makeShipments(start, hours) {
  return Array.from({ length: hours }, (_, index) => {
    const reportDate = new Date(start + index * HOUR);
    const sequence = Math.floor((reportDate.getTime() - INITIAL_START) / HOUR);
    return makeShipment(reportDate, sequence, `DEMO-${String(sequence + 1).padStart(6, "0")}`);
  });
}

export function makeRangeShipments(start, end, count, batchId) {
  const dayCount = (end - start) / (24 * HOUR);
  const weights = Array.from({ length: dayCount }, (_, day) => (
    20 + (day * 37 + Math.floor(day / 7) * 11) % 71
  ));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const documents = [];
  let cumulativeWeight = 0;
  for (let day = 0; day < dayCount; day++) {
    cumulativeWeight += weights[day];
    const allocated = Math.floor(cumulativeWeight * count / totalWeight);
    const dailyCount = allocated - documents.length;
    for (let slot = 0; slot < dailyCount; slot++) {
      const index = documents.length;
      const milliseconds = dailyCount === 1 ? 12 * HOUR : Math.floor(slot * 23 * HOUR / (dailyCount - 1));
      documents.push(makeShipment(
        new Date(start + day * 24 * HOUR + milliseconds),
        index,
        `WEB-${batchId}-${String(index + 1).padStart(6, "0")}`,
      ));
    }
  }
  return documents;
}

export function makeAnnualShipments() {
  const additionalCount = ANNUAL_COUNT - PRESERVED_HOURS;
  const dayCount = (YEAR_END - YEAR_START) / (24 * HOUR);
  const weights = Array.from({ length: dayCount }, (_, day) => (
    20 + (day * 37 + Math.floor(day / 7) * 11) % 71
  ));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const additional = [];
  let cumulativeWeight = 0;
  for (let day = 0; day < dayCount; day++) {
    cumulativeWeight += weights[day];
    // Cumulative allocation varies daily volume while preserving the exact annual total.
    const allocated = Math.floor(cumulativeWeight * additionalCount / totalWeight);
    const dailyCount = allocated - additional.length;
    for (let slot = 0; slot < dailyCount; slot++) {
      const index = additional.length;
      const reportDate = new Date(YEAR_START + day * 24 * HOUR
        + Math.floor(slot * 23 * HOUR / (dailyCount - 1)));
      additional.push(makeShipment(
        reportDate,
        index + PRESERVED_HOURS,
        `ANNUAL-2026-${String(index + 1).padStart(6, "0")}`,
      ));
    }
  }
  // Keep the original demo shipments and their IDs when expanding an existing store.
  return [...makeShipments(INITIAL_START, PRESERVED_HOURS), ...additional];
}

export async function insertShipments(collection, documents) {
  const result = await collection.bulkWrite(documents.map((document) => ({
    updateOne: {
      filter: { shipment_id: document.shipment_id },
      update: { $setOnInsert: document },
      upsert: true,
    },
  })));
  return result.upsertedCount;
}

export async function ensureIndexes(collection) {
  await collection.createIndex({ shipment_id: 1 }, { unique: true });
  await collection.createIndex({ report_date: 1, shipment_id: 1 });
}

export async function initializeData(collection) {
  await ensureIndexes(collection);
  return insertShipments(collection, makeAnnualShipments());
}

export async function appendNextDay(collection) {
  const latest = await collection.findOne({}, { sort: { report_date: -1 } });
  const start = latest
    ? Date.parse(`${latest.report_date.toISOString().slice(0, 10)}T00:00:00Z`) + 24 * HOUR
    : INITIAL_START;
  return insertShipments(collection, makeShipments(start, 24));
}
