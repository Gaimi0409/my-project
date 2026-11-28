$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$LogDir = Join-Path $ProjectRoot "logs"
$OutLog = Join-Path $LogDir "server.out.log"
$ErrLog = Join-Path $LogDir "server.err.log"
$StartLog = Join-Path $LogDir "server.start.log"
$Port = 3220
$LocalUrl = "http://localhost:$Port/api/config"
$FirewallRuleName = "客户报价助手 $Port"

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

function Write-StartLog($Message) {
  $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  Add-Content -LiteralPath $StartLog -Value "[$timestamp] $Message" -Encoding UTF8
}

function Test-QuoteServer {
  try {
    $response = Invoke-WebRequest -UseBasicParsing $LocalUrl -TimeoutSec 3
    return $response.StatusCode -eq 200
  } catch {
    return $false
  }
}

function Ensure-FirewallRule {
  try {
    $existing = Get-NetFirewallRule -DisplayName $FirewallRuleName -ErrorAction SilentlyContinue
    if ($existing) {
      $existing | Set-NetFirewallRule -Enabled True -Direction Inbound -Action Allow -Profile Private,Domain | Out-Null
      Get-NetFirewallPortFilter -AssociatedNetFirewallRule $existing |
        Set-NetFirewallPortFilter -Protocol TCP -LocalPort $Port | Out-Null
      Write-StartLog "Firewall rule is ready for TCP $Port."
      return
    }

    New-NetFirewallRule `
      -DisplayName $FirewallRuleName `
      -Direction Inbound `
      -Action Allow `
      -Protocol TCP `
      -LocalPort $Port `
      -Profile Private,Domain | Out-Null
    Write-StartLog "Firewall rule created for TCP $Port."
  } catch {
    Write-StartLog "Firewall rule could not be updated: $($_.Exception.Message)"
  }
}

Ensure-FirewallRule

if (Test-QuoteServer) {
  Write-StartLog "Quote server already healthy."
  exit 0
}

$nodeCommand = Get-Command "node.exe" -ErrorAction SilentlyContinue
$nodeExe = if ($nodeCommand) { $nodeCommand.Source } else { Join-Path $env:ProgramFiles "nodejs\node.exe" }
if (-not (Test-Path -LiteralPath $nodeExe)) {
  Write-StartLog "Node.js was not found."
  throw "Node.js was not found."
}

Write-StartLog "Starting detached hidden quote server."
Start-Process `
  -FilePath $nodeExe `
  -ArgumentList "src/server.js" `
  -WorkingDirectory $ProjectRoot `
  -WindowStyle Hidden `
  -RedirectStandardOutput $OutLog `
  -RedirectStandardError $ErrLog

for ($index = 0; $index -lt 15; $index += 1) {
  Start-Sleep -Seconds 1
  if (Test-QuoteServer) {
    Write-StartLog "Quote server is healthy."
    exit 0
  }
}

Write-StartLog "Quote server did not become healthy within 15 seconds."
exit 1
