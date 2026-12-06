$ErrorActionPreference = 'Stop'
if (-not $env:BOLTAENGI_QA_ROOT) { throw 'Set BOLTAENGI_QA_ROOT to your QA output directory.' }
$repo = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repo
$out = Join-Path (Join-Path $env:BOLTAENGI_QA_ROOT 'runs') ('regression-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $out -Force | Out-Null
$testFiles = @(Get-ChildItem -LiteralPath (Join-Path $repo 'tests') -Filter '*.test.mjs' | ForEach-Object { $_.FullName })
& node --test --test-concurrency=1 @testFiles 2>&1 | Tee-Object -FilePath (Join-Path $out 'node-tests.txt')
$code = $LASTEXITCODE
Write-Output ('QA_RESULTS=' + (Join-Path $out 'node-tests.txt'))
exit $code
