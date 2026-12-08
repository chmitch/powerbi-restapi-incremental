export class InputError extends Error {}

export function parseDate(value, name) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2}))?$/.exec(value);
  if (!match) {
    throw new InputError(`${name} must be YYYY-MM-DD or an ISO 8601 timestamp with Z or a UTC offset.`);
  }

  const [year, month, day] = match[1].split("-").map(Number);
  const calendarDate = new Date(`${match[1]}T00:00:00.000Z`);
  const offset = match[6];
  if (
    !Number.isFinite(calendarDate.getTime()) ||
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() + 1 !== month ||
    calendarDate.getUTCDate() !== day ||
    (match[2] !== undefined && (
      Number(match[2]) > 23 ||
      Number(match[3]) > 59 ||
      Number(match[4]) > 59 ||
      (offset !== "Z" && (
        Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59
      ))
    ))
  ) {
    throw new InputError(`${name} is not a valid date/time.`);
  }
  const date = new Date(match[2] === undefined ? `${match[1]}T00:00:00.000Z` : value);
  if (!Number.isFinite(date.getTime())) {
    throw new InputError(`${name} is not a valid date/time.`);
  }
  return date;
}

export function buildDateFilter(params) {
  for (const key of params.keys()) {
    if (!["start_date", "end_date"].includes(key)) {
      throw new InputError(`Unsupported query parameter: ${key}`);
    }
    if (params.getAll(key).length !== 1) {
      throw new InputError(`${key} must only be supplied once.`);
    }
  }

  const start = params.has("start_date") ? parseDate(params.get("start_date"), "start_date") : null;
  const end = params.has("end_date") ? parseDate(params.get("end_date"), "end_date") : null;
  if (start && end && start >= end) {
    throw new InputError("start_date must be earlier than end_date.");
  }
  const bounds = {
    ...(start ? { $gte: start } : {}),
    ...(end ? { $lt: end } : {}),
  };
  return start || end ? { report_date: bounds } : {};
}
