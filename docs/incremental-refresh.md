# Power BI incremental refresh setup

This solution demonstrates incremental refresh against a basic REST API wrapper
around self-hosted MongoDB. It is scaffolding for a demonstration, not a
full-fledged API implementation or a production reference architecture.

The starter template is in
[`assets\power-bi\MongoIncremental.pbit`](../assets/power-bi/MongoIncremental.pbit).
It includes API authentication and incremental-refresh configuration, but no
imported rows. Its `RangeStart`, `RangeEnd`, and `key` parameter defaults are
empty. Follow the
[template initialization steps](demo-setup.md#configure-power-bi-manually)
to supply dates, confirm the endpoint, enter your reporting token, and load data
into a new private PBIX.
The supplied BOL table policy stores one year and refreshes one day; verify or
adjust it before publishing. Parameters alone do not enable incremental refresh.
See [API keys and refresh credentials](api-access.md) for token locations and
the distinction between reporting and management access.

## 1. Configure the date parameters

In Power BI Desktop, open **Transform data > Manage Parameters** and create or
verify these parameters:

| Name (case-sensitive) | Type | Purpose |
| --- | --- | --- |
| `RangeStart` | Date/Time | Inclusive start of the requested partition |
| `RangeEnd` | Date/Time | Exclusive end of the requested partition |

Choose Desktop values that include a small amount of existing demo data, with
`RangeStart` earlier than `RangeEnd`. Treat these Date/Time values as UTC for
this API. Desktop uses these values for previews and local loads. After
publication, Power BI Service supplies partition-specific values according to
the incremental-refresh policy.

The supplied PBIT formats outgoing bounds as `yyyy-MM-dd`, so initialize it with
midnight UTC values. For sub-day ranges, first change the query to preserve the
time component as in the example below; date-only formatting truncates it.

## 2. Pass both parameters to the API

The reporting request must use the current parameter values, not hard-coded
dates:

| Power BI parameter | API query parameter | MongoDB filter on `report_date` |
| --- | --- | --- |
| `RangeStart` | `start_date` | `$gte` (inclusive) |
| `RangeEnd` | `end_date` | `$lt` (exclusive) |

For example, one partition might request:

```text
GET /api/reports/power-bi/risk?start_date=2026-12-01T00:00:00Z&end_date=2026-12-02T00:00:00Z
```

In the existing `Web.Contents` request, use its `Query` option to pass the date
parameters. For example, the value of that option can be this Power Query M
record:

```powerquery
[
    start_date = DateTime.ToText(RangeStart, [Format = "yyyy-MM-dd'T'HH:mm:ss'Z'", Culture = "en-US"]),
    end_date = DateTime.ToText(RangeEnd, [Format = "yyyy-MM-dd'T'HH:mm:ss'Z'", Culture = "en-US"])
]
```

This example assumes the parameter values represent UTC; appending `Z` labels
them as UTC and does not convert local time. Preserve any fractional seconds
if your parameter values use them. Keep the existing authentication configuration;
do not embed credentials in the examples or documentation.

The API applies the range in MongoDB before returning rows. This source-side
filtering is what avoids downloading the entire collection for every partition.

## 3. Keep the required table filter

In Power Query, convert `report_date` to **Date/Time**, preserving its UTC value,
then filter the table with both parameters:

```powerquery
Table.SelectRows(
    #"Changed Type",
    each [report_date] >= RangeStart and [report_date] < RangeEnd
)
```

Replace `#"Changed Type"` with the preceding step name in your query. This
explicit table filter is required for configuring the incremental-refresh policy;
passing parameters in the URL is not a substitute for it.

Use **greater than or equal to** for the start and **less than** for the end.
These boundaries match the API and prevent a boundary row from appearing in two
adjacent partitions. Do not truncate timestamps to dates if that would change
the requested boundaries.

## 4. Set the policy and publish

After **Close & Apply**, right-click the table in Power BI Desktop and select
**Incremental refresh**. Enable incremental refresh and choose the historical
storage period and the recent period to refresh.

For a demo using **Add records today**, make sure the refresh window includes
today and leave **Only refresh complete days** off. Use an Import-mode policy;
this REST API is not a DirectQuery source.

Publish the report, configure the semantic model's source credentials and any
required gateway, and run the first refresh in Power BI Service. The first
refresh loads the configured history and establishes the partitions. Later
refreshes refresh the configured recent window rather than reloading all history.
Service cannot reach a localhost API without an appropriately configured gateway;
the hosted HTTPS endpoint avoids that localhost restriction.

## Expected query-folding warning

Power BI can warn that it cannot confirm query folding for this web/API source.
**That warning can be ignored for this demonstration, provided both date
parameters are actually sent to the API and honored by MongoDB.**

We are explicitly implementing the equivalent source-side range filtering with
the API query parameters. Power BI cannot inspect the REST wrapper to confirm
that MongoDB applies the filter; this is not automatic query folding by the
Power Query connector. The table filter above still belongs in the query.

Verify this behavior instead of relying on the absence of a warning: during a
Service refresh, inspect API logs for partition-specific start/end bounds and
returned row counts. Confirm a narrow request returns only its date range and
that new records appear after refreshing a partition that includes them. If
requests omit the bounds or the API ignores them, the warning is not safe to
dismiss: each partition could download the full collection.

See Microsoft's
[incremental refresh configuration guide](https://learn.microsoft.com/en-us/power-bi/connect-data/incremental-refresh-configure)
for the parameter, table-filter, and refresh-policy requirements.
