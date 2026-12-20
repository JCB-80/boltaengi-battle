$ErrorActionPreference = 'Stop'
if (-not $env:BOLTAENGI_QA_ROOT) { throw 'Set BOLTAENGI_QA_ROOT to your QA output directory.' }
$repo = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repo
$sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$androidJar = Join-Path $sdk 'platforms\android-36\android.jar'
$aapt2 = Join-Path $sdk 'build-tools\36.0.0\aapt2.exe'
$aapt = Join-Path $sdk 'build-tools\36.0.0\aapt.exe'
$d8 = Join-Path $sdk 'build-tools\36.0.0\d8.bat'
$zipalign = Join-Path $sdk 'build-tools\36.0.0\zipalign.exe'
$out = Join-Path (Join-Path $env:BOLTAENGI_QA_ROOT 'builds') ('multiplayer-unsigned-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
if (Test-Path -LiteralPath $out) { throw 'Output already exists.' }
$classes = Join-Path $out 'classes'
$dex = Join-Path $out 'dex'
$web = Join-Path $out 'assets\web'
New-Item -ItemType Directory -Path $classes, $dex, $web -Force | Out-Null
foreach ($name in @('src', 'styles', 'assets', 'vendor')) {
  Copy-Item -LiteralPath (Join-Path $repo $name) -Destination (Join-Path $web $name) -Recurse
}
foreach ($name in @('index.html', 'privacy.html')) {
  Copy-Item -LiteralPath (Join-Path $repo $name) -Destination (Join-Path $web $name)
}
& $aapt2 compile --dir (Join-Path $repo 'android\app\src\main\res') -o (Join-Path $out 'resources.zip')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $aapt2 link -I $androidJar --manifest (Join-Path $repo 'android\app\src\main\AndroidManifest.xml') -A (Join-Path $out 'assets') -o (Join-Path $out 'unaligned.apk') (Join-Path $out 'resources.zip')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& javac -encoding UTF-8 -source 8 -target 8 -classpath $androidJar -d $classes (Join-Path $repo 'android\app\src\main\java\com\boltaengi\battle\MainActivity.java')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$classFiles = @(Get-ChildItem -LiteralPath $classes -Filter '*.class' -Recurse | ForEach-Object { $_.FullName })
& $d8 --min-api 24 --lib $androidJar --output $dex @classFiles
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Push-Location -LiteralPath $dex
try { & jar uf (Join-Path $out 'unaligned.apk') 'classes.dex' } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python -c "
import zipfile, os
src = os.path.join(r'$out', 'unaligned.apk')
tmp = src + '.tmp'
with zipfile.ZipFile(src, 'r') as zin, zipfile.ZipFile(tmp, 'w') as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        item.filename = item.filename.replace('\\\\', '/')
        zout.writestr(item, data, compress_type=item.compress_type)
os.replace(tmp, src)
"
$apk = Join-Path $out 'boltaengi-multiplayer-unsigned-qa.apk'
& $zipalign -f 4 (Join-Path $out 'unaligned.apk') $apk
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $aapt dump badging $apk | Select-String -Pattern '^package:'
& $aapt dump permissions $apk | Select-String -Pattern 'RECORD_AUDIO'
Get-FileHash -LiteralPath $apk -Algorithm SHA256 | Select-Object Algorithm, Hash
Write-Output ('QA_UNSIGNED_APK=' + $apk)
exit 0
