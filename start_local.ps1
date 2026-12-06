# Sovereign Local Orchestration Script (PowerShell)
Write-Host "--- Starting Sovereign Local Suite ---" -ForegroundColor Cyan

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

if (-not (Test-Path "logs")) {
    New-Item -ItemType Directory -Path "logs" | Out-Null
}

$port = if ($env:PORT) { $env:PORT } else { "8787" }

# Non-destructive port check
try {
    $tcp = New-Object System.Net.Sockets.TcpClient
    $tcp.Connect("127.0.0.1", [int]$port)
    $tcp.Close()
    Write-Warning "Port $port appears to be in use. Please verify no conflicting service is running."
} catch {
    # Port is free, expected healthy condition
}

# 1. Continuous Ingestion (CLI backfill daemon)
Write-Host "[1/2] Starting Data Ingestor (CLI backfill daemon)..."
Start-Process powershell.exe -ArgumentList "-NoExit", "-Command", "node frontend/cli/main.ts backfill-daemon --interval-secs 1800"

# 2. Web API & Dashboard
Write-Host "[2/2] Starting Web API & Dashboard..."
Start-Process powershell.exe -ArgumentList "-NoExit", "-Command", "node backend/api/app.ts"

Write-Host "`nAll systems launched." -ForegroundColor Green
Write-Host "Dashboard: http://localhost:$port"
