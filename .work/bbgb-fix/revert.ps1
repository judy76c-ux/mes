# apply.ps1 되돌리기 — 변경 전 원본(orig 폴더)으로 28건을 다시 저장한다.
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
& (Join-Path $root "apply.ps1") -Dir "orig"
