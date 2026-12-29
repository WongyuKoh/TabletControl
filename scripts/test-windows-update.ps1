$ErrorActionPreference = 'Stop'
# This really installs and replaces TabletControl. Never run it on a user's Windows PC.
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or -not $env:RUNNER_TEMP) {
    throw 'The installer update test requires a disposable GitHub-hosted Windows runner.'
}
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$version = (Get-Content 'package.json' -Raw | ConvertFrom-Json).version
$assetName = "TabletControl-$version-windows-x64-setup.exe"
$installer = Get-Item -LiteralPath "release/windows/$assetName"
$storage = Join-Path $env:RUNNER_TEMP ('TabletControl-update-' + [guid]::NewGuid().ToString('N'))
$installed = Join-Path $storage 'Install folder'
$exe = Join-Path $installed 'TabletControl.exe'
$runtime = Join-Path $installed 'resources/app-runtime'
$env:TABLET_BIND = '127.0.0.1'
$env:TABLET_PAIRING_DIR = Join-Path $storage 'Pairings'
$env:TABLET_WEB_SESSION_DIR = Join-Path $storage 'WebSessions'
$base = 'http://127.0.0.1:4175/api'

function Wait-ForVersion($expected, [int]$seconds) {
    $end = [DateTime]::UtcNow.AddSeconds($seconds)
    do {
        try { $state = Invoke-RestMethod -Uri "$base/session" -TimeoutSec 2 } catch { $state = $null }
        if ($state.role -eq 'host' -and $state.appUpdate.currentVersion -eq $expected) {
            if ($expected -ne '0.0.0' -or $state.appUpdate.status -eq 'available') { return $state }
        }
        Start-Sleep -Milliseconds 350
    } while ([DateTime]::UtcNow -lt $end)
    throw "The app did not report version $expected. Last state: $($state.appUpdate | ConvertTo-Json -Compress)"
}

try {
    foreach ($port in @(4175, 4176)) {
        if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
            throw "Update-test port $port already in use."
        }
    }
    # NSIS requires that /D= be the last parameter and that its value is not quoted.
    $first = Start-Process -FilePath $installer.FullName -ArgumentList "/S /D=$installed" -PassThru
    if (-not $first.WaitForExit(90000) -or $first.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $exe)) {
        throw 'The first installation failed.'
    }

    # Only the disposable installed copy presents an older version and a fake release response.
    # The updater still downloads, hashes and launches the unmodified candidate installer.
    $packagePath = Join-Path $runtime 'package.json'
    $package = Get-Content -LiteralPath $packagePath -Raw | ConvertFrom-Json
    $package.version = '0.0.0'
    [IO.File]::WriteAllText($packagePath, ($package | ConvertTo-Json -Depth 20))
    $manifest = @{
        tag_name = "v$version"
        assets = @(@{
            name = $assetName
            size = $installer.Length
            digest = 'sha256:' + (Get-FileHash -Algorithm SHA256 -LiteralPath $installer.FullName).Hash.ToLowerInvariant()
        })
    } | ConvertTo-Json -Depth 5 -Compress
    $path = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($installer.FullName))
    $updater = Join-Path $runtime 'server/app-update.mjs'
    $original = [IO.File]::ReadAllText($updater)
    if (-not $original.Contains('fetchImpl = fetch,')) { throw 'The fixture cannot inject release responses.' }
    $fixture = @"
import { createReadStream } from 'node:fs'
const manifest = $manifest
const installerPath = Buffer.from('$path', 'base64').toString('utf8')
async function fixtureFetch(url) {
  if (url === 'https://api.github.com/repos/WongyuKoh/TabletControl/releases/latest') return Response.json(manifest)
  if (url === 'https://github.com/WongyuKoh/TabletControl/releases/download/' + manifest.tag_name + '/' + manifest.assets[0].name)
    return new Response(Readable.toWeb(createReadStream(installerPath)))
  throw Error('Unexpected fixture URL')
}
"@
    [IO.File]::WriteAllText($updater, $fixture + "`n" + $original.Replace('fetchImpl = fetch,', 'fetchImpl = fixtureFetch,'))
    $old = Start-Process -FilePath $exe -WorkingDirectory $installed -PassThru
    $before = Wait-ForVersion '0.0.0' 40
    if ($before.appUpdate.latestVersion -ne $version) { throw 'The candidate was not offered.' }

    $update = Invoke-RestMethod -Uri "$base/app-update" -Method Post -Headers @{ Authorization = "Bearer $($before.token)" } -TimeoutSec 10
    if ($update.status -ne 'downloading') { throw 'The update did not begin downloading.' }
    if (-not $old.WaitForExit(90000)) { throw 'The old app did not exit for installation.' }
    $after = Wait-ForVersion $version 90
    if ($before.token -eq $after.token -or [IO.File]::ReadAllText($updater) -cne $original) {
        throw 'The update did not replace and restart the installed app.'
    }
    Write-Output "Windows auto-update: verified setup, installed in place, and restarted as $version."
} finally {
    foreach ($process in (Get-Process -Name 'TabletControl' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })) {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $storage -Recurse -Force -ErrorAction SilentlyContinue
}
