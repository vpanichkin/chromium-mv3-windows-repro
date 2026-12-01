param(
  [string]$Chrome = (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
  [string]$Node,
  [ValidateSet('Both','OneShot','Port')][string]$Mode = 'Both',
  [ValidateSet('Compare','Default','Off','On')][string]$RunningBoost = 'Compare',
  [ValidateSet('Default','Off','On')][string]$StartupBoost = 'Default',
  [ValidateRange(1,100)][int]$Pairs = 3,
  [ValidateRange(0,256)][int]$Load = [Environment]::ProcessorCount,
  [ValidateRange(1,300)][int]$DeadlineSeconds = 60,
  [ValidateRange(0,120)][int]$GraceSeconds = 10,
  [switch]$SkipControl
)

$ErrorActionPreference = 'Stop'
if (-not $Node) { $Node = (Get-Command node.exe -ErrorAction Stop).Source }
$Chrome = (Resolve-Path -LiteralPath $Chrome).Path
$modes = @{ Both = 'one-shot,port'; OneShot = 'one-shot'; Port = 'port' }
$arms = @{ Compare = 'off,on,control'; Default = 'default'; Off = 'off'; On = 'on' }
$env:REPRO_CHROME = $Chrome
$env:REPRO_MODES = $modes[$Mode]
$env:REPRO_ARMS = if ($RunningBoost -eq 'Compare' -and $SkipControl) { 'off,on' } else { $arms[$RunningBoost] }
$env:REPRO_STARTUP_BOOST = $StartupBoost.ToLowerInvariant()
$env:REPRO_PAIRS = "$Pairs"
$env:REPRO_LOAD = "$Load"
$env:REPRO_DEADLINE = "$DeadlineSeconds"
$env:REPRO_GRACE = "$GraceSeconds"

$os = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$env:REPRO_WINDOWS_BUILD = "$($os.CurrentBuild).$($os.UBR)"

& $Node (Join-Path $PSScriptRoot 'run.mjs')
$exitCode = $LASTEXITCODE
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'latest-result.txt')) {
  $result = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'latest-result.txt') -TotalCount 1
  Write-Host "Results: $result"
}
exit $exitCode
