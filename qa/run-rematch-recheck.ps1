$ErrorActionPreference = 'Stop'
$scripts = @('run-rematch-browser.ps1', 'run-rematch-unit.ps1')
$failed = $false
foreach ($script in $scripts) {
  Write-Output ('CHECK_START=' + $script)
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot $script)
  $code = $LASTEXITCODE
  Write-Output ('CHECK_EXIT=' + $script + ':' + $code)
  if ($code -ne 0) { $failed = $true }
}
if ($failed) { exit 1 }
exit 0
