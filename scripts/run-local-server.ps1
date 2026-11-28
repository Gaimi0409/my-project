$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$LogDir = Join-Path $ProjectRoot "logs"
$RunLog = Join-Path $LogDir "server.run.log"

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
Set-Location $ProjectRoot
$env:FORCE_COLOR = "0"
$env:PYTHONIOENCODING = "utf-8"
$env:NODE_DISABLE_COLORS = "1"

function Write-RunLog($Message) {
  $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  Add-Content -LiteralPath $RunLog -Value "[$timestamp] $Message" -Encoding UTF8
}

try {
  Write-RunLog "Starting quote server on http://localhost:3220"
  & node "src/server.js" 2>&1 | Tee-Object -FilePath $RunLog -Append
  $exitCode = if ($LASTEXITCODE -ne $null) { $LASTEXITCODE } else { 0 }
  Write-RunLog "Quote server exited with code $exitCode"
  exit $exitCode
} catch {
  Write-RunLog "Quote server failed: $($_.Exception.Message)"
  throw
}
