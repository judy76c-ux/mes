# Deploy-time cache busting: assign ?v= from the file CONTENT hash (kept ASCII-only for Windows PowerShell 5.1).
#
# Background: index.html referenced scripts as <script src="js/x.js?v=10"> with hand-bumped numbers.
#   Apache sends only ETag/Last-Modified (no Cache-Control), so browsers cache heuristically.
#   Editing a JS file without bumping the number (easy to forget) left old PCs running stale code.
# Fix: on every deploy, rewrite every ?v=... in the STAGED copy of index.html and js/app.js to the first
#   10 hex chars of the SHA1 of that file. Changed files get a new URL; unchanged files keep their cache.
#   The ?v= numbers in the source repo no longer matter (they are overwritten in the deploy copy only).
#
# Usage: . .\scripts\stamp-asset-versions.ps1 ; Stamp-AssetVersions -Root <staged deploy folder>

function Get-FileShortHash {
    param([string]$Path)
    $sha = [System.Security.Cryptography.SHA1]::Create()
    try {
        $bytes = [System.IO.File]::ReadAllBytes($Path)
        $hash = $sha.ComputeHash($bytes)
        return (-join ($hash | ForEach-Object { $_.ToString('x2') })).Substring(0, 10)
    } finally {
        $sha.Dispose()
    }
}

function Update-VersionRefs {
    param(
        [string]$FilePath,   # file to rewrite (index.html or js/app.js)
        [string]$BaseDir,    # folder that the referenced paths are relative to
        [string]$Pattern     # regex with named groups: pre, path, post
    )
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $text = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
    $script:stampCount = 0
    $script:stampMissing = @()
    $evaluator = [System.Text.RegularExpressions.MatchEvaluator] {
        param($m)
        $rel = $m.Groups['path'].Value
        $full = Join-Path $BaseDir $rel
        if (-not (Test-Path $full)) {
            $script:stampMissing += $rel
            return $m.Value
        }
        $script:stampCount++
        return $m.Groups['pre'].Value + $rel + '?v=' + (Get-FileShortHash $full) + $m.Groups['post'].Value
    }
    $new = [System.Text.RegularExpressions.Regex]::Replace($text, $Pattern, $evaluator)
    if ($new -ne $text) {
        [System.IO.File]::WriteAllText($FilePath, $new, $utf8)
    }
    return @{ Count = $script:stampCount; Missing = $script:stampMissing }
}

function Stamp-AssetVersions {
    param([Parameter(Mandatory = $true)][string]$Root)

    # 1) lazy-load list in js/app.js ('js/modules/x.js?v=N'); done first because index.html hashes app.js
    $appJs = Join-Path $Root 'js/app.js'
    $r1 = @{ Count = 0; Missing = @() }
    if (Test-Path $appJs) {
        $r1 = Update-VersionRefs -FilePath $appJs -BaseDir $Root -Pattern "(?<pre>')(?<path>js/[^'?]+\.js)\?v=[^']*(?<post>')"
    }

    # 2) <script src> and <link href> (.js / .css) in index.html
    $indexHtml = Join-Path $Root 'index.html'
    $r2 = @{ Count = 0; Missing = @() }
    if (Test-Path $indexHtml) {
        $r2 = Update-VersionRefs -FilePath $indexHtml -BaseDir $Root -Pattern '(?<pre>(?:src|href)=")(?<path>[^"?]+\.(?:js|css))\?v=[^"]*(?<post>")'
    }

    # 3) build id = hash of the stamped index.html; embed it in <meta name="mes-build"> and write version.json
    #    (js/version-check.js compares them, so an open/stale page notices a new deploy)
    if (Test-Path $indexHtml) {
        $build = Get-FileShortHash $indexHtml
        $utf8 = New-Object System.Text.UTF8Encoding($false)
        $html = [System.IO.File]::ReadAllText($indexHtml, [System.Text.Encoding]::UTF8)
        $html2 = $html.Replace('<meta name="mes-build" content="dev">', ('<meta name="mes-build" content="' + $build + '">'))
        if ($html2 -ne $html) { [System.IO.File]::WriteAllText($indexHtml, $html2, $utf8) }
        $json = '{"build":"' + $build + '","deployedAt":"' + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '"}'
        [System.IO.File]::WriteAllText((Join-Path $Root 'version.json'), $json, $utf8)
        Write-Host ("Build id: {0}" -f $build) -ForegroundColor Green
    }

    Write-Host ("Asset versions stamped by content hash: index.html {0}, app.js {1}" -f $r2.Count, $r1.Count) -ForegroundColor Green
    $missing = @($r1.Missing) + @($r2.Missing) | Where-Object { $_ }
    if ($missing.Count -gt 0) {
        Write-Host ("  (referenced file missing, skipped: {0})" -f (($missing | Select-Object -Unique) -join ', ')) -ForegroundColor DarkYellow
    }
}
