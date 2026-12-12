param([string]$ProfileDirectory, [string]$EdgeExtensionId)
$ErrorActionPreference = 'Stop'
$project = (Get-Item -LiteralPath $PSScriptRoot).Parent.FullName
$install = Join-Path $env:LOCALAPPDATA 'FreshDouyinStudio'
$chrome = @("${env:ProgramFiles}\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$chrome) { throw 'Google Chrome was not found.' }
if (!$ProfileDirectory) {
    $state = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Local State'
    $ProfileDirectory = (Get-Content -LiteralPath $state -Raw -Encoding UTF8 | ConvertFrom-Json).profile.last_used
    if (!$ProfileDirectory) { $ProfileDirectory = 'Default' }
}
if ($ProfileDirectory -notmatch '^(Default|Profile [0-9]+)$') { throw 'Invalid Chrome profile directory.' }
function Get-UnpackedId([string]$folder) {
    $hash = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::Unicode.GetBytes($folder))
    $hex = [BitConverter]::ToString($hash, 0, 16).Replace('-', '')
    return -join ($hex.ToCharArray() | ForEach-Object { [char](97 + [Convert]::ToInt32($_.ToString(), 16)) })
}
if (!$EdgeExtensionId) { $EdgeExtensionId = Get-UnpackedId $project }
if ($EdgeExtensionId -cnotmatch '^[a-p]{32}$') { throw 'Invalid Edge extension ID.' }
$receiver = Join-Path $project 'chrome-receiver'
$edgeOrigin = "chrome-extension://$EdgeExtensionId/"
$chromeOrigin = "chrome-extension://$(Get-UnpackedId $receiver)/"
$hostName = 'com.freshdouyin.studio'
$exe = Join-Path $install 'StudioHost.exe'
$manifest = Join-Path $install 'host.json'
New-Item -ItemType Directory -Path $install -Force | Out-Null
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:exe /codepage:65001 /reference:System.Web.Extensions.dll "/out:$exe" (Join-Path $PSScriptRoot 'StudioHost.cs')
if ($LASTEXITCODE) { throw 'Could not compile the native messaging host.' }
$utf8 = New-Object System.Text.UTF8Encoding($false)
$config = @{ chrome = $chrome; profile = $ProfileDirectory; edgeOrigin = $edgeOrigin; chromeOrigin = $chromeOrigin }
[IO.File]::WriteAllText((Join-Path $install 'config.json'), ($config | ConvertTo-Json), $utf8)
$hostManifest = @{name=$hostName; description='FreshDouyin Studio transfer'; path=$exe; type='stdio'; allowed_origins=@($edgeOrigin,$chromeOrigin)}
[IO.File]::WriteAllText($manifest, ($hostManifest | ConvertTo-Json), $utf8)
foreach ($browser in 'Microsoft\Edge','Google\Chrome') {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\$browser\NativeMessagingHosts\$hostName")
    try { $key.SetValue('', $manifest) } finally { $key.Dispose() }
}
Write-Output "Installed. Chrome profile: $ProfileDirectory"
Write-Output "Load unpacked in Chrome: $receiver"
