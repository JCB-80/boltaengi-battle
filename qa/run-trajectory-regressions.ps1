$ErrorActionPreference = 'Stop'
if (-not $env:BOLTAENGI_QA_ROOT) { throw 'Set BOLTAENGI_QA_ROOT to your QA output directory.' }
$out = Join-Path (Join-Path $env:BOLTAENGI_QA_ROOT 'runs') ('trajectory-regression-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $out -Force | Out-Null
$scripts = @('run-trajectory-after.ps1', 'run-aim-browser.ps1', 'run-rematch-browser.ps1')
$failed = $false
foreach ($script in $scripts) {
  Write-Output ('CHECK_START=' + $script)
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot $script) 2>&1 | Tee-Object -FilePath (Join-Path $out ($script + '.txt'))
  $code = $LASTEXITCODE
  Write-Output ('CHECK_EXIT=' + $script + ':' + $code)
  if ($code -ne 0) { $failed = $true }
}
Write-Output ('QA_LOGS=' + $out)
if ($failed) { exit 1 }
exit 0
