# share2pdf control menu: Run / Stop / Logs / Exit
# Compatible with Windows PowerShell 5.1 and PowerShell 7+.
$ErrorActionPreference = 'Stop'
trap { Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }
$AppDir  = $PSScriptRoot
$PidFile = Join-Path $AppDir '.share2pdf.pid'
$LogFile = Join-Path $AppDir 'share2pdf.log'
$Port    = if ($env:PORT) { $env:PORT } else { '3000' }
$Url     = "http://localhost:$Port"
$Host.UI.RawUI.WindowTitle = 'share2pdf'

function Get-AppPid {
    if (-not (Test-Path $PidFile)) { return $null }
    $id = Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($id -notmatch '^\d+$') { return $null }
    if (Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue) { return [int]$id }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue   # stale pid file
    return $null
}

function Test-PortOpen {
    $c = New-Object System.Net.Sockets.TcpClient
    try { $c.Connect('127.0.0.1', [int]$Port); return $true } catch { return $false } finally { $c.Close() }
}

function Start-App {
    param([switch]$Headful)
    if (Get-AppPid) { Write-Host "Already running at $Url" -ForegroundColor Yellow; return }
    foreach ($tool in 'node', 'npm') {
        if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
            Write-Host "$tool was not found. Install Node.js 18 or newer from https://nodejs.org, then try again." -ForegroundColor Red
            return
        }
    }
    if (Test-PortOpen) {
        Write-Host "Port $Port is already in use by another program. Close it, or set a different port with: `$env:PORT=3001" -ForegroundColor Red
        return
    }
    Push-Location $AppDir
    try {
        if (-not (Test-Path (Join-Path $AppDir 'node_modules\puppeteer\package.json'))) {
            Write-Host 'First run: installing dependencies (this downloads Chromium and can take a few minutes)...' -ForegroundColor Cyan
            # Call npm through cmd.exe so Windows uses npm.cmd, not the npm.ps1 wrapper.
            & cmd.exe /c 'npm install --no-audit --no-fund'
            if ($LASTEXITCODE -ne 0) { Write-Host 'npm install failed. See the messages above. You can also open a Command Prompt in this folder and run: npm install' -ForegroundColor Red; return }
        }
        $env:PORT = $Port
        $chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
        if ($chrome -and -not $env:CHROME_PATH) { $env:CHROME_PATH = $chrome }   # prefer the installed Chrome
        if ($Headful) { $env:HEADFUL = '1' } else { Remove-Item Env:HEADFUL -ErrorAction SilentlyContinue }
        # cmd.exe lets us send stdout and stderr to one log file; taskkill /T later stops the whole tree.
        $proc = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'node server.js > "share2pdf.log" 2>&1' `
                              -WorkingDirectory $AppDir -WindowStyle Hidden -PassThru
        $proc.Id | Set-Content $PidFile
    } finally { Pop-Location }

    Write-Host 'Starting' -NoNewline
    for ($i = 0; $i -lt 30; $i++) {
        if (Test-PortOpen) { break }
        if ($proc.HasExited) { break }
        Write-Host '.' -NoNewline; Start-Sleep -Milliseconds 500
    }
    Write-Host ''
    if (Test-PortOpen) {
        Write-Host "Running at $Url" -ForegroundColor Green
        Start-Process $Url
    } else {
        Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
        Write-Host 'The server did not start. Last log lines:' -ForegroundColor Red
        if (Test-Path $LogFile) { Get-Content $LogFile -Tail 15 }
    }
}

function Stop-App {
    $id = Get-AppPid
    if (-not $id) { Write-Host 'Not running.' -ForegroundColor Yellow; return }
    & taskkill.exe /PID $id /T /F | Out-Null
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    Write-Host 'Stopped.' -ForegroundColor Green
}

function Show-Logs {
    if (-not (Test-Path $LogFile)) {
        Write-Host 'No log yet. Choose Run first.' -ForegroundColor Yellow
        return $false
    }
    Write-Host '--- share2pdf.log (live; press any key to return to the menu) ---' -ForegroundColor Cyan
    Get-Content $LogFile -Tail 40
    $pos = (Get-Item $LogFile).Length
    while (-not [Console]::KeyAvailable) {
        Start-Sleep -Milliseconds 400
        $len = (Get-Item $LogFile).Length
        if ($len -lt $pos) { $pos = 0 }              # log was restarted
        if ($len -gt $pos) {
            $fs = [IO.File]::Open($LogFile, 'Open', 'Read', 'ReadWrite')
            try {
                $null = $fs.Seek($pos, 'Begin')
                $text = (New-Object IO.StreamReader($fs)).ReadToEnd()
                $pos = $fs.Position
            } finally { $fs.Dispose() }
            Write-Host $text -NoNewline
        }
    }
    $null = [Console]::ReadKey($true)
    return $true
}

$items = @(
    @{ Key = 'R'; Label = 'Run    start the server and open it in your browser'; Action = 'run'  },
    @{ Key = 'V'; Label = 'Visible run with a visible browser (use if a site shows a bot check)'; Action = 'runv' },
    @{ Key = 'S'; Label = 'Stop   stop the server';                               Action = 'stop' },
    @{ Key = 'L'; Label = 'Logs   watch the server log live';                     Action = 'logs' },
    @{ Key = 'U'; Label = 'Update update dependencies (choose which ones)';       Action = 'update' },
    @{ Key = 'A'; Label = 'About  version and links';                             Action = 'about' },
    @{ Key = 'E'; Label = 'Exit   close this menu';                               Action = 'exit' }
)
$sel = 0

while ($true) {
    Clear-Host
    Write-Host 'share2pdf' -ForegroundColor Cyan
    $id = Get-AppPid
    if ($id) { Write-Host "Status: running at $Url (PID $id)" -ForegroundColor Green }
    else     { Write-Host 'Status: stopped' -ForegroundColor DarkYellow }
    Write-Host ''
    for ($i = 0; $i -lt $items.Count; $i++) {
        $text = "[$($items[$i].Key)] $($items[$i].Label)"
        if ($i -eq $sel) { Write-Host " > $text " -ForegroundColor Black -BackgroundColor Cyan }
        else             { Write-Host "   $text" }
    }
    Write-Host ''
    Write-Host 'Use Up/Down and Enter, or press R, S, L, U, A or E.' -ForegroundColor DarkGray

    $k = [Console]::ReadKey($true)
    $action = $null
    switch ($k.Key.ToString()) {
        'UpArrow'   { $sel = ($sel + $items.Count - 1) % $items.Count }
        'DownArrow' { $sel = ($sel + 1) % $items.Count }
        'Enter'     { $action = $items[$sel].Action }
        default {
            $ch = $k.KeyChar.ToString().ToUpper()
            for ($i = 0; $i -lt $items.Count; $i++) {
                if ($ch -eq $items[$i].Key -or $ch -eq [string]($i + 1)) { $sel = $i; $action = $items[$i].Action }
            }
        }
    }
    if (-not $action) { continue }

    Clear-Host
    try {
        switch ($action) {
            'run'  { Start-App }
            'runv' { Start-App -Headful }
            'stop' { Stop-App }
            'logs' { $viewed = Show-Logs; if ($viewed) { continue } }
            'update' {
                if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Node.js was not found. Install it from https://nodejs.org' -ForegroundColor Red; break }
                if (Get-AppPid) {
                    $a = Read-Host 'The server is running. Stop it before updating? (y = stop and update, Enter = cancel)'
                    if ($a -notmatch '^(y|yes)$') { break }
                    Stop-App; Start-Sleep -Seconds 1
                }
                Push-Location $AppDir
                try { & node cli.js update } finally { Pop-Location }
            }
            'about' {
                $pkgPath = Join-Path $AppDir 'package.json'
                if (Test-Path $pkgPath) {
                    $pkg = Get-Content $pkgPath | ConvertFrom-Json
                    Write-Host ''
                    Write-Host 'share2pdf' -ForegroundColor Cyan -NoNewline
                    Write-Host " v$($pkg.version)" -ForegroundColor DarkGray
                    Write-Host $pkg.description
                    Write-Host ''
                    Write-Host 'Links:' -ForegroundColor Cyan
                    Write-Host '  Repository:    https://github.com/seizue/Share2PDF'
                    Write-Host '  Report issues: https://github.com/seizue/Share2PDF/issues'
                    Write-Host ''
                } else {
                    Write-Host 'package.json not found.' -ForegroundColor Red
                }
            }
            'exit' {
                if (Get-AppPid) {
                    $a = Read-Host 'The server is still running. Stop it before exiting? (y = stop, Enter = leave running)'
                    if ($a -match '^(y|yes)$') { Stop-App; Start-Sleep -Seconds 1 }
                }
                exit
            }
        }
    } catch {
        Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
    }
    Write-Host ''
    Write-Host 'Press any key to return to the menu...' -ForegroundColor DarkGray
    $null = [Console]::ReadKey($true)
}
