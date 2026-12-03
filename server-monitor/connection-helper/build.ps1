param([switch]$TestFixture)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = (Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs').FullName
$arguments = @(
    '/nologo', '/utf8output', '/codepage:65001', '/platform:x64', '/optimize+',
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
    '/r:System.Web.Extensions.dll', '/r:Microsoft.CSharp.dll',
    "/resource:$PSScriptRoot\probe.sh,probe.sh"
)
if ($TestFixture) {
    $source += Join-Path $root 'tests\check.fixture'
    $arguments += @('/target:exe', '/main:Fixture', "/out:$root\tests\check.exe")
} else {
    $arguments += @('/target:winexe', "/out:$root\assets\DaozaiServerMonitor-Setup-x64.exe")
    New-Item -Path "$root\assets" -ItemType Directory -Force | Out-Null
}
& $csc @arguments @source
if ($LASTEXITCODE) { throw "C# build failed with exit code $LASTEXITCODE" }
