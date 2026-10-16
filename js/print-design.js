/**
 * MES 공통 인쇄 배경. 첨부된 인쇄용배경디자인.pptx의 색과 로고를 사용한다.
 * 일반 팝업 인쇄와 현재 화면 인쇄에 적용하며, 별도 용지 레이아웃은 직접 사용할 수 있다.
 */
var PrintDesign = (function () {
    'use strict';

    const scriptUrl = document.currentScript && document.currentScript.src;
    const assetBase = new URL('../assets/print-design/', scriptUrl || document.baseURI).href;
    const markSrc = assetBase + 'kc-mark.jpeg';
    const wordmarkSrc = assetBase + 'kc-wordmark.jpeg';
    const FRAME_ID = 'mesPrintDesignFrame';
    const STYLE_ID = 'mesPrintDesignStyle';

    // 인쇄 전에 로고를 읽어 두어 자동 인쇄 창에서도 빠지지 않게 한다.
    [markSrc, wordmarkSrc].forEach(src => { const img = new Image(); img.src = src; });

    function frameMarkup(whiteCenter) {
        return `<svg class="mes-print-frame-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
            ${whiteCenter
                ? '<rect x="18" y="18" width="482" height="964" fill="#4AAC25"/><rect x="500" y="18" width="482" height="964" fill="#FF7300"/>'
                : '<rect x="18" y="18" width="482" height="18" fill="#4AAC25"/><rect x="500" y="18" width="482" height="18" fill="#FF7300"/><rect x="18" y="36" width="18" height="928" fill="#4AAC25"/><rect x="964" y="36" width="18" height="928" fill="#FF7300"/><rect x="18" y="964" width="482" height="18" fill="#4AAC25"/><rect x="500" y="964" width="482" height="18" fill="#FF7300"/>'}
            <rect x="36" y="36" width="928" height="928" rx="18"
                  fill="${whiteCenter ? '#fff' : 'none'}" stroke="#111" stroke-width="1.5"/>
        </svg>`;
    }

    function logoMarkup() {
        return `<div class="mes-print-logo" aria-label="KC 케미칼 주식회사">
            <img class="mes-print-logo-mark" src="${markSrc}" alt="KC">
            <img class="mes-print-logo-wordmark" src="${wordmarkSrc}" alt="KC 케미칼 주식회사">
        </div>`;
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
                        position:absolute; left:42%; bottom:2.5%; width:16%; height:5.5%;
                        display:flex; align-items:flex-end; justify-content:center; gap:2%;
                        background:#fff;
                    }
                    #${FRAME_ID} .mes-print-logo img { display:block; object-fit:contain; }
                    #${FRAME_ID} .mes-print-logo-mark { width:23%; height:100%; }
                    #${FRAME_ID} .mes-print-logo-wordmark { width:75%; height:78%; margin-bottom:2%; }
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
        function hookPrint() {
            const currentPrint = win.print;
            if (currentPrint.__mesPrintDesignWrapped) return;
            const wrappedPrint = function () { apply(win); return currentPrint.call(win); };
            wrappedPrint.__mesPrintDesignWrapped = true;
            win.print = wrappedPrint;
        }
        try { hookPrint(); } catch (e) { return; }

        let ticks = 0;
        const timer = setInterval(function () {
            if (win.closed || ++ticks > 150) { clearInterval(timer); return; }
            try {
                hookPrint();
                const doc = win.document;
                if (!doc || !doc.body || doc.body.hasAttribute('data-mes-print-watch')) return;
                doc.body.setAttribute('data-mes-print-watch', '1');
                win.addEventListener('beforeprint', function () { apply(win); });
            } catch (e) { clearInterval(timer); }
        }, 120);
    }

    const nativeOpen = window.open;
    window.open = function () {
        const win = nativeOpen.apply(window, arguments);
        const url = arguments[0];
        if (win && (!url || url === 'about:blank')) watch(win);
        return win;
    };
    window.addEventListener('beforeprint', function () { apply(window); });

    return { apply, frameMarkup, logoMarkup };
})();
