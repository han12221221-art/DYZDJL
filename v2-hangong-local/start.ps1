$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
try {
  $response = Invoke-WebRequest -Uri 'http://127.0.0.1:4319/' -UseBasicParsing -TimeoutSec 2
  if ($response.StatusCode -eq 200 -and $response.Content -match '<title>工程获客工作台</title>') {
    Write-Host '工程获客工作台已在运行：http://127.0.0.1:4319/'
    return
  }
} catch {
  # 端口未提供工作台页面时，继续启动本机服务。
}
$bundledNode = Join-Path $PSScriptRoot 'runtime\node.exe'
$node = if (Test-Path -LiteralPath $bundledNode) { $bundledNode } else { (Get-Command node.exe -ErrorAction Stop).Source }
& $node server.cjs
