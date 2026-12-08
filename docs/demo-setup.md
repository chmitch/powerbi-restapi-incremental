# Set up the demo

This is a small MongoDB -> REST API -> Power BI Import demonstration, not a
production API or database-hosting solution. Choose local development or a
hosted Azure demo, generate data, and configure Power BI manually.

## Option A: run locally

Install Node.js 22.9+ and npm, then run these commands from the project directory:

```powershell
npm install
npm start
```

The application downloads and runs a real MongoDB process automatically; no
separate MongoDB or Docker installation is required. Internet access is needed
for the first binary download. Keep the terminal running.

Open `http://127.0.0.1:3100/manage`. Retrieve the management token with
`Get-Content .data\admin-token.txt`, enter it on the page, then generate records
over a date range you plan to use in Power BI. A fresh database starts empty.

The local reporting endpoint is
`http://127.0.0.1:3100/api/reports/power-bi/risk`. Local data is stored in
`.data\mongo`. Power BI Service needs a configured gateway to reach localhost;
use the Azure option below for a directly reachable HTTPS endpoint.

## Option B: create an Azure App Service demo

You need PowerShell 7.2+, a current Azure CLI with
`az webapp sitecontainers create` support, and an Azure subscription with
permission to create resource groups, Linux App Service plans, and web apps.
The deployment uses a paid **Basic B1** plan with one worker. Charges continue
while the plan exists, even if the web app is stopped.

From the project directory, sign in and run:

```powershell
az login
.\deploy\New-DemoApp.ps1 `
    -SubscriptionId '<your-subscription-id>' `
    -ResourceGroup 'my-mongo-refresh-demo-rg' `
    -AppName '<your-globally-unique-app-name>'
```

The default region is `westus3`; use `-Location` to select another region with
available B1 capacity. Use a new, dedicated resource group. The script refuses
an existing group to avoid changing shared resources.

The script creates the group, a one-worker Linux B1 plan, and a Node.js 24 web
app. It configures HTTPS, Always On, separate random reporting/management tokens,
and an internal MongoDB sidecar using the checked-in JSON configuration. It then
runs `Deploy-Code.ps1` to upload the app and check `/health`, including database
connectivity. No local MongoDB installation, container registry, or Docker
installation is needed.

Only application source, public assets, and package manifests are uploaded.
Documentation, the PBIT, `.env`, local data, and token files are not deployed.
Power BI workspace creation, credentials, publishing, and refresh policy setup
remain manual.

### Retrieve credentials and generate data

The script saves the new app's tokens locally, without printing their values:

```powershell
Get-Content .data\deployments\<your-app-name>\admin-token.txt
Get-Content .data\deployments\<your-app-name>\api-token.txt
```

Use the management token at `https://<deployed-hostname>/manage`, then generate
historical records. Use the reporting token for Power BI and direct API calls.
The deployment output includes the actual hostname in the health-check URL;
you can also find it in the web app's Azure Portal overview.
See [API keys and refresh credentials](api-access.md) for details.

**The sidecar database is disposable.** Data may disappear during restarts,
container replacement, or redeployment. Regenerate it from `/manage` as needed.
MongoDB has no database authentication in this demo and listens only on the
shared containers' loopback interface; it is not exposed as a public database.
Keep this demo single-instance.

### Redeploy code

For code updates to an existing app, use:

```powershell
.\deploy\Deploy-Code.ps1 `
    -SubscriptionId '<your-subscription-id>' `
    -ResourceGroup 'my-mongo-refresh-demo-rg' `
    -AppName '<your-app-name>'
```

This updates app code without recreating resources or changing credentials.
The provisioning script is intentionally one-time, not an infrastructure
reconciliation tool. If provisioning fails, inspect the Azure error and any
partially created resources. It does not roll back or automatically delete
resources; after reviewing them, clean up the dedicated group before trying
again. Local token files are retained and are not overwritten on another run.

## Configure Power BI manually

The repository includes
[`MongoIncremental.pbit`](../assets/power-bi/MongoIncremental.pbit), a report
template without imported rows. Its three required parameters have empty
defaults; opening it creates a new report that must be initialized:

1. Generate data using `/manage`, then open the PBIT in Power BI Desktop.
2. Supply `RangeStart` and `RangeEnd` as **Date/Time** values spanning a small,
   populated interval. Use midnight UTC boundaries: the supplied template sends
   dates as `yyyy-MM-dd`. `RangeStart` is inclusive and `RangeEnd` is exclusive.
3. Check the destination before providing a real token. The template currently
   points to
   `https://cgm-powerbi-demo-6ab8db2c.azurewebsites.net/api/reports/power-bi/risk`.
   To use that deployment, enter its reporting token in the **`key`** parameter.
   To use another deployment, initially enter a non-secret placeholder such as
   `NOT_CONFIGURED`, then use **Transform data** to edit the **BOL** query's
   `Web.Contents` URL in **Advanced Editor**. An unauthorized preview with the
   placeholder is expected. There is no endpoint parameter in this template.
   After correcting the URL, use **Manage Parameters** to replace `key` with
   your deployment's reporting token.
4. Enter the **raw token only**, without `Bearer `: the query adds that prefix.
   When Power BI prompts for Web-source credentials, select **Anonymous**.
   The query still authenticates each request using its Authorization header;
   do not select Web API key authentication for this template.
5. Review and apply any pending query changes, then **Close & Apply** to load
   your data. Save the initialized report as your own **PBIX**. Keep this file
   private: the `key` parameter now contains your credential. PBIX files are
   ignored by this repository.
6. Verify the **BOL** table's existing incremental-refresh policy: the supplied
   template stores **one year** and refreshes **one day**. Adjust these periods
   for your data using the [incremental refresh guide](incremental-refresh.md).
   Desktop test dates and the Service policy's history window must include your
   generated data. Keep today in the refresh window and leave **Only refresh
   complete days** off for the same-day demo.
7. Publish to your Power BI workspace. In the semantic model's settings, verify
   the **Parameters** values, including `key`, and configure the Web connection
   as **Anonymous**, plus any required gateway. Perform the initial Service
   refresh. Restrict access to the report/model: a parameter is not a secure
   secret store, and model editors can inspect it.
8. Add five records using **Add records today** on `/manage`, refresh the semantic
   model again, and verify those five records appear. Check API logs for
   partition-specific date bounds.

The shared PBIT has empty credential defaults, but exporting a PBIT does **not**
automatically guarantee that parameter values or embedded query literals have
been cleared. Before redistributing a modified template, clear `key` and other
sensitive values, review both applied and pending query changes, and inspect the
export. Do not upload your initialized PBIX or a credential-filled template.

The expected query-folding warning is explained in the refresh guide. It is
safe to ignore for this demo only when the date bounds reach the API and MongoDB
performs the source-side filtering.

## Clean up

When finished, review and delete the dedicated demo resource group in Azure
Portal to stop App Service plan charges. Do not delete a shared resource group.
Remove the corresponding local token files when they are no longer needed.
