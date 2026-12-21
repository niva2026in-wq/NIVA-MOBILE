param(
    [string]$Aab = "c:\Projects\demo\dist\NIVA-Customer-Production.aab"
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($Aab)

# Extract JS bundle + app.config
$bundleOut = "$env:TEMP\niva_verify_bundle.bin"
$configOut = "$env:TEMP\niva_verify_app.config"
foreach ($pair in @(@('base/assets/index.android.bundle', $bundleOut), @('base/assets/app.config', $configOut))) {
    $e = $zip.Entries | Where-Object { $_.FullName -eq $pair[0] }
    if ($e) { $s = $e.Open(); $fs = [System.IO.File]::Create($pair[1]); $s.CopyTo($fs); $fs.Close(); $s.Close() }
}

Write-Output "=== ABIs present ==="
$zip.Entries | Where-Object { $_.FullName -match '^base/lib/' } | ForEach-Object { ($_.FullName -split '/')[2] } | Sort-Object -Unique

Write-Output "=== Hermes engine present ==="
($zip.Entries | Where-Object { $_.FullName -match 'libhermes\.so$' } | Measure-Object).Count

Write-Output "=== Customer resources (icon/splash) present ==="
$zip.Entries | Where-Object { $_.FullName -match 'res/.*(ic_launcher|splash)' } | ForEach-Object { $_.FullName } | Select-Object -First 4
$zip.Dispose()

Write-Output ""
Write-Output "=== app.config version/package ==="
if (Test-Path $configOut) {
    $cfg = Get-Content $configOut -Raw
    foreach ($k in @('"name"', '"slug"', '"version"', '"package"', '"versionCode"')) {
        $m = [regex]::Match($cfg, [regex]::Escape($k) + '\s*:\s*("?[^",}]+"?)')
        if ($m.Success) { "{0,-14} : {1}" -f $k, $m.Groups[1].Value }
    }
}

Write-Output ""
Write-Output "=== URL strings in JS bundle ==="
$bytes = [System.IO.File]::ReadAllBytes($bundleOut)
$text = [System.Text.Encoding]::ASCII.GetString($bytes)
foreach ($pat in @('niva-backend.vercel.app', 'nznofcpwjlidmlbkvwtg.supabase.co', 'localhost', '127.0.0.1', '10.0.2.2')) {
    $count = ([regex]::Matches($text, [regex]::Escape($pat))).Count
    "{0,-40} : {1} occurrence(s)" -f $pat, $count
}
