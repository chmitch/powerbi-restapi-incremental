# API keys and refresh credentials

The demo uses two separate static secrets, often referred to as API keys. The
API expects them as **Bearer tokens**, not as URL query parameters.

| Secret | Use | Who needs it |
| --- | --- | --- |
| `API_TOKEN` | Read `/api/reports/power-bi/risk` | Power BI imports and refreshes, or direct reporting API clients |
| `ADMIN_TOKEN` | Read management summaries and generate or clear demo data | Users of the management page and management API |

These tokens must differ. Do not use the management token for Power BI.

## Local development

Run `npm start` from the project directory. Unless explicitly configured, the
application generates the tokens and saves them in the ignored `.data` directory.
Retrieve only the token you need:

```powershell
# Reporting API access and Power BI refresh
Get-Content .data\api-token.txt

# Management page access
Get-Content .data\admin-token.txt
```

If you set `API_TOKEN` or `ADMIN_TOKEN` in your environment or local `.env`, the
configured value takes precedence over that token's generated file. An old file
may therefore not contain the active token.

## Existing Azure demo

If you provisioned your own app with `deploy\New-DemoApp.ps1`, retrieve its
tokens from `.data\deployments\<your-app-name>\api-token.txt` and
`.data\deployments\<your-app-name>\admin-token.txt` instead. The paths below
apply to the original demo deployment.

Azure uses separate tokens from local development. For this deployment, local
copies were saved in these ignored files:

```powershell
# Hosted reporting API and Power BI refresh
Get-Content .data\azure-api-token.txt

# Hosted management page
Get-Content .data\azure-admin-token.txt
```

These files are deployment-specific conveniences, not files that the server
automatically creates or keeps synchronized. If they are missing or stale, an
authorized resource owner can retrieve the current `API_TOKEN` or `ADMIN_TOKEN`
from the web app's environment variables in Azure Portal:

**App Services > cgm-powerbi-demo-6ab8db2c > Settings > Environment variables >
App settings**.

Use the configured App Service value as the source of truth. If you do not have
access, ask the deployment owner to provide the required token through an
approved secure channel.

## Power BI refresh

Use the reporting **`API_TOKEN`** for both the initial import and subsequent
incremental refreshes. There is no separate incremental-refresh API key; Power BI
changes the date bounds for each partition while using the same API credential.

When initializing the [PBIT template](demo-setup.md#configure-power-bi-manually),
set its **`key`** Text parameter to the raw reporting token, without `Bearer `.
Confirm the query's destination first: the template has a fixed URL, not an
endpoint parameter. Its M expression constructs the header as
`Authorization = "Bearer " & key`. The resulting HTTP request contains:

```http
Authorization: Bearer <API_TOKEN>
```

The server does not accept a key in an `api_key` query parameter. A Power BI
credential option labeled **Web API** is not by itself a substitute for the
Bearer header; the query or connector must send the header expected by this API.
Never put an actual token in documentation or commit it in Power Query code.

After publishing, check the semantic model's **Settings > Gateway and cloud
connections / Data source credentials**, as applicable to your connection.
For this template, configure the Web connection as **Anonymous**, because its
query supplies the Authorization header explicitly. The request itself is still
authenticated by the Bearer token. Verify the semantic model's **Parameters >
key** value and run a Service refresh. Do not assume Desktop's saved connection
credentials transfer to the Service.

The `key` parameter is part of the initialized report/model, not a secure secret
store. Keep your resulting PBIX private and restrict model editing access.
The shared PBIT has empty parameter defaults; clear sensitive values and inspect
any later template export before redistributing it. PBIT export alone does not
guarantee that credentials were removed.

These are credentials for reading this demo's data, not credentials for the
separate Power BI REST API used to trigger refresh programmatically. Using
**Refresh now** in Power BI Service does not require another key from this app.

## Direct API access

For example, query the hosted API from the project directory:

```powershell
$token = (Get-Content .data\azure-api-token.txt -Raw).Trim()
$headers = @{ Authorization = "Bearer $token" }
$uri = 'https://cgm-powerbi-demo-6ab8db2c.azurewebsites.net/api/reports/power-bi/risk?start_date=2026-12-01&end_date=2026-12-02'
Invoke-RestMethod -Uri $uri -Headers $headers
```

For localhost, use `.data\api-token.txt` and the base URL
`http://127.0.0.1:3100` instead. For management access, open `/manage` on the
appropriate host and enter the corresponding management token.

## Handling and rotation

Keep `.env` and `.data` out of source control. Do not share token values in
screenshots, logs, URLs, or report assets. Use HTTPS for hosted access.

If a token is exposed, replace the relevant environment variable and restart the
application. For the reporting token, also update the clients and Power BI
credential configuration that use it, then verify refresh. Update any saved
deployment-specific token copies securely. These demo tokens have no automatic
expiry or token-refresh flow.
