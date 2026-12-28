$ErrorActionPreference = 'Stop'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$app = Resolve-Path 'release/windows/win-unpacked/TabletControl.exe'
$env:TABLET_BIND = '127.0.0.1'
$storage = Join-Path ([System.IO.Path]::GetTempPath()) ('TabletControl-CI-' + [guid]::NewGuid().ToString('N'))
$env:TABLET_PAIRING_DIR = Join-Path $storage 'Pairings'
$env:TABLET_WEB_SESSION_DIR = Join-Path $storage 'WebSessions'
$ports = @(4175, 4176)
foreach ($port in $ports) {
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
        throw "Smoke-test port $port already in use"
    }
}
$appProcess = Start-Process -FilePath $app.Path -PassThru
try {
    $ready = $false
    for ($attempt = 0; $attempt -lt 30 -and -not $ready; $attempt++) {
        $appProcess.Refresh()
        if ($appProcess.HasExited) { throw 'The packaged app exited before startup.' }
        try {
            $hostState = Invoke-RestMethod -Uri 'http://127.0.0.1:4175/api/session' -TimeoutSec 2
            $guestState = Invoke-RestMethod -Uri 'http://127.0.0.1:4176/api/session' -TimeoutSec 2
            $ready = ($hostState.role -eq 'host' -and $guestState.role -eq 'guest')
        } catch {
            Start-Sleep -Milliseconds 350
        }
    }
    if (-not $ready) { throw 'The bundled host and tablet endpoints did not start.' }
    foreach ($port in $ports) {
        $listener = Get-NetTCPConnection -State Listen -LocalPort $port
        if (@($listener).Count -ne 1 -or $listener.LocalAddress -ne '127.0.0.1') {
            throw "Smoke-test port $port was not restricted to loopback."
        }
    }
    $editor = Invoke-WebRequest -Uri 'http://127.0.0.1:4175/' -UseBasicParsing -TimeoutSec 5
    if ($editor.StatusCode -ne 200 -or $editor.Content -notmatch '/assets/index-[^" ]+\.js') {
        throw 'The editor assets were not served.'
    }
    # Give Electron a chance to create and load the actual editor window.
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        $appProcess.Refresh()
        if ($appProcess.MainWindowTitle -eq 'TabletControl') { break }
        Start-Sleep -Milliseconds 250
    }
    $appProcess.Refresh()
    if ($appProcess.MainWindowTitle -ne 'TabletControl') { throw 'The editor window did not finish loading.' }
    if (-not $appProcess.CloseMainWindow() -or -not $appProcess.WaitForExit(15000)) {
        throw 'The app did not shut down when the main window closed.'
    }
    foreach ($port in $ports) {
        if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
            throw "Smoke-test port $port still listening after shutdown"
        }
    }
    Write-Output 'Windows package: editor loaded, management stayed local, and both ports closed on exit.'
} finally {
    if (-not $appProcess.HasExited) { Stop-Process -Id $appProcess.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $storage -Recurse -Force -ErrorAction SilentlyContinue
}
