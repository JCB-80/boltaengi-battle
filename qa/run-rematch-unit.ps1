$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
& node --test tests/rematch-flow.test.mjs
exit $LASTEXITCODE
