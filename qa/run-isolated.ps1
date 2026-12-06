$ErrorActionPreference = 'Stop'
if (-not $env:BOLTAENGI_QA_ROOT) { throw 'Set BOLTAENGI_QA_ROOT to your QA output directory.' }
if (-not $env:BOLTAENGI_THREE_DIR) { throw 'Set BOLTAENGI_THREE_DIR to the local Three.js package.' }
$repo = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repo
$rev = (& git --no-optional-locks rev-parse HEAD).Trim()
if ($rev -ne 'cdd251582812d4198439ee783a8942add04bc6b1') { throw 'QA source revision changed; refusing to run.' }
$matter = Join-Path $repo 'node_modules\matter-js\package.json'
if (!(Test-Path -LiteralPath $matter)) { throw 'Isolated matter-js dependency is missing.' }
$version = (Get-Content -LiteralPath $matter -Raw | ConvertFrom-Json).version
if ($version -ne '0.20.0') { throw "Unexpected matter-js version: $version" }
$three = (Join-Path $env:BOLTAENGI_THREE_DIR 'package.json')
if (!(Test-Path -LiteralPath $three) -or (Get-Content -LiteralPath $three -Raw | ConvertFrom-Json).version -ne '0.164.1') { throw 'Pinned Three.js fixture is missing.' }
$outRoot = (Join-Path $env:BOLTAENGI_QA_ROOT 'runs')
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$env:BOLTAENGI_QA_OUT = Join-Path $outRoot "main-cdd2515-$stamp"
New-Item -ItemType Directory -Path $env:BOLTAENGI_QA_OUT -Force | Out-Null
& 'python' (Join-Path $PSScriptRoot 'battle_ui.py')
exit $LASTEXITCODE
