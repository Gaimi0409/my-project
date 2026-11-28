$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$StartScript = Join-Path $PSScriptRoot "start-local-server.ps1"
$PowerShellExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$Identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$Administrator = [Security.Principal.WindowsPrincipal]::new($Identity)
if (-not $Administrator.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Run this script from an administrator PowerShell window."
}
if (-not (Test-Path -LiteralPath $StartScript)) {
  throw "The server startup script is missing: $StartScript"
}

$BackupRoot = Join-Path $ProjectRoot ("logs\autostart-backup-" + (Get-Date -Format "yyyyMMdd-HHmmss-fff"))
New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null
foreach ($TaskName in @("RemoteQuoteAssistant AutoStart", "RemoteQuoteAssistant Watchdog")) {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Export-ScheduledTask -TaskName $TaskName |
      Set-Content -LiteralPath (Join-Path $BackupRoot "$TaskName.xml") -Encoding Unicode
  }
}

# S4U runs as the existing account without storing a password or requiring login.
# The web app uses local files; S4U does not provide network-share credentials.
$Principal = New-ScheduledTaskPrincipal -UserId $Identity.Name -LogonType S4U -RunLevel Limited
$Action = New-ScheduledTaskAction -Execute $PowerShellExe `
  -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $StartScript) `
  -WorkingDirectory $ProjectRoot
$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 2) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew

$BootTrigger = New-ScheduledTaskTrigger -AtStartup
$BootTrigger.Delay = "PT30S"
$LogonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $Identity.Name
$LogonTrigger.Delay = "PT30S"
Register-ScheduledTask -TaskName "RemoteQuoteAssistant AutoStart" `
  -Action $Action -Trigger @($BootTrigger, $LogonTrigger) -Settings $Settings -Principal $Principal `
  -Description "Start the local quote website at boot and login, without requiring an interactive session." `
  -Force | Out-Null

# Omitting RepetitionDuration keeps the watchdog active indefinitely.
$WatchdogTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName "RemoteQuoteAssistant Watchdog" `
  -Action $Action -Trigger $WatchdogTrigger -Settings $Settings -Principal $Principal `
  -Description "Check the local quote website every minute indefinitely and start it if unavailable." `
  -Force | Out-Null

Start-ScheduledTask -TaskName "RemoteQuoteAssistant AutoStart"
Write-Output "Auto-start installed. Task backups: $BackupRoot"
Write-Output "Website: http://localhost:3220"
