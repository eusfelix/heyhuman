# HeyHuman Local - instalare cu o comanda (Windows, PowerShell):
#   irm https://github.com/eusfelix/heyhuman/releases/latest/download/install.ps1 | iex
#
# Descarca heyhuman-local-windows-x64.exe din ULTIMUL release, verifica SHA-256 fata de SHA256SUMS.txt din acelasi
# release, il pune in %USERPROFILE%\.heyhuman-local\bin si il porneste (se deschide GUI-ul in browser).
# Descarcat din PowerShell, fisierul nu primeste marcajul "Mark of the Web" -> fara avertismentul SmartScreen.
# Env: HEYHUMAN_HOME, HEYHUMAN_REPO, HEYHUMAN_RELEASE_BASE (doar pentru teste), HEYHUMAN_NO_START=1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$repo = if ($env:HEYHUMAN_REPO) { $env:HEYHUMAN_REPO } else { 'eusfelix/heyhuman' }
$base = if ($env:HEYHUMAN_RELEASE_BASE) { $env:HEYHUMAN_RELEASE_BASE } else { "https://github.com/$repo/releases/latest/download" }
$data = if ($env:HEYHUMAN_HOME) { $env:HEYHUMAN_HOME } else { Join-Path $env:USERPROFILE '.heyhuman-local' }
$name = 'heyhuman-local-windows-x64.exe'   # pe Windows ARM ruleaza prin emulare x64
if (-not $env:HEYHUMAN_RELEASE_BASE -and -not $base.StartsWith('https://')) { throw 'adresa de descarcare trebuie sa fie https' }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("heyhuman-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  Write-Host "-> descarc $name ..."
  Invoke-WebRequest "$base/SHA256SUMS.txt" -OutFile (Join-Path $tmp 'SHA256SUMS.txt') -UseBasicParsing
  Invoke-WebRequest "$base/$name" -OutFile (Join-Path $tmp $name) -UseBasicParsing

  $line = Get-Content (Join-Path $tmp 'SHA256SUMS.txt') | Where-Object { ($_ -split '\s+', 2)[1] -replace '^\*', '' -eq $name } | Select-Object -First 1
  if (-not $line) { throw "$name nu apare in SHA256SUMS.txt" }
  $want = ($line -split '\s+')[0].ToLower()
  $got = (Get-FileHash (Join-Path $tmp $name) -Algorithm SHA256).Hash.ToLower()
  if ($want -ne $got) { throw "SHA-256 nu corespunde (asteptat $want, primit $got) - nu instalez" }
  Write-Host 'OK SHA-256 verificat'

  $bin = Join-Path $data 'bin\heyhuman-local.exe'
  New-Item -ItemType Directory -Force -Path (Join-Path $data 'bin'), (Join-Path $data 'logs') | Out-Null
  $pidFile = Join-Path $data 'heyhuman-local.pid'
  if (Test-Path $pidFile) {
    $old = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($old -match '^\d+$') { Stop-Process -Id ([int]$old) -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1 }
  }
  # un .exe care ruleaza nu se poate suprascrie, dar se poate redenumi
  if (Test-Path $bin) { Move-Item -Force $bin "$bin.old" -ErrorAction SilentlyContinue }
  Move-Item -Force (Join-Path $tmp $name) $bin
  Remove-Item "$bin.old" -Force -ErrorAction SilentlyContinue
  Write-Host "OK instalat: $bin ($(& $bin --version))"

  if ($env:HEYHUMAN_NO_START -ne '1') {
    Write-Host '-> pornesc HeyHuman (se deschide GUI-ul: http://127.0.0.1:3939/)'
    Start-Process -FilePath $bin -ArgumentList '--open' -WindowStyle Hidden
    Write-Host '  Pornire automata la restart: din GUI -> Autostart.'
  }
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
