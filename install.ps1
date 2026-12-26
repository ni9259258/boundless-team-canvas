# Boundless one-line installer
# Usage (PowerShell):
#   irm https://raw.githubusercontent.com/ni9259258/boundless-team-canvas/main/install.ps1 | iex
#
# Downloads the latest Boundless-Setup from GitHub Releases, verifies its
# SHA-256 against SHA256SUMS.txt from the same release, then opens the
# installer. If the checksum does not match, nothing is run.

$ErrorActionPreference = 'Stop'
$Repo = 'ni9259258/boundless-team-canvas'

Write-Host "Boundless installer - fetching latest release from $Repo ..."
$headers = @{ 'User-Agent' = 'boundless-install-script' }
$release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $headers

$setup = $release.assets | Where-Object { $_.name -match '^Boundless-Setup-.*\.exe$' } | Select-Object -First 1
$sums  = $release.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' } | Select-Object -First 1
if (-not $setup) { throw "No Boundless-Setup-*.exe asset found in the latest release." }
if (-not $sums)  { throw "No SHA256SUMS.txt asset found in the latest release; refusing to install unverified." }

$tmp = Join-Path $env:TEMP ("boundless-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$setupPath = Join-Path $tmp $setup.name
$sumsPath  = Join-Path $tmp 'SHA256SUMS.txt'

Write-Host "Downloading $($setup.name) ..."
Invoke-WebRequest -Uri $setup.browser_download_url -OutFile $setupPath -Headers $headers
Invoke-WebRequest -Uri $sums.browser_download_url  -OutFile $sumsPath  -Headers $headers

# Verify SHA-256 against SHA256SUMS.txt ("<hash>  <filename>" per line)
$expected = $null
foreach ($line in Get-Content $sumsPath) {
    if ($line -match '^([0-9a-fA-F]{64})\s+\*?(.+)$' -and $Matches[2].Trim() -eq $setup.name) {
        $expected = $Matches[1].ToLower()
        break
    }
}
if (-not $expected) { throw "SHA256SUMS.txt has no entry for $($setup.name); refusing to install unverified." }

$actual = (Get-FileHash -Path $setupPath -Algorithm SHA256).Hash.ToLower()
if ($actual -ne $expected) {
    throw "Checksum mismatch for $($setup.name). Expected $expected, got $actual. Nothing was run."
}
Write-Host "SHA-256 verified: $actual"

Write-Host "Opening installer - pick your install folder there."
Write-Host "Note: SmartScreen may warn about an unknown publisher (unsigned build): More info -> Run anyway."
Start-Process -FilePath $setupPath
