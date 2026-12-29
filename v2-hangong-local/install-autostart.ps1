$ErrorActionPreference = 'Stop'
$taskName = 'DYZDJL-Local-Workbench'
$bundledNode = Join-Path $PSScriptRoot 'runtime\node.exe'
$node = if (Test-Path -LiteralPath $bundledNode) { $bundledNode } else { (Get-Command node.exe -ErrorAction Stop).Source }
$launcher = Join-Path $PSScriptRoot 'ensure-server.cjs'
$userName = [Security.Principal.WindowsIdentity]::GetCurrent().Name

$hiddenLauncher = Join-Path $PSScriptRoot 'start-hidden.vbs'
$scriptHost = Join-Path $env:WINDIR 'System32\wscript.exe'
$action = New-ScheduledTaskAction -Execute $scriptHost -Argument ('//B //NoLogo "' + $hiddenLauncher + '" "' + $node + '" "' + $launcher + '"') -WorkingDirectory $PSScriptRoot
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $userName
$checkTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($logonTrigger,$checkTrigger) -Principal $principal -Settings $settings -Description '登录 Windows 后启动本机工作台，并每 5 分钟检查一次（127.0.0.1:4319）' -Force | Out-Null
Write-Host "已设置登录后自动启动及每 5 分钟检查：$taskName"
