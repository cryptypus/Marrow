# Install a standalone build for the current Windows user.
[CmdletBinding()]
param([string]$Executable = "$PSScriptRoot\..\..\..\target\debug\marrow.exe")
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $Executable).Path
$install = Join-Path $env:LOCALAPPDATA 'Programs\MarrowLocal'
$bin = Join-Path $HOME '.local\bin'
$app = Join-Path $install 'marrow.exe'
$launcher = @'
@echo off
setlocal DisableDelayedExpansion
if "%~1"=="" goto current
if /i "%~1"=="/Marrow" goto current
start "" "%LOCALAPPDATA%\Programs\MarrowLocal\marrow.exe" %*
exit /b
:current
start "" "%LOCALAPPDATA%\Programs\MarrowLocal\marrow.exe" "."
'@
New-Item -ItemType Directory -Force -Path $install,$bin | Out-Null
Copy-Item -LiteralPath $source -Destination $app -Force
foreach ($name in 'marrow.cmd','.marrow.cmd') {
    Set-Content -LiteralPath (Join-Path $bin $name) -Value ($launcher -replace '\r?\n', [Environment]::NewLine) -Encoding Ascii
}
$path = [Environment]::GetEnvironmentVariable('Path','User')
if (($path -split ';') -notcontains $bin) {
    [Environment]::SetEnvironmentVariable('Path', "$path;$bin", 'User')
}
foreach ($kind in 'Directory','Directory\Background','Drive') {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Classes\$kind\shell\Marrow")
    try {
        $key.SetValue('', 'Open in Marrow')
        $key.SetValue('Icon', '"' + $app + '"')
        $command = $key.CreateSubKey('command')
        try { $command.SetValue('', '"' + $app + '" "%V\."') }
        finally { $command.Dispose() }
    } finally { $key.Dispose() }
}
