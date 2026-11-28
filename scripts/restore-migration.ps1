param(
  [string]$PackageDir = "",
  [string]$ProjectDir = "D:\RemoteQuoteAssistant",
  [string]$DataDriveRoot = "D:\",
  [switch]$SkipSensitiveState,
  [switch]$SkipOutputHistory,
  [switch]$UseBundledNodeModules,
  [switch]$UseBundledCcConnect
)

$ErrorActionPreference = "Stop"

function TextFromCodes([int[]]$Codes) {
  return -join ($Codes | ForEach-Object { [char]$_ })
}

$DirCustomerQuote = TextFromCodes @(23458,25143,25253,20215)
$DirInternalPrice = TextFromCodes @(20869,37096,20215,26684,65288,19981,22806,21457,65289)
$DirQuoteOutput = TextFromCodes @(23458,25143,25253,20215,36755,20986)
$SampleQuery = TextFromCodes @(54,48,50,57,24213,20215,22810,23569)

function Write-Step($Message) {
  Write-Host ""
  Write-Host "==== $Message ===="
}

function Resolve-FullPath([string]$PathValue) {
  if ([string]::IsNullOrWhiteSpace($PathValue)) {
    return ""
  }
  return [System.IO.Path]::GetFullPath($PathValue)
}

function Expand-Zip($ZipPath, $Destination, [switch]$Force) {
  if (-not (Test-Path -LiteralPath $ZipPath)) {
    throw "Zip file not found: $ZipPath"
  }
  if (-not (Test-Path -LiteralPath $Destination)) {
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  }
  Expand-Archive -LiteralPath $ZipPath -DestinationPath $Destination -Force:$Force
}

function Copy-DirectoryContents($Source, $Destination) {
  if (-not (Test-Path -LiteralPath $Source)) {
    return
  }
  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  Get-ChildItem -LiteralPath $Source -Force | Copy-Item -Destination $Destination -Recurse -Force
}

function Backup-IfExists($PathValue) {
  if (-not (Test-Path -LiteralPath $PathValue)) {
    return
  }
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $backup = "$PathValue.bak-$stamp"
  Copy-Item -LiteralPath $PathValue -Destination $backup -Recurse -Force
  Write-Host "Backed up existing path: $backup"
}

function Ensure-Node {
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if (-not $node -or -not $npm) {
    throw "Node.js/npm was not found. Install Node.js LTS first. Minimum Node 20 is required. Download: https://nodejs.org/"
  }
  Write-Host "Node: $(& node --version)"
  Write-Host "npm:  $(& npm --version)"
}

function Install-CcConnect {
  $cmd = Get-Command cc-connect.cmd -ErrorAction SilentlyContinue
  if ($cmd) {
    Write-Host "cc-connect found: $($cmd.Source)"
    return
  }

  if ($UseBundledCcConnect) {
    $bundle = Join-Path $PackageDir "remote-quote-cc-connect.zip"
    if (-not (Test-Path -LiteralPath $bundle)) {
      throw "UseBundledCcConnect was set, but package was not found: $bundle"
    }
    $temp = Join-Path $env:TEMP "remote-quote-cc-connect-restore"
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
    Expand-Zip $bundle $temp -Force
    Copy-DirectoryContents (Join-Path $temp "npm") (Join-Path $env:APPDATA "npm")
    Write-Host "Restored cc-connect from bundled package."
    return
  }

  Write-Host "Installing cc-connect globally..."
  & npm install -g cc-connect@1.3.3-beta.2
}

function Update-CcConnectWorkDir($ConfigPath, $WorkDir) {
  if (-not (Test-Path -LiteralPath $ConfigPath)) {
    return
  }
  $text = Get-Content -Raw -LiteralPath $ConfigPath -Encoding UTF8
  $normalized = $WorkDir.Replace("\", "/")
  $pattern = 'work_dir\s*=\s*"[^"]*"'
  $replacement = 'work_dir = "' + $normalized + '"'
  if ($text -match 'work_dir\s*=') {
    $text = [regex]::Replace($text, $pattern, $replacement)
  } else {
    $text = $text.TrimEnd() + "`r`n" + $replacement + "`r`n"
  }
  Set-Content -LiteralPath $ConfigPath -Value $text -Encoding UTF8
  Write-Host "Updated cc-connect work_dir: $normalized"
}

$PackageDir = if ($PackageDir) { Resolve-FullPath $PackageDir } else { Split-Path -Parent $PSScriptRoot }
$ProjectDir = Resolve-FullPath $ProjectDir
$DataDriveRoot = Resolve-FullPath $DataDriveRoot

Write-Step "Check Node environment"
Ensure-Node

Write-Step "Extract project code"
if (-not (Test-Path -LiteralPath (Join-Path $ProjectDir "package.json"))) {
  Expand-Zip (Join-Path $PackageDir "remote-quote-runner.zip") $ProjectDir -Force
} else {
  Write-Host "Project directory already has package.json; skipping code extraction: $ProjectDir"
}

Write-Step "Extract business data"
Expand-Zip (Join-Path $PackageDir "remote-quote-data.zip") $DataDriveRoot -Force

if (-not $SkipOutputHistory -and (Test-Path -LiteralPath (Join-Path $PackageDir "remote-quote-output-history.zip"))) {
  Write-Step "Restore output history"
  Backup-IfExists (Join-Path (Join-Path $DataDriveRoot "Codex") $DirQuoteOutput)
  Expand-Zip (Join-Path $PackageDir "remote-quote-output-history.zip") $DataDriveRoot -Force
}

Write-Step "Install project dependencies"
Push-Location $ProjectDir
try {
  if ($UseBundledNodeModules -and (Test-Path -LiteralPath (Join-Path $PackageDir "remote-quote-node-modules.zip"))) {
    Expand-Zip (Join-Path $PackageDir "remote-quote-node-modules.zip") $ProjectDir -Force
  } else {
    & npm ci
  }

  if (-not (Test-Path -LiteralPath "config.local.json")) {
    Copy-Item -LiteralPath "config.example.json" -Destination "config.local.json"
  }
} finally {
  Pop-Location
}

if (-not $SkipSensitiveState -and (Test-Path -LiteralPath (Join-Path $PackageDir "remote-quote-local-state.zip"))) {
  Write-Step "Restore Feishu/cc-connect local state"
  $homeCc = Join-Path $env:USERPROFILE ".cc-connect"
  Backup-IfExists $homeCc
  Expand-Zip (Join-Path $PackageDir "remote-quote-local-state.zip") $env:USERPROFILE -Force
  Update-CcConnectWorkDir (Join-Path $homeCc "config.toml") $ProjectDir
}

Write-Step "Install or confirm cc-connect"
Install-CcConnect

Write-Step "Run project checks"
Push-Location $ProjectDir
try {
  & npm run check
  & npm test
  Write-Host ""
  Write-Host "Migration restore completed."
  Write-Host "Start local web tool: npm start"
  Write-Host "Feishu check: npm run check:feishu"
  Write-Host "Dry-run sample: npm run quote-send -- --text `"$SampleQuery`" --dry-run"
  Write-Host "Expected data dirs:"
  Write-Host ("- " + (Join-Path (Join-Path $DataDriveRoot "Codex") $DirCustomerQuote))
  Write-Host ("- " + (Join-Path (Join-Path $DataDriveRoot "Codex") $DirInternalPrice))
} finally {
  Pop-Location
}
