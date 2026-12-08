#requires -Version 7.2

param(
    [Parameter(Mandatory)]
    [ValidateNotNullOrEmpty()]
    [string]$SubscriptionId,
    [Parameter(Mandatory)]
    [ValidateNotNullOrEmpty()]
    [string]$ResourceGroup,
    [Parameter(Mandatory)]
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9-]{0,58}[a-zA-Z0-9]$')]
    [string]$AppName,
    [string]$Location = 'westus3'
)

$ErrorActionPreference = 'Stop'
Get-Command az -ErrorAction Stop | Out-Null

function Invoke-Azure {
    param([string[]]$Arguments)

    $result = & az @Arguments --subscription $SubscriptionId --only-show-errors
    if ($LASTEXITCODE -ne 0) {
        throw "Azure CLI failed: $($Arguments[0..1] -join ' '). Check the Azure error above."
    }
    return $result
}

Invoke-Azure -Arguments @('account', 'show', '--output', 'none')
$exists = Invoke-Azure -Arguments @('group', 'exists', '--name', $ResourceGroup, '--output', 'tsv')
if (($exists | Out-String).Trim() -ne 'false') {
    throw 'Use a new, dedicated resource group. This script will not modify an existing group.'
}

$root = Split-Path -Parent $PSScriptRoot
$tokenDirectory = Join-Path $root ".data\deployments\$AppName"
if (Test-Path -LiteralPath $tokenDirectory) {
    throw "Deployment files already exist at $tokenDirectory. Use Deploy-Code.ps1 for code updates."
}
New-Item -ItemType Directory -Path $tokenDirectory -Force | Out-Null
$apiToken = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$adminToken = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
Set-Content -LiteralPath (Join-Path $tokenDirectory 'api-token.txt') -Value $apiToken -NoNewline
Set-Content -LiteralPath (Join-Path $tokenDirectory 'admin-token.txt') -Value $adminToken -NoNewline
$settingsPath = Join-Path $tokenDirectory 'appsettings.json'
$settings = @{
    API_TOKEN = $apiToken
    ADMIN_TOKEN = $adminToken
    HOST = '0.0.0.0'
    PORT = '8080'
    MONGODB_URI = 'mongodb://127.0.0.1:27017'
    MONGODB_DATABASE = 'incremental_refresh_demo'
    SEED_ON_START = 'false'
    SCM_DO_BUILD_DURING_DEPLOYMENT = 'true'
}

try {
    $settings | ConvertTo-Json | Set-Content -LiteralPath $settingsPath
    Invoke-Azure -Arguments @(
        'group', 'create', '--name', $ResourceGroup, '--location', $Location, '--output', 'none'
    )
    Invoke-Azure -Arguments @(
        'appservice', 'plan', 'create', '--resource-group', $ResourceGroup,
        '--name', "$AppName-plan", '--location', $Location, '--is-linux',
        '--sku', 'B1', '--number-of-workers', '1', '--output', 'none'
    )
    Invoke-Azure -Arguments @(
        'webapp', 'create', '--resource-group', $ResourceGroup, '--name', $AppName,
        '--plan', "$AppName-plan", '--runtime', 'NODE:24-lts',
        '--https-only', 'true', '--output', 'none'
    )
    Invoke-Azure -Arguments @(
        'webapp', 'config', 'set', '--resource-group', $ResourceGroup, '--name', $AppName,
        '--generic-configurations', "@$(Join-Path $PSScriptRoot 'app-service-config.json')",
        '--output', 'none'
    )
    Invoke-Azure -Arguments @(
        'webapp', 'config', 'appsettings', 'set', '--resource-group', $ResourceGroup,
        '--name', $AppName, '--settings', "@$settingsPath", '--output', 'none'
    )
    Invoke-Azure -Arguments @(
        'webapp', 'sitecontainers', 'create', '--resource-group', $ResourceGroup,
        '--name', $AppName, '--sitecontainers-spec-file',
        (Join-Path $PSScriptRoot 'mongodb-sidecar.json'), '--output', 'none'
    )

    & (Join-Path $PSScriptRoot 'Deploy-Code.ps1') `
        -ResourceGroup $ResourceGroup -AppName $AppName -SubscriptionId $SubscriptionId
    Write-Output "Demo ready. Token files: $tokenDirectory"
    Write-Output 'Open /manage on the deployed hostname to generate data. Power BI setup is manual.'
}
finally {
    Remove-Item -LiteralPath $settingsPath -Force -ErrorAction SilentlyContinue
}
