param(
    [string]$ResourceGroup = 'cgm-powerbi-demo-rg',
    [string]$AppName = 'cgm-powerbi-demo-6ab8db2c',
    [string]$SubscriptionId
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$outputDirectory = Join-Path $root '.data'
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
$archive = Join-Path $outputDirectory 'azure-app.zip'

Push-Location $root
try {
    Compress-Archive -LiteralPath 'src', 'public', 'package.json', 'package-lock.json' `
        -DestinationPath $archive -Force
    $arguments = @(
        'webapp', 'deploy',
        '--resource-group', $ResourceGroup,
        '--name', $AppName,
        '--src-path', $archive,
        '--type', 'zip',
        '--timeout', '1200000',
        '--track-status', 'false',
        '--output', 'none'
    )
    if ($SubscriptionId) {
        $arguments += @('--subscription', $SubscriptionId)
    }
    & az @arguments
    if ($LASTEXITCODE -ne 0) {
        throw 'Azure code deployment failed.'
    }

    $hostArguments = @(
        'webapp', 'show',
        '--resource-group', $ResourceGroup,
        '--name', $AppName,
        '--query', 'defaultHostName',
        '--output', 'tsv'
    )
    if ($SubscriptionId) {
        $hostArguments += @('--subscription', $SubscriptionId)
    }
    $hostName = (& az @hostArguments | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $hostName) {
        throw 'Unable to determine the deployed app hostname.'
    }

    $healthUri = "https://$hostName/health"
    $deadline = [DateTime]::UtcNow.AddMinutes(5)
    do {
        try {
            $health = Invoke-RestMethod -Uri $healthUri -TimeoutSec 10
            if ($health.status -eq 'ok') {
                Write-Output "Deployment completed. Health check passed: $healthUri"
                return
            }
        }
        catch {
            # The sidecar and main app can take time to become ready together.
        }
        Start-Sleep -Seconds 5
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Deployment build completed, but the health check did not pass: $healthUri"
}
finally {
    Pop-Location
}
