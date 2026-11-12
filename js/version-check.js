/**
 * 배포 버전 자동 확인 — 새 버전이 배포되면 낡은 화면을 쓰지 않도록 알린다.
 *
 * 배포(deploy.ps1)가 index.html 의 <meta name="mes-build"> 값과 version.json 의 build 를 같은 값으로 찍는다.
 * 브라우저가 낡은 index.html 을 캐시에서 쓰고 있어도, version.json 은 매번 서버에서 받아 비교하므로 즉시 감지된다.
 *  - 페이지를 막 연 직후(15초 이내) 불일치: 입력 중인 데이터가 없으므로 한 번만 자동 새로고침한다.
 *  - 그 이후(작업 중) 불일치: 화면 상단에 배너를 띄워 사용자가 저장을 마친 뒤 직접 새로고침하게 한다.
 * 개발 환경(content="dev")에서는 동작하지 않는다.
 */
(function () {
    'use strict';
    var meta = document.querySelector('meta[name="mes-build"]');
    var current = meta && meta.getAttribute('content');
    if (!current || current === 'dev') return;

    var openedAt = Date.now();
    var bannerShown = false;

    function showBanner() {
        if (bannerShown || !document.body) return;
        bannerShown = true;
        var bar = document.createElement('div');
        bar.id = 'mesNewVersionBanner';
        bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;gap:12px;'
            + 'padding:8px 16px;background:#1d4ed8;color:#fff;font:600 14px/1.4 "Malgun Gothic",sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.25);';
        bar.innerHTML = '<span>새 버전이 배포되었습니다. 저장을 마친 뒤 새로고침해 주세요.</span>';
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = '새로고침';
        btn.style.cssText = 'padding:4px 14px;border:0;border-radius:6px;background:#fff;color:#1d4ed8;font-weight:700;cursor:pointer;';
        btn.onclick = function () { location.reload(); };
        var close = document.createElement('button');
        close.type = 'button';
        close.textContent = '나중에';
        close.style.cssText = 'padding:4px 10px;border:1px solid rgba(255,255,255,.6);border-radius:6px;background:transparent;color:#fff;cursor:pointer;';
        close.onclick = function () { bar.remove(); bannerShown = false; };
        bar.appendChild(btn);
        bar.appendChild(close);
        document.body.appendChild(bar);
    }

    function onMismatch() {
        var justOpened = Date.now() - openedAt < 15000;
        var guard = '';
        try { guard = sessionStorage.getItem('mesAutoReloadBuild') || ''; } catch (e) { /* 무시 */ }
        if (justOpened && guard !== 'x') {
            try { sessionStorage.setItem('mesAutoReloadBuild', 'x'); } catch (e) { /* 무시 */ }
            location.reload();
            return;
        }
        showBanner();
    }

    function check() {
        try {
            fetch('version.json?_=' + Date.now(), { cache: 'no-store' })
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (j) {
                    if (j && j.build && j.build !== current) onMismatch();
                    else { try { sessionStorage.removeItem('mesAutoReloadBuild'); } catch (e) { /* 무시 */ } }
                })
                .catch(function () { /* 서버 일시 불가 — 다음 주기에 재시도 */ });
        } catch (e) { /* 무시 */ }
    }

    check();
    setInterval(check, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
})();
