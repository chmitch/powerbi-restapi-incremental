# MongoDB incremental refresh demo

A basic REST API wrapper around a self-hosted MongoDB datastore, demonstrating
the MongoDB -> REST API -> Power BI Import architecture locally or in Azure.
The purpose is to provide just enough scaffolding to illustrate **Power BI
incremental refresh**, including passing partition date ranges through the API
to MongoDB.

**This is demonstration code, not a full-fledged or production-ready API
implementation.** Its authentication, operational controls, and scalability are
intentionally limited. This is not Fiddlehead's Terminus implementation and
makes no claims about its unconfirmed capabilities.

## Solution assets and configuration

- [Demo setup](docs/demo-setup.md): local startup, a small Azure App Service
  provisioning script, generating data, and manual Power BI setup.
- [Power BI template](assets/power-bi/MongoIncremental.pbit): an unloaded PBIT
  with empty `RangeStart`, `RangeEnd`, and `key` parameters. Follow the
  [template initialization steps](docs/demo-setup.md#configure-power-bi-manually)
  to connect it to your API and create your own private PBIX.
- [Incremental refresh setup](docs/incremental-refresh.md): `RangeStart` and
  `RangeEnd`, the required table filter, refresh policy, and the expected
  query-folding warning.
- [API keys and refresh credentials](docs/api-access.md): where to retrieve
  local and Azure tokens and which token to use for Power BI.

## Run

Requires Node.js 22.9+ and npm. No MongoDB or Docker installation is necessary.

```powershell
npm install
npm start
```

On first startup, the application downloads an official MongoDB binary using
`mongodb-memory-server-core`. Despite the package name, this runs a **real MongoDB
process**, with WiredTiger disk storage in `.data\mongo`. Internet access is
required for the initial download. Data survives API restarts. Stop with Ctrl+C.
MongoDB binds only to `127.0.0.1:27018`; the API defaults to `127.0.0.1:3100`.
Both ports must be available.

**Fresh databases start empty.** Open `http://127.0.0.1:3100/manage` to generate
data using the management page. Existing local records are never cleared on
startup. This applies in Azure too: a newly provisioned empty MongoDB stays empty
unless seeding is enabled; an existing database or retained storage keeps its data.
Leave `SEED_ON_START` unset or `false` for page-driven population.
The original 20,000-record annual fixture is still available through
`npm run seed:year`, or by setting `SEED_ON_START=true` before starting the API.
Each record contains scalar fields only: `shipment_id`, `report_date`,
`updated_at`, `carrier`, `origin`, `destination`, `status`, `risk_score`,
`distance_miles`, and `freight_cost_usd`.

Optional: copy `.env.example` to `.env` to configure the API port, token, database
name, or an existing MongoDB using `MONGODB_URI`. Use a dedicated demo database:
startup automatically creates indexes in `risk_reports`.
The managed local MongoDB has no database authentication and is for local demos
only; use an authenticated MongoDB deployment for shared environments.

## Azure demo deployment

| Resource | Configuration |
| --- | --- |
| Region | West US 3 |
| Resource group | `cgm-powerbi-demo-rg` |
| App Service plan | `cgm-powerbi-demo-plan`, Linux Basic B1, one worker |
| Web app | `cgm-powerbi-demo-6ab8db2c`, Node.js 24 LTS |
| Management page | `https://cgm-powerbi-demo-6ab8db2c.azurewebsites.net/manage` |
| Reporting endpoint | `https://cgm-powerbi-demo-6ab8db2c.azurewebsites.net/api/reports/power-bi/risk` |
| Database | MongoDB 8.2.6 sidecar, internal `127.0.0.1:27017` only |

This deployment uses a built-in Node.js App Service container and an official
MongoDB sidecar. It does not need Atlas, Cosmos DB, Docker on your computer,
or an additional container registry. HTTPS-only and Always On are enabled.
`deploy\app-service-config.json` and `deploy\mongodb-sidecar.json` record the
non-secret configuration. The main app waits up to 60 seconds for MongoDB during
cold startup.

Azure uses separate tokens from the local application. They are configured as
App Service environment variables; local copies are in these ignored files:

```powershell
Get-Content .data\azure-admin-token.txt # Management page
Get-Content .data\azure-api-token.txt   # Power BI reporting API
```

`SEED_ON_START=false`: a new database starts empty, ready to populate from the
management page. MongoDB uses disposable container storage, not a mounted shared
filesystem. Data can disappear during container replacement, restart, or
redeployment; regenerate it using the management page. This is intentionally a
single-instance demonstration, not durable database hosting.

To redeploy code to the existing resources:

```powershell
.\deploy\Deploy-Code.ps1
```

For a new deployment in your own subscription, follow the
[demo setup guide](docs/demo-setup.md) and use `deploy\New-DemoApp.ps1`.

The script packages only `src`, `public`, `package.json`, and `package-lock.json`.
No local database, `.env`, or token files are uploaded. App Service performs the
dependency build because `SCM_DO_BUILD_DURING_DEPLOYMENT=true`. When using another
Azure subscription, pass `-SubscriptionId` explicitly.
The helper disables Azure CLI's Linux startup-status tracker, which reported a
timeout for this healthy sidecar deployment, and instead verifies the public
`/health` endpoint after the deployment build completes.

The Basic B1 plan incurs charges while provisioned, even if the web app is stopped.
Delete the dedicated demo resource group in Azure when it is no longer needed.

## Management page

Open `http://127.0.0.1:3100/manage` (the root URL works too), then enter the
**management token**, not the Power BI reporting token:

```powershell
Get-Content .data\admin-token.txt
```

In Azure, configure a stable, private `ADMIN_TOKEN` environment variable separately
from `API_TOKEN`. The two tokens must differ. The page itself is public, but all
database summaries and writes require the management token. The browser keeps it
only in memory, not local or session storage. Reloading requires reconnecting.
Use HTTPS outside localhost.

The page provides:

- **Current data store:** document count and earliest/latest `report_date`.
- **Start over: clear demo data:** type `CLEAR`, then click **Clear demo data** to
  remove all `risk_reports` and `generation_batches` records. This is irreversible
  and requires the management token. Indexes, credentials, and unrelated collections
  are preserved. Nothing is cleared automatically when the app or page opens.
- **Generate shipments:** choose an inclusive UTC start date, exclusive UTC end
  date, and an exact document count. For a full calendar year, use January 1 through
  January 1 of the following year. Daily volumes vary deterministically, and records
  are distributed within each day. Very small totals can leave days empty.
- **Add records today:** enter a count such as **5** or **50**, then click the
  button to add exactly that many records with the server's current UTC timestamp.
  `updated_at` is set to that same timestamp. The default count is 100.
- **Use last 7 UTC days:** populate the range form with recent dates for refresh testing.

Each successful generation appends a new batch, even when date ranges overlap.
Generation does not delete or overwrite existing records. A failed/interrupted request can
be retried with the same settings on the same page without duplicating that batch.
The API persists request IDs in `generation_batches` to make retries idempotent.
Generation is limited to 100,000 records and 3,660 days per request, with one active
database change (generation or clearing) at a time per API instance. Keep the demo
at one instance. After a successful clear, choose dates and a count and click
**Generate records** to populate the empty store.

Authenticated management endpoints:

| Method | Path | JSON request |
| --- | --- | --- |
| GET | `/api/manage/summary` | None |
| POST | `/api/manage/generate` | `start_date`, `end_date`, `count`, `request_id` |
| POST | `/api/manage/add-today` | `count`, `request_id` |
| POST | `/api/manage/clear` | `"confirmation": "CLEAR"` |

All POST endpoints require `Content-Type: application/json` and
`Authorization: Bearer <ADMIN_TOKEN>`. Generation endpoints also require a UUID v4
`request_id`. Counts must be integers
from 1 through 100,000. Range dates are `YYYY-MM-DD`; the end is exclusive.
Reusing a request ID with different settings returns HTTP 409.
Clear accepts only `{ "confirmation": "CLEAR" }`; missing or incorrect confirmation
returns HTTP 400 without deleting data.

Clearing the source does not clear an already imported Power BI model. If you
clear and replace historical data, reinitialize/full-refresh the affected model
partitions; a normal incremental refresh only updates its configured refresh window.

## API

```http
GET /api/reports/power-bi/risk?start_date=2026-12-01&end_date=2026-12-03
Authorization: Bearer <your-token>
```

When `API_TOKEN` is not set, a random token is generated once and saved locally
in `.data\api-token.txt`. Do not commit or share this file.

```powershell
$token = (Get-Content .data\api-token.txt -Raw).Trim()
$headers = @{ Authorization = "Bearer $token" }
$uri = 'http://127.0.0.1:3100/api/reports/power-bi/risk?start_date=2026-12-01&end_date=2026-12-03'
$rows = Invoke-RestMethod -Uri $uri -Headers $headers
$rows.Count
$rows | Select-Object -First 2
```

The response is a top-level JSON array of flat objects, without a wrapper or MongoDB
`_id` fields. Dates serialize as ISO 8601 UTC strings; numeric fields remain numbers.

### Date contract

Both GET query parameters are optional and filter the MongoDB `report_date` field:

| Parameter | MongoDB condition | Meaning |
| --- | --- | --- |
| `start_date` | `$gte` | Inclusive start |
| `end_date` | `$lt` | Exclusive end |

Accepted values are `YYYY-MM-DD` (midnight UTC) or ISO date/time values with seconds
and an explicit zone, such as `2026-12-01T06:30:00Z` or
`2026-12-01T01:30:00-05:00`. Up to three fractional-second digits are supported.
URL-encode positive offsets (`+` becomes `%2B`).

Use the next midnight as the exclusive end to include a full day. For example,
December 1 is `[2026-12-01, 2026-12-02)`. Do not use `23:59:59` as an end-of-day
substitute: it omits the final second and any fractional seconds.
These are explicit **demo semantics**; Terminus's boundary and time-zone semantics
still need confirmation.

With no filters, all rows are returned. One filter provides an open-ended range.
Malformed dates, timestamps without a zone, equal/reversed bounds, duplicate
parameters, and unknown parameters return HTTP 400. A valid range with no data
returns HTTP 200 and `[]`. Missing/invalid Bearer tokens return 401.
`GET /health` checks MongoDB connectivity without authentication.

Filtering happens in MongoDB, not after fetching all documents into Node.
A compound index on `{ report_date: 1, shipment_id: 1 }` supports range filtering
and deterministic ordering. API logs show the requested bounds and returned row
count, but never the Bearer token.

## Demonstrate incremental retrieval

1. Use the management page to generate historical data over your chosen range.
2. Configure and publish the Power BI Import model with an incremental-refresh
   policy, and perform its initial refresh in Power BI Service.
3. In the management page, set **Documents to add now** to 5 or 50 and click
   **Add records today**.
4. Trigger **Refresh now** on the semantic model in Power BI Service. The page
   does not trigger Power BI refresh itself.
5. Inspect API logs for partition-specific date bounds and row counts, and verify
   that the new records appear in the report after refresh.

The refresh window must include today. Do not select **Only refresh complete
days** for this same-day demonstration. Ensure any change-detection setting does
not skip the current partition. The generic range generator can create future-dated
records, which will not appear until the refresh window reaches their dates;
**Add records today** avoids that problem.

To expand an already-running original demo, run `npm run seed:year`. The command
inserts missing annual fixtures without deleting or overwriting existing records.
Its baseline contains exactly 20,000 documents spanning all of 2026 and preserves
the original 360 hourly shipments. Other records increase that total and are not
deleted by reseeding. The older `npm run seed:next` command is also available, but
adds the next calendar day after the latest record, which may be in the future.

For Power BI, follow the [incremental refresh setup guide](docs/incremental-refresh.md),
map `RangeStart` and `RangeEnd` to these parameters, and use
`report_date` as the partition date column. The fixed fixture dates require
matching Desktop test ranges; a Service incremental-refresh policy is relative
to the refresh date, so configure its history window to include the fixtures.
This API alone does not configure Power BI incremental refresh.

**Power BI Service cannot directly reach this localhost URL.** A Service test
requires an appropriately configured gateway or a securely hosted HTTPS endpoint,
plus validation of credentials and the parameterized `Web.Contents` query.
Bearer authentication here is a static demo token, not an OAuth/token-refresh
implementation. Do not expose this HTTP demo publicly.

There is deliberately no reporting pagination, throttling, or response-size cap
in this small demo. Unbounded reporting requests load the matching rows into memory, which is not
a production scalability design. Production versions should establish those
contracts and address late-arriving records, historical updates, token lifecycle,
and deployment/security before increasing data volume.

## Verify

```powershell
npm run check
npm test
```

Tests run against a separate, real, temporary MongoDB instance, not the demo
database. They cover authentication, flat output, indexed source-side filtering,
UTC and offset parsing, invalid inputs, adjacent partitions, and new-day inserts.
The annual seed test also checks preservation of the original data, idempotency,
coverage of all 365 days, substantial daily-volume variation, and all 12 monthly
API partitions without gaps or duplicates.
Management tests also cover empty startup, separate read/write credentials, exact
generation counts, leap-year ranges, safe retries, input limits, and adding records
with current timestamps without changing historical data.

## License

This project is licensed under the [MIT License](LICENSE).
