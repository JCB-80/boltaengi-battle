param(
  [int]$VersionCode = 6,
  [string]$VersionName = "2.1.0"
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repo

# Update AndroidManifest.xml versionCode & versionName
$manifestPath = Join-Path $repo 'android\app\src\main\AndroidManifest.xml'
$manifestXml = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8
$manifestXml = $manifestXml -replace 'android:versionCode="\d+"', ('android:versionCode="' + $VersionCode + '"')
$manifestXml = $manifestXml -replace 'android:versionName="[^"]+"', ('android:versionName="' + $VersionName + '"')
[System.IO.File]::WriteAllText($manifestPath, $manifestXml, (New-Object System.Text.UTF8Encoding($false)))

$sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$androidJar = Join-Path $sdk 'platforms\android-36\android.jar'
$aapt2 = Join-Path $sdk 'build-tools\36.0.0\aapt2.exe'
$aapt = Join-Path $sdk 'build-tools\36.0.0\aapt.exe'
$d8 = Join-Path $sdk 'build-tools\36.0.0\d8.bat'
$zipalign = Join-Path $sdk 'build-tools\36.0.0\zipalign.exe'
$apksigner = Join-Path $sdk 'build-tools\36.0.0\apksigner.bat'
$bundletool = 'E:\antigravity_work\ziggl\release\bundletool.jar'
$ks = 'H:\내 드라이브\20.스크래핑\구글안티그레비티작업용\PlayConsole_Keys\radam-upload-v2.jks'
$ksAlias = 'radam-upload-v2'
$ksPass = '@!@Tjgud6645'

$buildRoot = Join-Path $repo 'build_out'
$work = Join-Path $buildRoot ('work_vc' + $VersionCode)
if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
$classes = Join-Path $work 'classes'
$dex = Join-Path $work 'dex'
$web = Join-Path $work 'assets\web'
New-Item -ItemType Directory -Path $classes, $dex, $web -Force | Out-Null

foreach ($name in @('src', 'styles', 'assets', 'vendor')) {
  Copy-Item -LiteralPath (Join-Path $repo $name) -Destination (Join-Path $web $name) -Recurse
}
foreach ($name in @('index.html', 'privacy.html')) {
  Copy-Item -LiteralPath (Join-Path $repo $name) -Destination (Join-Path $web $name)
}

Write-Host "[1/6] Compiling resources & Java sources..."
& $aapt2 compile --dir (Join-Path $repo 'android\app\src\main\res') -o (Join-Path $work 'res.zip')
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

& javac -encoding UTF-8 -source 8 -target 8 -classpath $androidJar -d $classes (Join-Path $repo 'android\app\src\main\java\com\boltaengi\battle\MainActivity.java')
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

$classFiles = @(Get-ChildItem -LiteralPath $classes -Filter '*.class' -Recurse | ForEach-Object { $_.FullName })
& $d8 --min-api 24 --lib $androidJar --output $dex @classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "[2/6] Building & normalizing APK..."
$unalignedApk = Join-Path $work 'unaligned.apk'
$alignedApk = Join-Path $work 'aligned.apk'
$signedApk = Join-Path $buildRoot ("boltaengi-battle-v${VersionName}-vc${VersionCode}.apk")
if (Test-Path -LiteralPath $signedApk) { Remove-Item -LiteralPath $signedApk -Force }

& $aapt2 link -I $androidJar --manifest $manifestPath -A (Join-Path $work 'assets') -o $unalignedApk (Join-Path $work 'res.zip')
if ($LASTEXITCODE -ne 0) { throw "aapt2 link apk failed" }

Push-Location -LiteralPath $dex
try { & jar uf $unalignedApk 'classes.dex' } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw "jar uf classes.dex failed" }

python -c "
import zipfile, os
src = r'$unalignedApk'
tmp = src + '.tmp'
with zipfile.ZipFile(src, 'r') as zin, zipfile.ZipFile(tmp, 'w') as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        item.filename = item.filename.replace('\\', '/')
        zout.writestr(item, data, compress_type=item.compress_type)
os.replace(tmp, src)
"
if ($LASTEXITCODE -ne 0) { throw "APK slash normalize failed" }

& $zipalign -f 4 $unalignedApk $alignedApk
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "[3/6] Signing & verifying APK..."
& $apksigner sign --ks $ks --ks-key-alias $ksAlias --ks-pass ("pass:" + $ksPass) --key-pass ("pass:" + $ksPass) --out $signedApk $alignedApk
if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed" }
& $apksigner verify --print-certs $signedApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

Write-Host "[4/6] Linking proto APK & assembling AAB base module..."
$protoApk = Join-Path $work 'proto.apk'
$baseZip = Join-Path $work 'base.zip'
$signedAab = Join-Path $buildRoot ("boltaengi-battle-v${VersionName}-vc${VersionCode}.aab")
if (Test-Path -LiteralPath $signedAab) { Remove-Item -LiteralPath $signedAab -Force }

& $aapt2 link --proto-format -I $androidJar --manifest $manifestPath -A (Join-Path $work 'assets') -o $protoApk (Join-Path $work 'res.zip')
if ($LASTEXITCODE -ne 0) { throw "aapt2 proto link failed" }

$dexFile = Join-Path $dex 'classes.dex'
python -c "
import zipfile
proto = r'$protoApk'
dex_path = r'$dexFile'
base_zip = r'$baseZip'
with zipfile.ZipFile(proto, 'r') as zin, zipfile.ZipFile(base_zip, 'w', compression=zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        name = item.filename.replace('\\', '/')
        data = zin.read(item.filename)
        if name == 'AndroidManifest.xml':
            out_name = 'manifest/AndroidManifest.xml'
        else:
            out_name = name
        zi = zipfile.ZipInfo(out_name)
        zi.compress_type = item.compress_type
        zout.writestr(zi, data, compress_type=item.compress_type)
    zout.write(dex_path, 'dex/classes.dex')
"
if ($LASTEXITCODE -ne 0) { throw "base.zip creation failed" }

Write-Host "[5/6] Building & signing AAB with bundletool + jarsigner..."
& java -jar $bundletool build-bundle --modules=$baseZip --output=$signedAab
if ($LASTEXITCODE -ne 0) { throw "bundletool build-bundle failed" }

& jarsigner -keystore $ks -storepass $ksPass -keypass $ksPass -sigalg SHA256withRSA -digestalg SHA-256 $signedAab $ksAlias
if ($LASTEXITCODE -ne 0) { throw "jarsigner failed" }

Write-Host "[6/6] Validating AAB..."
& java -jar $bundletool validate --bundle=$signedAab
if ($LASTEXITCODE -ne 0) { throw "bundletool validate failed" }

& $aapt dump badging $signedApk | Select-String -Pattern '^package:'
Write-Host ("SUCCESS_APK=" + $signedApk)
Write-Host ("SUCCESS_AAB=" + $signedAab)
