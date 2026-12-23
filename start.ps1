$ErrorActionPreference = 'Stop'
$serviceUrl = 'http://127.0.0.1:18788'
try {
    $health = Invoke-RestMethod "$serviceUrl/api/health" -TimeoutSec 2
    if ($health.app -eq 'kline30') { Write-Host "K line service: $serviceUrl"; exit 0 }
} catch { }
$cachePath = Join-Path $PSScriptRoot '.cache'
New-Item -ItemType Directory -Path $cachePath -Force | Out-Null
$pythonPath = (Get-Command python -ErrorAction Stop).Source
$serverPath = Join-Path $PSScriptRoot 'backend\server.py'
$serverProcess = Start-Process -FilePath $pythonPath -ArgumentList @('-X', 'utf8', '-u', ('"' + $serverPath + '"'), '--port', '18788') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $cachePath 'server.log') -RedirectStandardError (Join-Path $cachePath 'server-error.log') -PassThru
for ($attempt = 0; $attempt -lt 20; $attempt++) {
    Start-Sleep -Milliseconds 250
    try {
        $health = Invoke-RestMethod "$serviceUrl/api/health" -TimeoutSec 1
        if ($health.app -eq 'kline30') {
            Set-Content -LiteralPath (Join-Path $cachePath 'server.pid') -Value $serverProcess.Id
            Write-Host "K line service: $serviceUrl"
            exit 0
        }
    } catch { }
    if ($serverProcess.HasExited) { break }
}
if (-not $serverProcess.HasExited) {
    Stop-Process -Id $serverProcess.Id -Force -ErrorAction SilentlyContinue
}
throw 'Service failed to start. Check .cache/server-error.log.'
