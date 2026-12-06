$ErrorActionPreference = 'Stop'
if (-not $env:BOLTAENGI_QA_ROOT) { throw 'Set BOLTAENGI_QA_ROOT to your QA output directory.' }
if (-not $env:BOLTAENGI_THREE_DIR) { throw 'Set BOLTAENGI_THREE_DIR to the local Three.js package.' }
$repo = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repo
$env:BOLTAENGI_THREE_DIR = $env:BOLTAENGI_THREE_DIR
$env:BOLTAENGI_CAPTURE_STAGE = 'before'
$env:BOLTAENGI_QA_OUT = Join-Path (Join-Path $env:BOLTAENGI_QA_ROOT 'runs') ('trajectory-before-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $env:BOLTAENGI_QA_OUT -Force | Out-Null
& 'python' (Join-Path $repo 'tests\verify-projectile-visual.py')
exit $LASTEXITCODE
