$ErrorActionPreference = 'Stop'
$bundle = "$env:TEMP\niva_index.android.bundle"
$bytes = [System.IO.File]::ReadAllBytes($bundle)
$text = [System.Text.Encoding]::ASCII.GetString($bytes)

foreach ($pat in @('localhost', '127.0.0.1')) {
    Write-Output ("################ context for: " + $pat + " ################")
    $idx = 0
    while (($idx = $text.IndexOf($pat, $idx)) -ge 0) {
        $start = [Math]::Max(0, $idx - 70)
        $len = [Math]::Min(150, $text.Length - $start)
        $snippet = $text.Substring($start, $len)
        # keep only printable chars for readability
        $clean = ($snippet -replace '[^\x20-\x7E]', '.')
        Write-Output ("  @${idx}: ..." + $clean + "...")
        $idx += $pat.Length
    }
    Write-Output ""
}
