[CmdletBinding()]
param(
    [ValidateSet('control', 'monitor')][string]$Mode = 'control',
    [ValidateSet('list', 'choose', 'open')][string]$Op = 'list',
    [string]$WindowId,
    [string]$OwnerPid,
    [string]$OwnerStarted,
    [string]$AppId,
    [string]$DisplayId,
    [switch]$ViewOnly,
    [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    $sources = @('Native.cs', 'Control.cs', 'Apps.cs', 'Monitor.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
    Add-Type -LiteralPath $sources -ReferencedAssemblies @(
        'System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll'
    ) -WarningAction SilentlyContinue
    if ($SelfTest) {
        [TabletControl.Windows.Entry]::SelfTest()
    } else {
        [TabletControl.Windows.Entry]::Run($Mode, $Op, $WindowId, $OwnerPid, $OwnerStarted, $AppId, $DisplayId, $ViewOnly.IsPresent)
    }
} catch {
    if ($SelfTest) { throw }
    # Bootstrap errors must not put compiler diagnostics or local paths on the wire.
    [Console]::Out.WriteLine(('{"op":"' + $Op.ToLowerInvariant() + '","error":"helper"}'))
}
