const element = (id) => document.getElementById(id);
let token = "";
let pendingRequest;
let pendingTodayRequest;
let busy = false;

function showMessage(message, error = false) {
  element("message").textContent = message;
  element("message").classList.toggle("error", error);
}

function setBusy(value) {
  busy = value;
  document.querySelectorAll("button, #token").forEach((control) => { control.disabled = value; });
  element("generation-fields").disabled = value;
  element("today-fields").disabled = value;
  element("clear-fields").disabled = value;
  element("workspace").setAttribute("aria-busy", String(value));
}

async function request(path, options = {}, credential = token) {
  const response = await fetch(path, {
    ...options,
    headers: {
      Authorization: `Bearer ${credential}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function renderSummary(summary) {
  element("documents").textContent = summary.documents.toLocaleString();
  for (const field of ["earliest", "latest"]) {
    element(field).textContent = summary[field]
      ? new Date(summary[field]).toISOString().replace("T", " ").replace("Z", " UTC")
      : "No records";
  }
}

const year = new Date().getUTCFullYear();
element("start-date").value = `${year}-01-01`;
element("end-date").value = `${year + 1}-01-01`;

element("connect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  setBusy(true);
  try {
    const credential = element("token").value.trim();
    const summary = await request("/api/manage/summary", {}, credential);
    token = credential;
    element("token").value = "";
    renderSummary(summary);
    element("workspace").hidden = false;
    showMessage("Connected. Generate a batch below; existing data will be preserved.");
  } catch (error) {
    token = "";
    element("workspace").hidden = true;
    showMessage(error.message, true);
  } finally {
    setBusy(false);
  }
});

element("refresh").addEventListener("click", async () => {
  if (busy) return;
  setBusy(true);
  try {
    renderSummary(await request("/api/manage/summary"));
    showMessage("Summary refreshed.");
  } catch (error) {
    showMessage(error.message, true);
  } finally {
    setBusy(false);
  }
});

element("recent").addEventListener("click", () => {
  const today = new Date().toISOString().slice(0, 10);
  const midnight = Date.parse(`${today}T00:00:00Z`);
  element("start-date").value = new Date(midnight - 6 * 86400000).toISOString().slice(0, 10);
  element("end-date").value = new Date(midnight + 86400000).toISOString().slice(0, 10);
  element("count").value = "200";
});

element("generate-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  const settings = {
    start_date: element("start-date").value,
    end_date: element("end-date").value,
    count: Number(element("count").value),
  };
  if (settings.start_date >= settings.end_date) {
    showMessage("End date must be later than start date; it is exclusive.", true);
    return;
  }
  const signature = JSON.stringify(settings);
  if (!pendingRequest || pendingRequest.signature !== signature) {
    pendingRequest = { signature, body: { ...settings, request_id: crypto.randomUUID() } };
  }
  setBusy(true);
  showMessage("Generating records. Keep this page open...");
  try {
    const result = await request("/api/manage/generate", {
      method: "POST",
      body: JSON.stringify(pendingRequest.body),
    });

    pendingRequest = undefined;
    renderSummary(result.summary);
    showMessage(`Added ${result.inserted.toLocaleString()} records. `
      + `${result.summary.documents.toLocaleString()} documents now in MongoDB. `
      + "You can now refresh your Power BI semantic model.");
  } catch (error) {
    showMessage(`${error.message} You can retry the same settings safely without duplicating this batch.`, true);
  } finally {
    setBusy(false);
  }
});

element("clear-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  if (element("clear-confirmation").value !== "CLEAR") {
    showMessage("Type CLEAR exactly to confirm deletion of all demo records.", true);
    return;
  }
  setBusy(true);
  showMessage("Clearing demo records...");
  try {
    const result = await request("/api/manage/clear", {
      method: "POST",
      body: JSON.stringify({ confirmation: "CLEAR" }),
    });
    pendingRequest = undefined;
    pendingTodayRequest = undefined;
    element("clear-confirmation").value = "";
    renderSummary(result.summary);
    showMessage(`Deleted ${result.deleted.toLocaleString()} demo records. `
      + "Choose a date range and document count below to populate the empty store.");
  } catch (error) {
    showMessage(error.message, true);
  } finally {
    setBusy(false);
  }
});

element("today-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  const count = Number(element("today-count").value);
  if (!pendingTodayRequest || pendingTodayRequest.count !== count) {
    pendingTodayRequest = { count, request_id: crypto.randomUUID() };
  }
  setBusy(true);
  showMessage("Adding records with the current UTC timestamp...");
  try {
    const result = await request("/api/manage/add-today", {
      method: "POST",
      body: JSON.stringify(pendingTodayRequest),
    });

    pendingTodayRequest = undefined;
    renderSummary(result.summary);
    showMessage(`Added ${result.inserted.toLocaleString()} records for today. `
      + `${result.summary.documents.toLocaleString()} documents now in MongoDB. `
      + "Trigger Refresh now in Power BI Service to load them.");
  } catch (error) {
    showMessage(`${error.message} You can retry the same count safely without duplicating this batch.`, true);
  } finally {
    setBusy(false);
  }
});
