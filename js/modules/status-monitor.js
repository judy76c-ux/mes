/**
 * 현황 모니터 전용 페이지
 * 일반 대시보드와 분리해 TV 송출용 레이아웃으로 사용한다.
 */
const StatusMonitorModule = (function() {
    let refreshTimer = null;
    let slideTimer = null;
    let slideElapsed = 0;
    let keysBound = false;
    let currentIndex = 0;
    let currentConfig = null;
    let pdfJsPromise = null;
    let pdfLoadingTask = null;
    let pdfDocument = null;
    let pdfRenderTask = null;
    let pdfPage = 1;
    let slideVersion = 0;
    let renderVersion = 0;
    let stageResizeObserver = null;

    function _esc(value) { return String(value ?? '').replace(/[&<>"']/g, function(ch) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]); }); }

    function _config() {
        if (typeof StatusMonitorConfigModule !== 'undefined' && StatusMonitorConfigModule.getConfig) return StatusMonitorConfigModule.getConfig();
        return { name:'현황 모니터', interval:10, items:[] };
    }

    function _loadPdfJs() {
        if (pdfJsPromise) return pdfJsPromise;
        pdfJsPromise = new Promise(function(resolve, reject) {
            const script = document.createElement('script');
            script.src = 'js/vendor/pdfjs/pdf-inline.js?v=1';
            script.onload = function() {
                const sources = window.MES_PDFJS_SOURCE;
                if (!sources) { reject(new Error('PDF 렌더러를 불러오지 못했습니다.')); return; }
                const mainUrl = URL.createObjectURL(new Blob([sources.main], {type:'text/javascript'}));
                const workerUrl = URL.createObjectURL(new Blob([sources.worker], {type:'text/javascript'}));
                import(mainUrl).then(function(pdfjs) {
                    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
                    resolve(pdfjs);
                }, reject).finally(function() { URL.revokeObjectURL(mainUrl); });
            };
            script.onerror = function() { reject(new Error('PDF 렌더러 파일을 읽을 수 없습니다.')); };
            document.head.appendChild(script);
        }).catch(function(error) { pdfJsPromise = null; throw error; });
        return pdfJsPromise;
    }

    function _clearPdf() {
        renderVersion++;
        if (pdfRenderTask) { pdfRenderTask.cancel(); pdfRenderTask = null; }
        if (pdfLoadingTask) { pdfLoadingTask.destroy(); pdfLoadingTask = null; }
        pdfDocument = null;
        pdfPage = 1;
    }

    async function _renderPdfPage(pageNumber) {
        const stage = document.getElementById('smRunStage');
        const wrap = stage && stage.querySelector('.smc-pdf-canvas-wrap');
        const doc = pdfDocument;
        if (!wrap || !doc) return;
        if (pageNumber !== pdfPage) slideElapsed = 0;
        pdfPage = Math.min(doc.numPages, Math.max(1, pageNumber));
        const version = ++renderVersion;
        if (pdfRenderTask) { pdfRenderTask.cancel(); pdfRenderTask = null; }
        const indicator = stage.querySelector('.smc-pdf-page-number');
        const prev = stage.querySelector('[data-pdf-step="-1"]');
        const next = stage.querySelector('[data-pdf-step="1"]');
        if (indicator) indicator.textContent = `${pdfPage} / ${doc.numPages}`;
        if (prev) prev.disabled = pdfPage <= 1;
        if (next) next.disabled = pdfPage >= doc.numPages;
        try {
            const page = await doc.getPage(pdfPage);
            if (version !== renderVersion || !wrap.isConnected) return;
            const base = page.getViewport({scale:1});
            const scale = Math.min((wrap.clientWidth - 24) / base.width, (wrap.clientHeight - 24) / base.height);
            const viewport = page.getViewport({scale:Math.max(0.01, scale)});
            const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(viewport.width * pixelRatio);
            canvas.height = Math.ceil(viewport.height * pixelRatio);
            canvas.style.width = viewport.width + 'px';
            canvas.style.height = viewport.height + 'px';
            wrap.replaceChildren(canvas);
            pdfRenderTask = page.render({canvas, viewport, transform:[pixelRatio, 0, 0, pixelRatio, 0, 0]});
            await pdfRenderTask.promise;
            if (version === renderVersion) pdfRenderTask = null;
        } catch (error) {
            if (error && error.name === 'RenderingCancelledException') return;
            if (version === renderVersion) wrap.textContent = 'PDF 페이지를 표시하지 못했습니다.';
        }
    }

    async function _showPdf(item, stage, version) {
        try {
            const pdfjs = await _loadPdfJs();
            if (version !== slideVersion || !stage.isConnected) return;
            const task = pdfjs.getDocument({url:ApiClient.photoUrl(item.url)});
            pdfLoadingTask = task;
            const doc = await task.promise;
            if (version !== slideVersion || !stage.isConnected) { task.destroy(); return; }
            pdfDocument = doc;
            stage.innerHTML = `<div class="smc-pdf-canvas-wrap"></div><div class="smc-pdf-controls"><button type="button" data-pdf-step="-1" aria-label="이전 PDF 페이지">◀</button><span class="smc-pdf-page-number"></span><button type="button" data-pdf-step="1" aria-label="다음 PDF 페이지">▶</button></div>`;
            await _renderPdfPage(1);
        } catch (error) {
            if (version !== slideVersion || !stage.isConnected) return;
            console.error('[StatusMonitor] PDF render failed:', error);
            stage.innerHTML = `<div class="smc-run-loading">PDF를 표시하지 못했습니다. <a href="${_esc(ApiClient.photoUrl(item.url))}" target="_blank" rel="noopener">문서 열기</a></div>`;
        }
    }

    async function _showSlide(index) {
        if (!currentConfig || !currentConfig.items.length) return;
        currentIndex = (index + currentConfig.items.length) % currentConfig.items.length;
        slideElapsed = 0;
        const item = currentConfig.items[currentIndex];
        const stage = document.getElementById('smRunStage');
        const name = document.getElementById('smRunSlideName');
        const dots = document.getElementById('smRunDots');
        if (!stage || !item) return;
        const version = ++slideVersion;
        _clearPdf();
        stage.dataset.monitorSlideId = item.dashboardSlide || '';
        if (name) name.textContent = item.label || item.pageId || '';
        if (dots) Array.from(dots.children).forEach((dot, i) => dot.classList.toggle('is-on', i === currentIndex));
        stage.innerHTML = '<div class="smc-run-loading"><span class="material-symbols-outlined">progress_activity</span><span>기준서 페이지를 불러오는 중…</span></div>';
        const route = item.route || (String(item.pageId || '').startsWith('catalog:') ? 'prod-standards' : item.pageId);
        const isPdf = item.kind === 'pdf' && item.url && typeof ApiClient !== 'undefined' && ApiClient.photoUrl;
        stage.classList.toggle('is-pdf', !!isPdf);
        if (isPdf) {
            _showPdf(item, stage, version);
            return;
        }
        if (typeof Router === 'undefined' || !Router.renderPageInto) return;
        await Router.renderPageInto(route, stage);
        // 제조 관리 표준은 세부 기준서 탭을 선택해 구성 항목에 맞춘다.
        if (route === 'prod-standards' && item.docType && typeof ProdStandardsModule !== 'undefined' && ProdStandardsModule.selectDocType) {
            setTimeout(() => ProdStandardsModule.selectDocType(item.docType), 80);
        }
    }

    function _startTimer() {
        if (slideTimer) clearInterval(slideTimer);
        slideElapsed = 0;
        slideTimer = setInterval(() => {
            if (Router.getCurrentPage && Router.getCurrentPage() !== 'status-monitor') {
                clearInterval(slideTimer); slideTimer = null; _clearPdf();
                if (stageResizeObserver) { stageResizeObserver.disconnect(); stageResizeObserver = null; }
                return;
            }
            if (document.body.classList.contains('dash-tv-paused')) return;
            const seconds = Math.max(3, Number(currentConfig.items[currentIndex]?.seconds) || Number(currentConfig.interval) || 10);
            slideElapsed += 1;
            if (slideElapsed < seconds) return;
            slideElapsed = 0;
            if (pdfDocument && pdfPage < pdfDocument.numPages) { _renderPdfPage(pdfPage + 1); return; }
            _showSlide(currentIndex + 1);
        }, 1000);
    }

    function _bindKeysOnce() {
        if (keysBound) return;
        keysBound = true;
        document.addEventListener('keydown', function(event) {
            if (!document.getElementById('smRunStage') || (Router.getCurrentPage && Router.getCurrentPage() !== 'status-monitor')) return;
            if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.target.isContentEditable) return;
            if (event.key === 'ArrowRight' || event.key === 'PageDown') {
                event.preventDefault();
                if (pdfDocument && pdfPage < pdfDocument.numPages) _renderPdfPage(pdfPage + 1);
                else _showSlide(currentIndex + 1);
            } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
                event.preventDefault();
                if (pdfDocument && pdfPage > 1) _renderPdfPage(pdfPage - 1);
                else _showSlide(currentIndex - 1);
            } else if (event.key === ' ') {
                event.preventDefault();
                document.body.classList.toggle('dash-tv-paused');
            }
        }, true);
    }

    function render(container) {
        _clearPdf();
        if (stageResizeObserver) { stageResizeObserver.disconnect(); stageResizeObserver = null; }
        document.body.classList.add('monitor-mode');
        document.body.classList.add('sidebar-hidden');
        try { sessionStorage.setItem('mes_sidebar_hidden', '1'); } catch (e) {}
        currentConfig = _config();
        if (!currentConfig.items || !currentConfig.items.length) {
            container.innerHTML = '<div class="empty-state"><span class="material-symbols-outlined">slideshow</span><h4>실행할 슬라이드 구성이 없습니다.</h4><p>현황 모니터 구성 화면에서 기준서와 표준서를 선택한 뒤 저장하세요.</p><button class="btn btn-primary" type="button" onclick="Router.navigate(\'status-monitor-config\')">구성 화면으로 이동</button></div>';
            return;
        }
        container.innerHTML = `<div class="smc-run-shell">
            <header class="smc-run-bar"><div class="smc-run-title"><span class="material-symbols-outlined">monitor_heart</span><strong>${_esc(currentConfig.name || '현황 모니터')}</strong><span id="smRunSlideName" class="smc-run-slide-name"></span></div>
                <div class="smc-run-actions"><button class="smc-run-control" type="button" onclick="Router.navigate('status-monitor-config')"><span class="material-symbols-outlined">tune</span> 구성 수정</button><button class="smc-run-control" type="button" onclick="Router.toggleMonitorFullscreen && Router.toggleMonitorFullscreen()"><span class="material-symbols-outlined">fullscreen</span> 전체 화면</button></div></header>
            <main class="smc-run-stage" id="smRunStage"></main>
            <footer class="smc-run-foot"><div class="smc-run-dots" id="smRunDots">${currentConfig.items.map((_, i) => `<button type="button" class="smc-run-dot${i === 0 ? ' is-on' : ''}" data-index="${i}" title="${i + 1}번 슬라이드"></button>`).join('')}</div><span class="smc-run-hint">← → 페이지 이동 · Space 일시정지</span></footer>
        </div>`;
        const dots = document.getElementById('smRunDots');
        if (dots) dots.addEventListener('click', event => { const dot = event.target.closest('[data-index]'); if (dot) _showSlide(Number(dot.dataset.index)); });
        const stage = document.getElementById('smRunStage');
        stage.addEventListener('click', event => {
            const button = event.target.closest('[data-pdf-step]');
            if (button && pdfDocument) _renderPdfPage(pdfPage + Number(button.dataset.pdfStep));
        });
        if (stageResizeObserver) stageResizeObserver.disconnect();
        if (typeof ResizeObserver !== 'undefined') {
            stageResizeObserver = new ResizeObserver(function() { if (pdfDocument) _renderPdfPage(pdfPage); });
            stageResizeObserver.observe(stage);
        }
        _bindKeysOnce();
        document.body.classList.remove('dash-tv-paused');
        _showSlide(0); _startTimer();
        if (refreshTimer) clearInterval(refreshTimer);
        refreshTimer = setInterval(() => { if (Router.getCurrentPage && Router.getCurrentPage() === 'status-monitor') _showSlide(currentIndex); }, 300000);
    }

    return { render };
})();
