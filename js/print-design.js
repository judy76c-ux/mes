/**
 * MES 공통 인쇄 배경. 첨부된 인쇄용배경디자인.pptx의 색과 로고를 사용한다.
 * 일반 팝업 인쇄와 현재 화면 인쇄에 적용하며, 별도 용지 레이아웃은 직접 사용할 수 있다.
 */
var PrintDesign = (function () {
    'use strict';

    const scriptUrl = document.currentScript && document.currentScript.src;
    const assetBase = new URL('../assets/print-design/', scriptUrl || document.baseURI).href;
    const logoSrc = assetBase + 'kc-logo.png?v=2';
    const fallbackLogoSrc = new URL('../kc-logo.png?v=2', assetBase).href;
    const FRAME_ID = 'mesPrintDesignFrame';
    const STYLE_ID = 'mesPrintDesignStyle';

    // 인쇄 전에 로고를 읽어 두어 자동 인쇄 창에서도 빠지지 않게 한다.
    const logoPreload = new Image();
    logoPreload.src = logoSrc;

    function frameMarkup(whiteCenter) {
        return `<svg class="mes-print-frame-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
            ${whiteCenter
                ? '<rect x="18" y="18" width="482" height="964" fill="#4AAC25"/><rect x="500" y="18" width="482" height="964" fill="#FF7300"/>'
                : '<rect x="0" y="0" width="500" height="10" fill="#4AAC25"/><rect x="500" y="0" width="500" height="10" fill="#FF7300"/><rect x="0" y="10" width="10" height="980" fill="#4AAC25"/><rect x="990" y="10" width="10" height="980" fill="#FF7300"/><rect x="0" y="990" width="500" height="10" fill="#4AAC25"/><rect x="500" y="990" width="500" height="10" fill="#FF7300"/>'}
            <rect x="${whiteCenter ? 36 : 10}" y="${whiteCenter ? 36 : 10}" width="${whiteCenter ? 928 : 980}" height="${whiteCenter ? 928 : 980}" rx="${whiteCenter ? 18 : 10}"
                  fill="${whiteCenter ? '#fff' : 'none'}" stroke="#111" stroke-width="1.5"/>
        </svg>`;
    }

    function logoMarkup() {
        return `<div class="mes-print-logo" aria-label="KC 케미칼 주식회사">
            <img src="${logoSrc}" alt="KC 케미칼 주식회사" loading="eager" decoding="sync">
        </div>`;
    }

    function waitForLogo(win) {
        const logos = Array.from(win.document.querySelectorAll('.mes-print-logo img'));
        return Promise.all(logos.map(img => new Promise(resolve => {
            if (img.complete && img.naturalWidth > 0) { resolve(true); return; }

            let settled = false;
            let usingFallback = img.src === fallbackLogoSrc;
            let timer;
            const finish = ok => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                img.removeEventListener('load', onLoad);
                img.removeEventListener('error', onError);
                resolve(ok);
            };
            const fallback = () => {
                if (usingFallback) { finish(false); return; }
                usingFallback = true;
                clearTimeout(timer);
                timer = setTimeout(() => finish(false), 3000);
                img.src = fallbackLogoSrc;
            };
            const onLoad = () => finish(img.naturalWidth > 0);
            const onError = () => fallback();
            img.addEventListener('load', onLoad);
            img.addEventListener('error', onError);
            timer = setTimeout(fallback, 3000);
            if (img.complete) {
                if (img.naturalWidth > 0) finish(true);
                else fallback();
            }
        }))).then(results => results.every(Boolean));
    }

    function print(win) {
        if (!win || win.closed) return Promise.resolve(false);
        apply(win);
        return waitForLogo(win).then(ready => {
            if (!ready) {
                win.alert('회사 로고를 불러오지 못했습니다. 연결 상태를 확인한 뒤 다시 인쇄해 주세요.');
                return false;
            }
            win.print();
            return true;
        });
    }

    function apply(win) {
        try {
            const doc = win.document;
            if (!doc || !doc.body || doc.querySelector('[data-mes-print-design="manual"]')) return;
            if (doc.getElementById(FRAME_ID)) return;

            const style = doc.createElement('style');
            style.id = STYLE_ID;
            style.textContent = `
                @media screen { #${FRAME_ID} { display:none !important; } }
                @media print {
                    #${FRAME_ID} {
                        display:block !important; position:fixed !important; inset:0 !important;
                        width:100% !important; height:100% !important; z-index:2147483647 !important;
                        pointer-events:none !important; overflow:hidden !important;
                        -webkit-print-color-adjust:exact !important; print-color-adjust:exact !important;
                    }
                    #${FRAME_ID} .mes-print-frame-svg { position:absolute; inset:0; width:100%; height:100%; }
                    #${FRAME_ID} .mes-print-logo {
                        position:absolute; left:35%; bottom:1.2%; width:30%; height:8%;
                        display:flex; align-items:center; justify-content:center;
                        background:#fff; overflow:hidden;
                    }
                    #${FRAME_ID} .mes-print-logo img {
                        display:block; position:relative; top:25%; width:100%; height:100%; object-fit:contain;
                    }
                }`;
            (doc.head || doc.documentElement).appendChild(style);
            const frame = doc.createElement('div');
            frame.id = FRAME_ID;
            frame.setAttribute('aria-hidden', 'true');
            frame.innerHTML = frameMarkup(false) + logoMarkup();
            doc.body.appendChild(frame);
        } catch (e) {
            // 외부 PDF/다른 출처의 창은 DOM에 접근할 수 없다.
        }
    }

    function watch(win) {
        if (!win) return;
        let observedDoc = null;
        let printPending = false;
        function hookPrint() {
            const currentPrint = win.print;
            if (typeof currentPrint !== 'function' || currentPrint.__mesPrintDesignWrapped) return;
            const wrappedPrint = function () {
                if (printPending) return;
                apply(win);
                printPending = true;
                waitForLogo(win).then(ready => {
                    printPending = false;
                    if (ready) currentPrint.call(win);
                    else win.alert('회사 로고를 불러오지 못했습니다. 연결 상태를 확인한 뒤 다시 인쇄해 주세요.');
                }).catch(error => {
                    printPending = false;
                    console.warn('[PrintDesign] logo load failed:', error);
                });
            };
            wrappedPrint.__mesPrintDesignWrapped = true;
            win.print = wrappedPrint;
        }
        function sync() {
            hookPrint();
            const doc = win.document;
            // Ctrl+P로 인쇄하는 경우에도 로고가 미리 로드되어 있어야 한다.
            if (doc && doc.readyState === 'complete' && doc.body && doc.body.firstElementChild) apply(win);
            if (!doc || doc === observedDoc) return;
            observedDoc = doc;
            win.addEventListener('beforeprint', function () { apply(win); });
        }
        try { sync(); } catch (e) { return; }

        let ticks = 0;
        const timer = setInterval(function () {
            if (win.closed || ++ticks > 150) { clearInterval(timer); return; }
            try {
                sync();
            } catch (e) { clearInterval(timer); }
        }, 120);
    }

    const nativeOpen = window.open;
    window.open = function () {
        const win = nativeOpen.apply(window, arguments);
        if (win) watch(win);
        return win;
    };
    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', function () { apply(window); }, { once: true });
    } else {
        apply(window);
    }
    window.addEventListener('beforeprint', function () { apply(window); });

    return { apply, frameMarkup, logoMarkup, print };
})();
