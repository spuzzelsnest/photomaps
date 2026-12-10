# Installs photomaps on Windows 10 or 11, and starts it. Run install.cmd (double-click), or:
#
#   powershell -ExecutionPolicy Bypass -File install.ps1              install, start, open in the browser
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Yes         the same, answering yes to every question
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall   stop it and remove the automatic start
#
# What it does, asking first before anything that changes your system:
#   1. Node.js 22.13 or newer: uses the one you have, or installs it with winget, or downloads the
#      official build from nodejs.org into runtime\ in this folder (checked against its checksum)
#   2. exiftool and ffmpeg, with winget
#   3. .env with the default settings (folders are chosen in the app)
#   4. starts photomaps when you log in (a scheduled task, no window)

param([switch]$Yes, [switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$App = Split-Path -Parent $MyInvocation.MyCommand.Path
# The task keeps its first name, so installing again or uninstalling finds an existing install.
$TaskName = 'Photo map'

function Say($text) { Write-Host ""; Write-Host $text -ForegroundColor White }
function Ok($text) { Write-Host "  OK  $text" -ForegroundColor Green }
function Warn($text) { Write-Host "  !   $text" -ForegroundColor Yellow }
function Ask($question) {
	if ($Yes) { return $true }
	$answer = Read-Host "  $question [Y/n]"
	return ($answer -eq '' -or $answer -match '^[Yy]')
}
function Refresh-Path {
	# Programs installed by winget are on the new PATH, not yet in this window's.
	$machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
	$user = [Environment]::GetEnvironmentVariable('Path', 'User')
	$env:Path = "$App\runtime\node;$machine;$user"
}
function Has($command) { return [bool](Get-Command $command -ErrorAction SilentlyContinue) }

Refresh-Path

if ($Uninstall) {
	Say 'Removing the automatic start'
	Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
	Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
	Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
		Where-Object { $_.CommandLine -like "*$App\server.js*" } |
		ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
	Ok 'Stopped. Your photos, settings (.env) and data\ are still here; delete this folder to remove everything.'
	exit 0
}

# ---- 1. Node.js ----
Say '1/4 Node.js'
function Node-Ok {
	if (-not (Has 'node')) { return $false }
	try { return ([version](& node -p 'process.versions.node') -ge [version]'22.13') } catch { return $false }
}

function Install-NodeRuntime {
	# The official Node.js 24 build from nodejs.org, into runtime\node, checked against SHASUMS256.txt.
	$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
	$base = 'https://nodejs.org/dist/latest-v24.x'
	$sums = (Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt").Content
	$line = ($sums -split "`n") | Where-Object { $_ -match "node-v[\d.]+-win-$arch\.zip$" } | Select-Object -First 1
	if (-not $line) { throw "Could not find a Node.js download for win-$arch." }
	$want, $file = $line.Trim() -split '\s+'
	$tmp = Join-Path ([IO.Path]::GetTempPath()) "photomap-$PID"
	New-Item -ItemType Directory -Force $tmp | Out-Null
	Write-Host "  Downloading $file"
	Invoke-WebRequest -UseBasicParsing "$base/$file" -OutFile "$tmp\$file"
	$got = (Get-FileHash "$tmp\$file" -Algorithm SHA256).Hash.ToLower()
	if ($got -ne $want.ToLower()) { Remove-Item -Recurse -Force $tmp; throw 'The download does not match its checksum; stopped.' }
	Expand-Archive "$tmp\$file" -DestinationPath $tmp -Force
	if (Test-Path "$App\runtime\node") { Remove-Item -Recurse -Force "$App\runtime\node" }
	New-Item -ItemType Directory -Force "$App\runtime" | Out-Null
	Move-Item (Join-Path $tmp ($file -replace '\.zip$', '')) "$App\runtime\node"
	Remove-Item -Recurse -Force $tmp
}

if (Node-Ok) {
	Ok "Node.js $(node --version) ($((Get-Command node).Source))"
} elseif ((Has 'winget') -and (Ask 'Install Node.js with winget?')) {
	winget install --id OpenJS.NodeJS.LTS --exact --silent --accept-package-agreements --accept-source-agreements
	Refresh-Path
	if (-not (Node-Ok)) { throw 'Node.js did not install. Close this window, open a new one and run install.cmd again.' }
	Ok "Node.js $(node --version)"
} elseif (Ask "Download Node.js 24 from nodejs.org into $App\runtime (no admin rights needed)?") {
	Install-NodeRuntime
	Refresh-Path
	if (-not (Node-Ok)) { throw 'Node.js did not install.' }
	Ok "Node.js $(node --version) in runtime\"
} else {
	throw 'photomaps needs Node.js 22.13 or newer: https://nodejs.org'
}
$Node = (Get-Command node).Source

# ---- 2. exiftool and ffmpeg ----
Say '2/4 exiftool and ffmpeg'
$missing = @()
if (-not (Has 'exiftool')) { $missing += 'exiftool' }
if (-not (Has 'ffmpeg')) { $missing += 'ffmpeg' }
if ($missing.Count -eq 0) {
	Ok 'exiftool and ffmpeg found'
} elseif (-not (Has 'winget')) {
	Warn "Missing: $($missing -join ', '). Install them (https://exiftool.org, https://ffmpeg.org) and run install.cmd again."
	Warn 'Or install App Installer from the Microsoft Store: it adds winget, which this script uses.'
	exit 1
} elseif (Ask "Install $($missing -join ' and ') with winget?") {
	$ids = @{ exiftool = 'OliverBetz.ExifTool'; ffmpeg = 'Gyan.FFmpeg' }
	foreach ($tool in $missing) {
		winget install --id $ids[$tool] --exact --silent --accept-package-agreements --accept-source-agreements
	}
	Refresh-Path
	if (-not (Has 'exiftool')) { throw 'exiftool did not install. Close this window, open a new one and run install.cmd again.' }
	if (-not (Has 'ffmpeg')) { Warn 'ffmpeg did not install: without it no pictures can be made on Windows.' }
	Ok 'exiftool and ffmpeg installed'
} else {
	throw 'photomaps needs exiftool and ffmpeg. Install them and run install.cmd again.'
}

# ---- 3. settings ----
Say '3/4 Settings'
$envFile = Join-Path $App '.env'
if (Test-Path $envFile) {
	Ok '.env is there (change it on the settings screen)'
} else {
	@(
		'# photomaps settings. The folders are chosen on the settings screen; see .env.example for all options.',
		'HOST=127.0.0.1',
		'PORT=8450',
		'VIDEO_COPIES=1'
	) | Set-Content -Encoding ascii $envFile
	Ok 'Made .env (this computer only, port 8450)'
}
$port = 8450
$portLine = Get-Content $envFile | Where-Object { $_ -match '^\s*PORT\s*=\s*"?(\d+)' } | Select-Object -Last 1
if ($portLine -match '(\d+)') { $port = [int]$Matches[1] }
$scheme = if (Test-Path (Join-Path $App 'cert\https.key')) { 'https' } else { 'http' }
$url = "${scheme}://localhost:$port/"

# ---- 4. start ----
Say '4/4 Start'
if (-not (Ask 'Start photomaps now, and every time you log in?')) {
	Write-Host "  Start it yourself whenever you want it: double-click start.cmd"
	exit 0
}
# conhost --headless runs it without a window (Windows 10 21H2 and newer).
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$Node`" `"$App\server.js`"" -WorkingDirectory $App
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'photomaps server' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Ok "Runs in the background and starts when you log in (Task Scheduler: '$TaskName')"
Write-Host "  Restart: Stop-ScheduledTask '$TaskName'; Start-ScheduledTask '$TaskName'    Stop for good: install.cmd -Uninstall"

# Wait until it answers, then open it.
$up = $false
for ($i = 0; $i -lt 30 -and -not $up; $i++) {
	try {
		$check = @{ UseBasicParsing = $true; TimeoutSec = 2; Uri = $url }
		if ($PSVersionTable.PSVersion.Major -ge 6) { $check.SkipCertificateCheck = $true }
		Invoke-WebRequest @check | Out-Null
		$up = $true
	} catch {
		# A self-signed certificate fails the check on Windows PowerShell 5, but the server is up.
		if ($_.Exception.Response -or $_.Exception.Message -match 'trust|certificate|SSL') { $up = $true } else { Start-Sleep -Milliseconds 500 }
	}
}
if ($up) {
	Say "photomaps is running: $url"
	Start-Process $url
} else {
	Warn "photomaps did not answer on $url yet. Run start.cmd to see why."
	exit 1
}
