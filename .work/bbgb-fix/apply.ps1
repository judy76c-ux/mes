# 완제품 창고(product_inventory) 컬러 표기 정리: BB -> B.B, GB -> G.B (RIVN 28건)
# 실행: PowerShell에서  .\apply.ps1   (되돌리기: .\revert.ps1)
param([string]$Base = "http://192.168.10.2:3000", [string]$Dir = "new")

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$files = Get-ChildItem -Path (Join-Path $root $Dir) -Filter *.json
$ok = 0; $fail = 0
foreach ($f in $files) {
    $id = [IO.Path]::GetFileNameWithoutExtension($f.Name)
    $out = & curl.exe -s -X PUT -H "Content-Type: application/json; charset=utf-8" --data-binary "@$($f.FullName)" "$Base/api/docs/product_inventory/$id"
    if ($LASTEXITCODE -eq 0 -and $out -match '"id"') { $ok++ } else { $fail++; Write-Host "실패: $id  $out" -ForegroundColor Red }
}
Write-Host "완료: 성공 $ok / 실패 $fail (총 $($files.Count))" -ForegroundColor Green

# 검증: 남은 BB/GB 건수
$all = & curl.exe -s "$Base/api/docs/product_inventory" | ConvertFrom-Json
$left = @($all | Where-Object { $_.carModel -eq 'RIVN' -and ($_.color -eq 'BB' -or $_.color -eq 'GB') }).Count
Write-Host "RIVN 중 컬러 BB/GB로 남은 기록: $left 건"
