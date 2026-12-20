param([switch]$SkipInstall)
. (Join-Path $PSScriptRoot 'env.ps1')
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
 if (!$SkipInstall) {
   npm.cmd ci --no-audit --no-fund
   if ($LASTEXITCODE) { throw 'npm ci failed' }
 }
 npm.cmd run desktop -- --bundles nsis
 if ($LASTEXITCODE) { throw 'Windows build failed' }
 $stamp = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow,'China Standard Time').ToString('yyyyMMdd-HHmmss')
 $version=(Get-Content -Raw (Join-Path $root package.json) | ConvertFrom-Json).version
 $setup = Get-ChildItem (Join-Path $env:CARGO_TARGET_DIR 'release/bundle/nsis') -Filter "*${version}*x64*setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
 if (!$setup) {throw 'NSIS output missing'}
 $dest=New-Item (Join-Path $root release) -ItemType Directory -Force
 $output=Join-Path $dest.FullName "CodexSkin-$version-windows-x64-setup-$stamp.exe"
 Copy-Item -LiteralPath $setup.FullName -Destination $output
 Get-FileHash $output
} finally { Pop-Location }
