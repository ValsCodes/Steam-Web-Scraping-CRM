param([switch]$Setup)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) {
    throw 'Run this script with PowerShell 7 on Windows.'
}

$directory = Join-Path $env:LOCALAPPDATA 'SteamApp\LiveRoles'
$roles = 'MEMBER', 'ADMIN'
if ($Setup) {
    New-Item -ItemType Directory -Force -Path $directory | Out-Null
    foreach ($role in $roles) {
        $name = Read-Host "$role username" -MaskInput
        $password = Read-Host "$role password" -AsSecureString
        if ([string]::IsNullOrWhiteSpace($name) -or !$password.Length) {
            throw 'Both fields are required.'
        }
        # Protect both fields with Windows DPAPI for this Windows account.
        ConvertTo-SecureString -String $name -AsPlainText -Force |
            ConvertFrom-SecureString | Set-Content (Join-Path $directory "$role.name")
        $password | ConvertFrom-SecureString | Set-Content (Join-Path $directory "$role.pass")
    }
    return
}

Push-Location (Join-Path $PSScriptRoot '../SteamApp.Client')
try {
    foreach ($role in $roles) {
        foreach ($field in 'NAME', 'PASS') {
            $file = Join-Path $directory "$role.$field"
            if (!(Test-Path -LiteralPath $file)) {
                throw 'Run scripts/test-live-roles.ps1 -Setup first.'
            }
            $value = Get-Content -LiteralPath $file | ConvertTo-SecureString
            [Environment]::SetEnvironmentVariable("STEAMAPP_${role}_$field", (ConvertFrom-SecureString $value -AsPlainText), 'Process')
        }
    }
    $env:STEAMAPP_LIVE = '1'
    npm.cmd run test:e2e -- live-roles.spec.ts --workers=1
    exit $LASTEXITCODE
} finally {
    foreach ($role in $roles) {
        Remove-Item "Env:STEAMAPP_${role}_NAME", "Env:STEAMAPP_${role}_PASS" -ErrorAction SilentlyContinue
    }
    Remove-Item Env:STEAMAPP_LIVE -ErrorAction SilentlyContinue
    Pop-Location
}
