import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const hasPowerShell = !spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).error;

test("Azure provisioning safeguards and deployment without creating Azure resources", {
  skip: !hasPowerShell && "PowerShell 7 is required for deployment-script tests",
}, () => {
  const result = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", String.raw`
$ErrorActionPreference = 'Stop'
$source = $env:DEMO_TEST_ROOT
$fixture = Join-Path ([System.IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path (Join-Path $fixture 'deploy') -Force | Out-Null
$global:calls = [System.Collections.Generic.List[string]]::new()
$global:scenario = 'success'
function global:az {
    $arguments = @($args)
    $command = $arguments -join ' '
    $global:calls.Add($command)
    $global:LASTEXITCODE = 0
    if ($command -like 'group exists *') {
        return ($global:scenario -eq 'existing').ToString().ToLowerInvariant()
    }
    if ($command -like 'appservice plan create *' -and $global:scenario -eq 'failure') {
        $global:LASTEXITCODE = 1
        return
    }
    if ($command -like 'webapp config appsettings set *') {
        $index = [Array]::IndexOf($arguments, '--settings')
        $settings = Get-Content -LiteralPath $arguments[$index + 1].Substring(1) -Raw | ConvertFrom-Json
        if ($settings.API_TOKEN.Length -ne 64 -or $settings.API_TOKEN -eq $settings.ADMIN_TOKEN) {
            throw 'Invalid generated tokens.'
        }
        if ($settings.MONGODB_URI -ne 'mongodb://127.0.0.1:27017' -or $settings.SEED_ON_START -ne 'false') {
            throw 'Incorrect demo database settings.'
        }
    }
    if ($command -like 'webapp show *') { return 'demo.example.invalid' }
}
function global:Invoke-RestMethod {
    param($Uri, $TimeoutSec)
    if ($Uri -ne 'https://demo.example.invalid/health') { throw 'Incorrect health URL.' }
    return @{ status = 'ok' }
}
try {
    foreach ($name in @('New-DemoApp.ps1', 'Deploy-Code.ps1', 'app-service-config.json', 'mongodb-sidecar.json')) {
        Copy-Item -LiteralPath (Join-Path $source "deploy\$name") -Destination (Join-Path $fixture 'deploy')
    }
    foreach ($name in @('src', 'public')) {
        New-Item -ItemType Directory -Path (Join-Path $fixture $name) | Out-Null
        Copy-Item -LiteralPath (Join-Path $source 'package.json') -Destination (Join-Path $fixture "$name\fixture.json")
    }
    foreach ($name in @('package.json', 'package-lock.json')) {
        Copy-Item -LiteralPath (Join-Path $source $name) -Destination $fixture
    }
    $script = Join-Path $fixture 'deploy\New-DemoApp.ps1'
    $parameters = @{ SubscriptionId = 'test-subscription'; ResourceGroup = 'test-group'; AppName = 'test-app' }
    $global:scenario = 'existing'
    try { & $script @parameters; throw 'Expected existing-group rejection.' }
    catch {
        if ($_.Exception.Message -notlike '*new, dedicated resource group*') { throw }
    }
    if (Test-Path -LiteralPath (Join-Path $fixture '.data')) { throw 'Existing-group rejection wrote local files.' }
    if ($global:calls.Count -ne 2) { throw 'Existing-group rejection changed Azure resources.' }

    $global:calls.Clear()
    $global:scenario = 'failure'
    try { & $script @parameters; throw 'Expected Azure failure.' }
    catch {
        if ($_.Exception.Message -notlike '*Azure CLI failed*') { throw }
    }
    $failedSettings = Join-Path $fixture '.data\deployments\test-app\appsettings.json'
    if (Test-Path -LiteralPath $failedSettings) { throw 'Temporary secrets were not cleaned up on failure.' }
    if ($global:calls | Where-Object { $_ -like 'webapp create *' }) { throw 'Continued after Azure failure.' }

    $global:calls.Clear()
    $global:scenario = 'success'
    $parameters.AppName = 'successful-app'
    $output = & $script @parameters | Out-String
    $tokenDirectory = Join-Path $fixture '.data\deployments\successful-app'
    $token = Get-Content -LiteralPath (Join-Path $tokenDirectory 'api-token.txt') -Raw
    if ($output.Contains($token) -or ($global:calls -join ' ').Contains($token)) { throw 'Token leaked in output or CLI arguments.' }
    if ($output -notlike '*Health check passed*') { throw 'Deployment health was not checked.' }
    if (Test-Path -LiteralPath (Join-Path $tokenDirectory 'appsettings.json')) { throw 'Temporary secrets remain after success.' }
    if (-not ($global:calls | Where-Object { $_ -like 'webapp sitecontainers create *' })) { throw 'MongoDB sidecar was not configured.' }
    if (-not ($global:calls | Where-Object { $_ -like 'webapp deploy *' })) { throw 'Code was not deployed.' }
    if ($global:calls | Where-Object { $_ -notlike '*--subscription test-subscription*' }) { throw 'Subscription was not scoped.' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead((Join-Path $fixture '.data\azure-app.zip'))
    try {
        if ($archive.Entries.FullName | Where-Object { $_ -match '(token|appsettings|\.data)' }) {
            throw 'Deployment archive includes secrets.'
        }
    } finally { $archive.Dispose() }
    $global:calls.Clear()
    try { & $script @parameters; throw 'Expected saved-token safeguard.' }
    catch {
        if ($_.Exception.Message -notlike '*Deployment files already exist*') { throw }
    }
    if ($global:calls.Count -ne 2) { throw 'Saved-token safeguard changed resources.' }
    if ((Get-Content -LiteralPath (Join-Path $tokenDirectory 'api-token.txt') -Raw) -ne $token) {
        throw 'Saved token was overwritten.'
    }
    Write-Output 'Provisioning success, failure cleanup, existing-group and token safeguards passed.'
}
finally {
    Remove-Item -LiteralPath $fixture -Recurse -Force
}
`], {
    cwd: root,
    env: { ...process.env, DEMO_TEST_ROOT: root },
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
