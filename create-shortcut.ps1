# Creates a "share2pdf" shortcut (Desktop + this folder) that opens the menu in PowerShell.
# Easiest way to run it: double-click create-shortcut.bat
try {
    $ErrorActionPreference = 'Stop'
    $dir = $PSScriptRoot
    if (-not (Test-Path (Join-Path $dir 'menu.ps1'))) { throw "menu.ps1 was not found next to this script ($dir). Unzip the whole folder first." }

    Get-ChildItem $dir -Filter '*.ps1' | Unblock-File -ErrorAction SilentlyContinue   # clear "downloaded from the internet" flag

    $ps    = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $shell = New-Object -ComObject WScript.Shell
    $targets = @(
        (Join-Path ([Environment]::GetFolderPath('Desktop')) 'share2pdf.lnk'),   # follows OneDrive-redirected Desktops
        (Join-Path $dir 'share2pdf.lnk')                                          # fallback copy inside the folder
    )
    foreach ($path in $targets) {
        try {
            $lnk = $shell.CreateShortcut($path)
            $lnk.TargetPath       = $ps
            $lnk.Arguments        = "-NoProfile -ExecutionPolicy Bypass -File `"$dir\menu.ps1`""
            $lnk.WorkingDirectory = $dir
            $icon = Join-Path $dir 'share2pdf.ico'                      # the blue share2pdf document icon
            if (Test-Path $icon) { $lnk.IconLocation = "$icon,0" } else { $lnk.IconLocation = "$ps,0" }
            $lnk.Description      = 'share2pdf: Run / Stop / Logs'
            $lnk.WindowStyle      = 1
            $lnk.Save()
            if (Test-Path $path) { Write-Host "Created: $path" -ForegroundColor Green }
            else { Write-Host "Could not create: $path" -ForegroundColor Yellow }
        } catch {
            Write-Host "Could not create $path : $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
    Write-Host ''
    Write-Host 'Done. Double-click the share2pdf shortcut to open the menu.' -ForegroundColor Cyan
} catch {
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
}
Read-Host 'Press Enter to close'
