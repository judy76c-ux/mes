/**
 * UIUtils — 전역 UI 유틸리티
 * toast / modal / formatNumber / date helpers / badge 등
 * 모든 모듈에서 UIUtils.xxx() 형태로 사용
 */

const UIUtils = (function () {
    'use strict';

    let modalDragObserverInitialized = false;

    // ── 태블릿/모바일 뒤로가기(<) 가드 ──────────────────────────────────
    // 입력 창(모달)이 열려 있을 때 하드웨어 뒤로가기 버튼을 누르면 창이 닫히거나
    // 페이지가 이동해 입력값이 사라지는 것을 막는다. 모달이 열리면 히스토리 상태를
    // 하나 쌓아 두고, 뒤로가기가 눌리면 그 상태만 소비시켜 입력 창을 그대로 유지한다.
    let modalBackGuardArmed = false;

    function _armModalBackGuard() {
        if (modalBackGuardArmed) return;
        try {
            history.pushState({ __mesModalGuard: true }, '');
            modalBackGuardArmed = true;
        } catch (e) { /* history 미지원 환경 무시 */ }
    }

    function _releaseModalBackGuard() {
        // 정상 닫기(X·취소·저장 완료 등)로 닫힌 경우, 쌓아 둔 가드 상태를 정리한다.
        if (!modalBackGuardArmed) return;
        modalBackGuardArmed = false;
        try { history.back(); } catch (e) { /* 무시 */ }
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('popstate', function () {
            const overlay = document.getElementById('modal');
            const modalOpen = !!(overlay && overlay.classList.contains('active'));
            modalBackGuardArmed = false; // 방금 우리가 쌓아 둔 가드 상태가 소비됨
            if (modalOpen) {
                // 입력 창을 그대로 둔다 — 뒤로가기를 무효화하고 가드를 다시 건다.
                _armModalBackGuard();
            }
        });
    }

    // ── 날짜 유틸 ────────────────────────────────────────────────────────
    // 로컬(브라우저) 기준 날짜 — toISOString(UTC)는 KST 00:00~08:59에 하루 전으로 어긋남
    function _pad2(n) {
        return String(n).padStart(2, '0');
    }

    function _localYmd(d) {
        return d.getFullYear() + '-' + _pad2(d.getMonth() + 1) + '-' + _pad2(d.getDate());
    }

    function _localHm(d) {
        return _pad2(d.getHours()) + ':' + _pad2(d.getMinutes());
    }

    function today() {
        return _localYmd(new Date());
    }

    function now() {
        const d = new Date();
        return _localYmd(d) + ' ' + _localHm(d) + ':' + _pad2(d.getSeconds());
    }

    function monthAgo() {
        const d = new Date();
        d.setMonth(d.getMonth() - 1);
        return _localYmd(d);
    }

    function daysAgo(n) {
        const d = new Date();
        d.setDate(d.getDate() - n);
        return _localYmd(d);
    }

    // ── 숫자 포맷 ─────────────────────────────────────────────────────────
    /** 차종 표기 정규화 — 'GOLF_7' / 'GOLF-7' / 'golf 7' 을 같은 차종으로 본다.
     *  (제품·계획은 GOLF_7, 사출 자재·창고는 GOLF-7 처럼 마스터마다 표기가 달라 입고 연결이 끊김) */
    function normCarModel(v) {
        return String(v == null ? '' : v).toUpperCase().replace(/[\s_\-]+/g, '');
    }

    function sameCarModel(a, b) {
        return normCarModel(a) === normCarModel(b);
    }

    function formatNumber(n) {
        if (n == null || n === '') return '-';
        const num = Number(n);
        if (isNaN(num)) return String(n);
        if (num === 0) return '-';
        return num.toLocaleString('ko-KR');
    }

    /** number input value용 — 쉼표 제거, 유효하지 않으면 0 */
    function toInputNumber(n, fallback) {
        if (n == null || n === '') return String(fallback == null ? 0 : fallback);
        const cleaned = String(n).replace(/,/g, '').replace(/\s+/g, '').trim();
        if (!cleaned || cleaned === '-') return String(fallback == null ? 0 : fallback);
        const num = Number(cleaned);
        return Number.isFinite(num) ? String(num) : String(fallback == null ? 0 : fallback);
    }

    function sanitizeNumberInputs(root) {
        if (!root || !root.querySelectorAll) return;
        root.querySelectorAll('input[type="number"]').forEach(function(el) {
            const raw = el.getAttribute('value');
            const current = el.value;
            const src = raw != null && raw !== '' ? raw : current;
            if (src == null || src === '') return;
            if (/[,\s]/.test(String(src)) || src === '-') {
                el.value = toInputNumber(src, 0);
            }
        });
    }

    // ── 토스트 알림 ───────────────────────────────────────────────────────
    // type: 'success' | 'error' | 'warning' | 'info'
    function toast(message, type) {
        const container = document.getElementById('toastContainer');
        if (!container) { console.log('[toast]', message); return; }

        const colorMap = {
            success: '#10b981',
            error:   '#ef4444',
            warning: '#f59e0b',
            info:    '#3b82f6'
        };
        const iconMap = {
            success: 'check_circle',
            error:   'error',
            warning: 'warning',
            info:    'info'
        };
        const t = type || 'info';
        const color = colorMap[t] || colorMap.info;
        const icon  = iconMap[t]  || iconMap.info;

        const el = document.createElement('div');
        el.style.cssText = `
            display:flex;align-items:center;gap:10px;
            background:#fff;border-left:4px solid ${color};
            border-radius:8px;padding:12px 16px;
            box-shadow:0 4px 16px rgba(0,0,0,0.12);
            font-size:.85rem;color:#1e293b;font-weight:600;
            animation:slideInRight .25s ease;max-width:360px;
            pointer-events:auto;cursor:pointer;`;
        el.innerHTML = `<span class="material-symbols-outlined" style="font-size:18px;color:${color};">${icon}</span>${_esc(message)}`;
        el.addEventListener('click', () => el.remove());
        container.appendChild(el);

        setTimeout(() => {
            el.style.animation = 'fadeOut .3s ease forwards';
            setTimeout(() => el.remove(), 300);
        }, 3500);
    }

    function _clamp(value, min, max) {
        return Math.min(Math.max(value, min), max);
    }

    function _resetModalPosition(box) {
        if (!box) return;
        box.style.left = '';
        box.style.top = '';
        box.style.right = '';
        box.style.bottom = '';
        box.style.position = '';
        box.style.margin = '';
        box.style.transform = '';
    }

    function _findDragHandle(box) {
        if (!box) return null;
        return box.querySelector('.modal-header, [data-modal-drag-handle]') || box.firstElementChild || box;
    }

    function _primeDraggableBoxPosition(box) {
        if (!box) return;
        const rect = box.getBoundingClientRect();
        box.style.position = 'fixed';
        box.style.left = `${Math.max(8, rect.left)}px`;
        box.style.top = `${Math.max(8, rect.top)}px`;
        box.style.margin = '0';
        box.style.transform = 'none';
    }

    function makeDraggableModal(box, handle) {
        if (!box) return;
        const dragHandle = handle || _findDragHandle(box);
        if (!dragHandle) return;

        // 모달을 다시 열 때마다 핸들을 갱신 (이전 바인딩으로 드래그가 죽은 경우 복구)
        if (box._modalDragCleanup) {
            try { box._modalDragCleanup(); } catch (e) { /* ignore */ }
            box._modalDragCleanup = null;
        }
        box.dataset.draggableModalBound = 'true';
        dragHandle.dataset.modalDragHandle = 'true';
        dragHandle.style.cursor = 'grab';
        if (!dragHandle.getAttribute('title')) {
            dragHandle.setAttribute('title', '드래그하여 창 이동');
        }

        function onHandleDown(event) {
            if (event.button !== 0) return;
            if (event.target.closest('button, a, input, select, textarea, label, [role="button"], .btn, .modal-close-btn')) return;
            event.preventDefault();

            _primeDraggableBoxPosition(box);
            const rect = box.getBoundingClientRect();
            const startX = event.clientX;
            const startY = event.clientY;
            const startLeft = rect.left;
            const startTop = rect.top;
            const boxW = rect.width;
            const boxH = rect.height;

            document.body.style.userSelect = 'none';
            dragHandle.style.cursor = 'grabbing';

            function onMove(moveEvent) {
                const nextLeft = _clamp(startLeft + (moveEvent.clientX - startX), 8, Math.max(8, window.innerWidth - boxW - 8));
                const nextTop = _clamp(startTop + (moveEvent.clientY - startY), 8, Math.max(8, window.innerHeight - Math.min(boxH, window.innerHeight) - 8));
                box.style.left = `${nextLeft}px`;
                box.style.top = `${nextTop}px`;
            }

            function onUp() {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
                document.body.style.userSelect = '';
                dragHandle.style.cursor = 'grab';
            }

            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
        }

        dragHandle.addEventListener('mousedown', onHandleDown);
        box._modalDragCleanup = function() {
            dragHandle.removeEventListener('mousedown', onHandleDown);
            delete box.dataset.draggableModalBound;
        };
    }

    function _looksLikeFullOverlay(el) {
        if (!(el instanceof HTMLElement)) return false;
        const style = window.getComputedStyle(el);
        if (style.position !== 'fixed') return false;
        if (el.classList.contains('modal-overlay')) return true;
        const rect = el.getBoundingClientRect();
        return rect.width >= window.innerWidth * 0.7 && rect.height >= window.innerHeight * 0.7;
    }

    function _enhanceDraggableModals(root) {
        if (!(root instanceof HTMLElement)) return;

        if (root.classList?.contains('modal-overlay')) {
            const box = root.querySelector('.modal-container') || root.firstElementChild;
            makeDraggableModal(box);
        }

        if (_looksLikeFullOverlay(root) && root.firstElementChild instanceof HTMLElement) {
            makeDraggableModal(root.firstElementChild);
        }

        root.querySelectorAll?.('.modal-overlay').forEach((overlay) => {
            const box = overlay.querySelector('.modal-container') || overlay.firstElementChild;
            makeDraggableModal(box);
        });
    }

    function _initModalDragObserver() {
        if (modalDragObserverInitialized) return;
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', _initModalDragObserver, { once: true });
            return;
        }
        modalDragObserverInitialized = true;
        _enhanceDraggableModals(document.body);

        const observer = new MutationObserver((mutations) => {
            mutations.forEach((mutation) => {
                mutation.addedNodes.forEach((node) => {
                    if (node instanceof HTMLElement) _enhanceDraggableModals(node);
                });
            });
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    // ── 모달 ──────────────────────────────────────────────────────────────
    // options: { title, body, footer, buttons, size }
    // buttons: [{ label, class, onClick }]
    // size: 'sm' | 'md' | 'lg' | 'xl' | 'xxl'
    //
    // 중첩 모달: 이미 열린 상태에서 showModal 하면 현재 내용을 스택에 저장하고,
    // closeModal 시 한 단계만 닫아 이전 창(예: 생산 계획 등록)을 복원한다.
    let _modalStack = [];
    let _modalCurrentOptions = null;
    let _childModalCurrentOptions = null;

    function _syncFormValuesToDom(root) {
        if (!root) return;
        root.querySelectorAll('input, select, textarea').forEach(function(el) {
            const tag = (el.tagName || '').toUpperCase();
            const type = String(el.type || '').toLowerCase();
            if (tag === 'TEXTAREA') {
                el.textContent = el.value;
            } else if (tag === 'SELECT') {
                Array.from(el.options).forEach(function(opt) {
                    if (opt.selected) opt.setAttribute('selected', 'selected');
                    else opt.removeAttribute('selected');
                });
            } else if (type === 'checkbox' || type === 'radio') {
                if (el.checked) el.setAttribute('checked', 'checked');
                else el.removeAttribute('checked');
            } else {
                el.setAttribute('value', el.value);
            }
        });
    }

    function _captureModalSnapshot() {
        const overlay = document.getElementById('modal');
        const titleEl = document.getElementById('modalTitle');
        const bodyEl = document.getElementById('modalBody');
        const footerEl = document.getElementById('modalFooter');
        if (!overlay || !overlay.classList.contains('active')) return null;
        _syncFormValuesToDom(bodyEl);
        _syncFormValuesToDom(footerEl);
        const container = overlay.querySelector('.modal-container');
        const header = overlay.querySelector('.modal-header');
        return {
            title: titleEl ? titleEl.innerHTML : '',
            body: bodyEl ? bodyEl.innerHTML : '',
            footer: footerEl ? footerEl.innerHTML : '',
            maxWidth: container ? (container.style.getPropertyValue('max-width') || '') : '',
            borderTop: container ? container.style.borderTop : '',
            boxShadow: container ? container.style.boxShadow : '',
            headerClassName: header ? header.className : '',
            options: _modalCurrentOptions
        };
    }

    function _bindModalChrome(options) {
        options = options || {};
        const overlay = document.getElementById('modal');
        const container = overlay && overlay.querySelector('.modal-container');
        const header = overlay && overlay.querySelector('.modal-header');
        const closeBtn = document.getElementById('modalCloseBtn');
        if (closeBtn) closeBtn.onclick = function() { closeModal(); };
        if (overlay) {
            overlay.onclick = function(e) {
                if (e.target === overlay && options.allowBackdropClose === true) closeModal();
            };
        }
        if (container && header) makeDraggableModal(container, header);
    }

    function _restoreModalSnapshot(snap) {
        if (!snap) return;
        const overlay = document.getElementById('modal');
        const titleEl = document.getElementById('modalTitle');
        const bodyEl = document.getElementById('modalBody');
        const footerEl = document.getElementById('modalFooter');
        const container = overlay && overlay.querySelector('.modal-container');
        const header = overlay && overlay.querySelector('.modal-header');
        if (titleEl) titleEl.innerHTML = snap.title || '';
        if (bodyEl) bodyEl.innerHTML = snap.body || '';
        if (footerEl) footerEl.innerHTML = snap.footer || '';
        if (container) {
            if (snap.maxWidth) container.style.setProperty('max-width', snap.maxWidth, 'important');
            container.style.borderTop = snap.borderTop || '';
            container.style.boxShadow = snap.boxShadow || '';
            _resetModalPosition(container);
        }
        if (header && snap.headerClassName) header.className = snap.headerClassName;
        _modalCurrentOptions = snap.options || null;
        overlay.classList.add('active');
        _bindModalChrome(_modalCurrentOptions || {});
    }

    function openModal(options) {
        // replace: 열린 창을 스택에 쌓지 않고 그 자리에서 교체한다(같은 상세창을 수정·삭제 후 다시 그릴 때).
        // 쌓아 두면 '닫기' 시 갱신 전 스냅샷이 복원되어 새로고침해야 반영된 것처럼 보인다.
        // 교체 전 창이 열린 시점의 변경 버전을 이어받아, 최종 닫기 때 페이지 갱신 판단이 누락되지 않게 한다.
        if (options && typeof options === 'object' && options.replace && _modalCurrentOptions &&
            options._storageMutationVersionAtOpen == null && _modalCurrentOptions._storageMutationVersionAtOpen != null) {
            options._storageMutationVersionAtOpen = _modalCurrentOptions._storageMutationVersionAtOpen;
        }
        if (options && typeof options === 'object' && options._storageMutationVersionAtOpen == null &&
            typeof Storage !== 'undefined' && typeof Storage.getMutationVersion === 'function') {
            options._storageMutationVersionAtOpen = Storage.getMutationVersion();
        }
        const overlay = document.getElementById('modal');
        const titleEl = document.getElementById('modalTitle');
        const bodyEl  = document.getElementById('modalBody');
        const footerEl= document.getElementById('modalFooter');
        if (!overlay) return;

        // 이미 열린 모달이 있으면 스택에 보존 후 교체 (입력값 포함)
        if (overlay.classList.contains('active') && !options.replace) {
            const snap = _captureModalSnapshot();
            if (snap) _modalStack.push(snap);
        }

        const container = overlay.querySelector('.modal-container');
        const header = overlay.querySelector('.modal-header');
        if (header) {
            header.classList.remove('plan-day-modal-header');
            header.querySelector('.plan-day-line-switch')?.remove();
            header.setAttribute('data-modal-drag-handle', 'true');
        }
        if (container) {
            container.style.borderTop = '';
            container.style.boxShadow = '';
            _resetModalPosition(container);
            const sizeMap = {
                sm: 'min(504px, calc(100vw - 32px))',
                md: 'min(1104px, calc(100vw - 32px))',
                lg: 'min(1320px, calc(100vw - 32px))',
                xl: 'min(1488px, calc(100vw - 24px))',
                xxl: 'min(1632px, calc(100vw - 16px))',
                xxxl: 'min(1800px, calc(100vw - 16px))'
            };
            const resolvedWidth = sizeMap[options.size || 'md'] || options.size || sizeMap.md;
            container.style.setProperty('max-width', resolvedWidth, 'important');
            // 클래스도 맞춤 (CSS !important 와의 충돌 방지)
            container.classList.remove('modal-sm', 'modal-md', 'modal-lg', 'modal-xl', 'modal-xxl', 'modal-xxxl', 'modal-tall');
            if (options.size && sizeMap[options.size]) {
                container.classList.add('modal-' + options.size);
            } else if (!options.size) {
                container.classList.add('modal-md');
            }
            if (options.tall) {
                container.classList.add('modal-tall');
            }
        }

        if (titleEl) titleEl.innerHTML = options.title || '';
        if (bodyEl) {
            bodyEl.innerHTML = options.body || '';
            sanitizeNumberInputs(bodyEl);
        }

        // 버튼
        if (footerEl) {
            if (options.footer) {
                footerEl.innerHTML = options.footer;
            } else if (Array.isArray(options.buttons) && options.buttons.length) {
                footerEl.innerHTML = options.buttons.map(b =>
                    `<button class="btn ${b.class || 'btn-secondary'}" data-btn-label="${_esc(b.label)}">${_esc(b.label)}</button>`
                ).join('');
                // attach event listeners
                options.buttons.forEach(b => {
                    const el = footerEl.querySelector(`[data-btn-label="${CSS.escape(b.label)}"]`);
                    if (el && typeof b.onClick === 'function') el.addEventListener('click', b.onClick);
                });
            } else {
                footerEl.innerHTML = '';
            }
        }

        _modalCurrentOptions = options;
        overlay.classList.add('active');
        _armModalBackGuard();
        _bindModalChrome(options);
    }

    // showModal: 객체 형식({ title, body, footer, size }) 또는 위치 인자(title, body, footer, size) 모두 지원
    function showModal(titleOrOptions, body, footer, size) {
        if (titleOrOptions !== null && typeof titleOrOptions === 'object') {
            openModal(titleOrOptions);
        } else {
            openModal({ title: titleOrOptions, body, footer, size });
        }
    }

    function isPrimaryModalOpen() {
        const overlay = document.getElementById('modal');
        return !!(overlay && overlay.classList.contains('active'));
    }

    function isChildModalOpen() {
        const overlay = document.getElementById('modalChild');
        return !!(overlay && overlay.classList.contains('active'));
    }

    /** 기본 모달(#modal)과 별도 레이어 — 생산계획 등록 창을 유지한 채 사출/도료 정보 표시 */
    function openChildModal(options) {
        options = options || {};
        if (options._storageMutationVersionAtOpen == null &&
            typeof Storage !== 'undefined' && typeof Storage.getMutationVersion === 'function') {
            options._storageMutationVersionAtOpen = Storage.getMutationVersion();
        }
        _childModalCurrentOptions = options;
        let overlay = document.getElementById('modalChild');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'modalChild';
            overlay.className = 'modal-overlay modal-child-overlay';
            overlay.innerHTML =
                '<div class="modal-container">' +
                '<div class="modal-header" data-modal-drag-handle="true">' +
                '<h3 id="modalChildTitle"></h3>' +
                '<button class="modal-close-btn" id="modalChildCloseBtn" type="button">' +
                '<span class="material-symbols-outlined">close</span></button></div>' +
                '<div class="modal-body" id="modalChildBody"></div>' +
                '<div class="modal-footer" id="modalChildFooter"></div></div>';
            document.body.appendChild(overlay);
        }
        const titleEl = document.getElementById('modalChildTitle');
        const bodyEl = document.getElementById('modalChildBody');
        const footerEl = document.getElementById('modalChildFooter');
        const container = overlay.querySelector('.modal-container');
        const header = overlay.querySelector('.modal-header');

        if (container) {
            _resetModalPosition(container);
            const sizeMap = {
                sm: 'min(504px, calc(100vw - 32px))',
                md: 'min(1104px, calc(100vw - 32px))',
                lg: 'min(1320px, calc(100vw - 32px))',
                xl: 'min(1488px, calc(100vw - 24px))',
                xxl: 'min(1632px, calc(100vw - 16px))',
                xxxl: 'min(1800px, calc(100vw - 16px))'
            };
            const resolvedWidth = sizeMap[options.size || 'md'] || options.size || sizeMap.md;
            container.style.setProperty('max-width', resolvedWidth, 'important');
            container.classList.remove('modal-sm', 'modal-md', 'modal-lg', 'modal-xl', 'modal-xxl', 'modal-xxxl');
            if (options.size && sizeMap[options.size]) {
                container.classList.add('modal-' + options.size);
            } else if (!options.size) {
                container.classList.add('modal-md');
            }
        }
        if (titleEl) titleEl.innerHTML = options.title || '';
        if (bodyEl) bodyEl.innerHTML = options.body || '';
        if (footerEl) {
            if (options.footer) footerEl.innerHTML = options.footer;
            else if (Array.isArray(options.buttons) && options.buttons.length) {
                footerEl.innerHTML = options.buttons.map(function(b) {
                    return `<button class="btn ${b.class || 'btn-secondary'}" data-child-btn="${_esc(b.label)}">${_esc(b.label)}</button>`;
                }).join('');
                options.buttons.forEach(function(b) {
                    const el = footerEl.querySelector(`[data-child-btn="${CSS.escape(b.label)}"]`);
                    if (el && typeof b.onClick === 'function') el.addEventListener('click', b.onClick);
                });
            } else {
                footerEl.innerHTML = '<button class="btn btn-secondary" type="button" onclick="UIUtils.closeChildModal()">닫기</button>';
            }
        }

        overlay.classList.add('active');
        const closeBtn = document.getElementById('modalChildCloseBtn');
        if (closeBtn) closeBtn.onclick = function() { closeChildModal(); };
        overlay.onclick = function(e) {
            if (e.target === overlay && options.allowBackdropClose === true) closeChildModal();
        };
        if (container && header) makeDraggableModal(container, header);
    }

    function showChildModal(titleOrOptions, body, footer, size) {
        if (titleOrOptions !== null && typeof titleOrOptions === 'object') {
            openChildModal(titleOrOptions);
        } else {
            openChildModal({ title: titleOrOptions, body: body, footer: footer, size: size });
        }
    }

    function closeChildModal() {
        const overlay = document.getElementById('modalChild');
        if (!overlay) return;
        const closingOptions = _childModalCurrentOptions;
        _childModalCurrentOptions = null;
        overlay.classList.remove('active');
        const container = overlay.querySelector('.modal-container');
        if (container) _resetModalPosition(container);
        const bodyEl = document.getElementById('modalChildBody');
        const footerEl = document.getElementById('modalChildFooter');
        if (bodyEl) bodyEl.innerHTML = '';
        if (footerEl) footerEl.innerHTML = '';
        if (!isPrimaryModalOpen()) _refreshPageAfterModalMutation(closingOptions);
    }

    function _refreshPageAfterModalMutation(options) {
        if (!options || options._storageMutationVersionAtOpen == null ||
            typeof Storage === 'undefined' || typeof Storage.getMutationInfoSince !== 'function') return;
        const mutation = Storage.getMutationInfoSince(options._storageMutationVersionAtOpen);
        if (!mutation.changed || typeof Router === 'undefined' || typeof Router.renderModule !== 'function' ||
            typeof Router.getCurrentPage !== 'function') return;
        const page = Router.getCurrentPage();
        const refreshStores = (typeof Storage.refresh === 'function')
            ? mutation.stores.map(function (store) { return Storage.refresh(store); }) : [];
        Promise.all(refreshStores).finally(function () {
            if (Router.getCurrentPage() !== page) return;
            Router.renderModule(page);
            if (typeof MesZoomFit !== 'undefined' && MesZoomFit.schedule) MesZoomFit.schedule();
        });
    }

    function closeModal() {
        // 하위 정보창이 있으면 먼저 닫음
        if (isChildModalOpen()) closeChildModal();

        // 중첩 모달이면 한 단계만 닫고 이전 창 복원
        if (_modalStack.length) {
            const snap = _modalStack.pop();
            _restoreModalSnapshot(snap);
            return;
        }

        const closingOptions = _modalCurrentOptions;
        const overlay = document.getElementById('modal');
        if (overlay) {
            overlay.classList.remove('active');
            const header = overlay.querySelector('.modal-header');
            const container = overlay.querySelector('.modal-container');
            if (header) {
                header.classList.remove('plan-day-modal-header');
                header.querySelector('.plan-day-line-switch')?.remove();
            }
            if (container) {
                container.style.borderTop = '';
                container.style.boxShadow = '';
                _resetModalPosition(container);
            }
        }
        _modalCurrentOptions = null;
        _modalStack = [];
        _releaseModalBackGuard();
        if (closingOptions && typeof closingOptions.onClose === 'function') {
            try { closingOptions.onClose(); }
            catch (e) { console.warn('[UIUtils] modal onClose callback failed:', e); }
        }
        _refreshPageAfterModalMutation(closingOptions);
    }

    /** 중첩 스택·자식 모달까지 모두 닫고 오버레이를 비운다 (삭제 완료 후 등) */
    function closeAllModals() {
        const closingOptions = _modalStack.length && _modalStack[0].options
            ? _modalStack[0].options : _modalCurrentOptions;
        try { if (isChildModalOpen()) closeChildModal(); } catch (e) { /* ignore */ }
        _modalStack = [];
        _modalCurrentOptions = null;
        const overlay = document.getElementById('modal');
        if (overlay) {
            overlay.classList.remove('active');
            const header = overlay.querySelector('.modal-header');
            const container = overlay.querySelector('.modal-container');
            if (header) {
                header.classList.remove('plan-day-modal-header');
                header.querySelector('.plan-day-line-switch')?.remove();
            }
            if (container) {
                container.style.borderTop = '';
                container.style.boxShadow = '';
                _resetModalPosition(container);
            }
            const titleEl = document.getElementById('modalTitle');
            const bodyEl = document.getElementById('modalBody');
            const footerEl = document.getElementById('modalFooter');
            if (titleEl) titleEl.innerHTML = '';
            if (bodyEl) bodyEl.innerHTML = '';
            if (footerEl) footerEl.innerHTML = '';
        }
        const child = document.getElementById('modalChild');
        if (child) child.classList.remove('active');
        // history.back() 없이 가드만 해제 — 닫기 직후 popstate로 창이 다시 보이는 경합 방지
        modalBackGuardArmed = false;
        _refreshPageAfterModalMutation(closingOptions);
    }

    // ── 확인 다이얼로그 ───────────────────────────────────────────────────
    function confirm(message, onConfirm, onCancel) {
        let settled = false;
        const cleanup = () => {
            document.removeEventListener('keydown', keyHandler, true);
        };
        const accept = () => {
            if (settled) return;
            settled = true;
            cleanup();
            closeModal();
            if (typeof onConfirm === 'function') onConfirm();
        };
        const cancel = () => {
            if (settled) return;
            settled = true;
            cleanup();
            closeModal();
            if (typeof onCancel === 'function') onCancel();
        };
        const keyHandler = (e) => {
            if (e.key === 'Enter') {
                const tag = (e.target && e.target.tagName || '').toLowerCase();
                if (tag === 'textarea' || (tag === 'input' && e.target.type === 'text')) return;
                e.preventDefault();
                accept();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                cancel();
            }
        };
        openModal({
            title: '확인',
            body:  `<p style="margin:8px 0;font-size:.9rem;color:var(--text-primary);">${_esc(message)}</p>`,
            buttons: [
                { label: '확인', class: 'btn-primary',   onClick: accept },
                { label: '취소', class: 'btn-secondary', onClick: cancel }
            ]
        });
        document.addEventListener('keydown', keyHandler, true);
        setTimeout(() => {
            const btn = document.querySelector('#modal .modal-footer .btn-primary, .modal-footer .btn-primary');
            if (btn) btn.focus();
        }, 50);
    }

    // ── 배지 HTML ─────────────────────────────────────────────────────────
    // badge(text, type)  — type은 색상 키워드 또는 색상 문자열
    const _BADGE_COLORS = {
        '합격': '#10b981', '불합격': '#ef4444', '보류': '#f59e0b',
        '완료': '#10b981', '대기': '#f59e0b',   '진행': '#3b82f6',
        '취소': '#94a3b8', '반려': '#ef4444',   '승인': '#10b981',
        'success': '#10b981', 'error': '#ef4444', 'warning': '#f59e0b',
        'info': '#3b82f6',    'default': '#64748b'
    };

    function badge(text, colorOrKey) {
        if (text == null || text === '') return '';
        const t = String(text);
        let color;
        if (colorOrKey && colorOrKey.startsWith('#')) {
            color = colorOrKey;
        } else {
            color = _BADGE_COLORS[colorOrKey] || _BADGE_COLORS[t] || _BADGE_COLORS.default;
        }
        return `<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:.72rem;
                font-weight:700;background:${color}20;color:${color};border:1px solid ${color}44;">
                ${_esc(t)}</span>`;
    }

    // ── 아이템 타입 배지 (차종/품명/색상) ──────────────────────────────────
    function itemTypeBadge(carModel, partName, color) {
        const parts = [carModel, partName, color].filter(Boolean).map(s => _esc(String(s)));
        if (!parts.length) return '';
        return `<span style="display:inline-flex;gap:4px;align-items:center;">
            ${parts.map(p => `<span style="background:#f1f5f9;border-radius:4px;padding:1px 6px;
                font-size:.7rem;font-weight:700;color:#475569;">${p}</span>`).join('')}
        </span>`;
    }

    /**
     * 기초정보(제품 마스터 · 사출자재 마스터)에 등록된 차종 집합.
     *
     * 차종 목록을 거래 기록(입출고·실적)에서 긁어 만들면, 잘못 들어간 값이 그대로
     * 드롭다운에 올라온다(사용자 보고: '사출', '사출"', '7"', '리 "' 등 기초정보에 없는 차종).
     * 차종의 기준은 기초정보 한 곳이어야 하므로, 여기서 허용 목록을 만든다.
     */
    function masterCarModelSet() {
        const set = new Set();
        if (typeof Storage === 'undefined' || !Storage.getAll || typeof DB === 'undefined' || !DB.STORES) return set;
        ['PRODUCTS', 'INJECTION_MATERIALS'].forEach(key => {
            if (!DB.STORES[key]) return;
            (Storage.getAll(DB.STORES[key]) || []).forEach(m => {
                const car = String((m && m.carModel) || '').trim();
                if (car) set.add(car);
            });
        });
        return set;
    }

    /** 기초정보에 없는 차종을 걸러낸다. 기초정보가 비어 있으면(초기 셋업 등) 손대지 않는다. */
    function filterKnownCarModels(values) {
        const list = (values || []).map(v => String(v || '').trim()).filter(Boolean);
        const known = masterCarModelSet();
        if (!known.size) return list;
        return list.filter(v => known.has(v));
    }

    /** 차종 표시 — 제품 기본정보에서 그 차종의 제품이 모두 A/S품이면 "차종 (A/S)" */
    let _asCarCache = null;
    function _asCarSet() {
        try {
            const prods = (typeof Storage !== 'undefined' && DB && DB.STORES) ? (Storage.getAll(DB.STORES.PRODUCTS) || []) : [];
            // 제품 수만 같고 차종/품목구분만 수정된 경우에도 A/S 판정을 다시 계산한다.
            const sig = prods.map(function (p) {
                return [p && p.id, p && p.carModel, p && p.itemType].join('|');
            }).join('\u0001');
            if (_asCarCache && _asCarCache.sig === sig) return _asCarCache.set;
            const by = {};
            prods.forEach(function (p) {
                // 제품 마스터와 재고/자재 마스터의 표기 차이(GOLF_7/GOLF-7)를
                // 같은 차종으로 묶어 A/S 전용 차종 판정이 누락되지 않게 한다.
                const c = normCarModel((p && p.carModel) || '');
                if (!c) return;
                const as = ItemType.isAs(p && p.itemType);
                by[c] = (by[c] === undefined) ? as : (by[c] && as);
            });
            const set = new Set(Object.keys(by).filter(function (c) { return by[c]; }));
            _asCarCache = { sig: sig, set: set };
            return set;
        } catch (e) { return new Set(); }
    }
    function isAsCarModel(carModel) {
        const c = normCarModel(carModel);
        return !!c && _asCarSet().has(c);
    }
    function carModelLabel(carModel) {
        const c = String(carModel == null ? '' : carModel).trim();
        if (!c) return '';
        return _asCarSet().has(normCarModel(c)) ? c + ' (A/S품)' : c;
    }

    function sortCarModels(values, sourceRows) {
        const models = [...new Set(filterKnownCarModels(values))];
        const rows = Array.isArray(sourceRows) && sourceRows.length
            ? sourceRows
            : (typeof Storage !== 'undefined' && Storage.getAll && typeof DB !== 'undefined'
                ? (Storage.getAll(DB.STORES.PRODUCTS) || [])
                : []);
        const massModels = new Set();
        rows.forEach(r => {
            const car = String((r && r.carModel) || '').trim();
            const itemType = String((r && r.itemType) || '').trim();
            if (car && itemType.includes('양산')) massModels.add(car);
        });
        return models.sort((a, b) => {
            const am = massModels.has(a) ? 0 : 1;
            const bm = massModels.has(b) ? 0 : 1;
            if (am !== bm) return am - bm;
            return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
        });
    }

    // ── 페이지네이션 ──────────────────────────────────────────────────────
    // renderPagination(currentPage, totalPages, onPageClick)
    function renderPagination(currentPage, totalPages, onPageClick) {
        if (!totalPages || totalPages <= 1) return '';
        const pages = [];
        const cur = Number(currentPage) || 1;
        const tot = Number(totalPages) || 1;

        pages.push(`<button onclick="${onPageClick}(1)" ${cur===1?'disabled':''}
            style="padding:4px 8px;margin:0 2px;border-radius:4px;border:1px solid var(--border-color);
                   background:${cur===1?'var(--bg-tertiary)':'#fff'};cursor:pointer;">&laquo;</button>`);

        const range = [];
        for (let p = Math.max(1, cur-2); p <= Math.min(tot, cur+2); p++) range.push(p);
        range.forEach(p => {
            pages.push(`<button onclick="${onPageClick}(${p})"
                style="padding:4px 10px;margin:0 2px;border-radius:4px;
                       border:1px solid ${p===cur?'var(--accent-blue)':'var(--border-color)'};
                       background:${p===cur?'var(--accent-blue)':'#fff'};
                       color:${p===cur?'#fff':'inherit'};cursor:pointer;font-weight:${p===cur?700:400};">${p}</button>`);
        });

        pages.push(`<button onclick="${onPageClick}(${tot})" ${cur===tot?'disabled':''}
            style="padding:4px 8px;margin:0 2px;border-radius:4px;border:1px solid var(--border-color);
                   background:${cur===tot?'var(--bg-tertiary)':'#fff'};cursor:pointer;">&raquo;</button>`);

        return `<div style="display:flex;justify-content:center;align-items:center;
                            gap:0;padding:12px 0;flex-wrap:wrap;">
            ${pages.join('')}
        </div>`;
    }

    // ── 내부 이스케이프 ───────────────────────────────────────────────────
    function _esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g,'&amp;').replace(/</g,'&lt;')
            .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    // ── 토스트 애니메이션 CSS 삽입 (한 번만) ─────────────────────────────
    (function _injectStyles() {
        if (document.getElementById('_uiUtilsStyle')) return;
        const style = document.createElement('style');
        style.id = '_uiUtilsStyle';
        style.textContent = `
            @keyframes slideInRight {
                from { opacity:0; transform:translateX(30px); }
                to   { opacity:1; transform:translateX(0); }
            }
            @keyframes fadeOut {
                to { opacity:0; transform:translateX(30px); }
            }
            .toast-container {
                position:fixed;bottom:24px;right:24px;
                display:flex;flex-direction:column;gap:8px;
                z-index:9999;pointer-events:none;
            }
            [data-modal-drag-handle="true"] {
                cursor: move;
            }
        `;
        document.head.appendChild(style);
    })();

    _initModalDragObserver();

    // ── 컬러 별칭 정규화 (BK→black, 블랙→black 등) ───────────────────────
    // 별칭 표·긴 키 우선 순서는 고정이라 한 번만 만들고, 결과는 입력별로 기억한다
    // (사출 자재 창고 등에서 같은 컬러를 수천 번 정규화한다).
    let _colorAliasMap = null;
    let _colorAliasKeys = null;
    const _colorAliasCache = new Map();
    function normalizeColorAlias(c) {
        const raw = String(c || '');
        const hit = _colorAliasCache.get(raw);
        if (hit !== undefined) return hit;
        const out = _normalizeColorAliasUncached(raw);
        if (_colorAliasCache.size > 5000) _colorAliasCache.clear();
        _colorAliasCache.set(raw, out);
        return out;
    }

    function _normalizeColorAliasUncached(c) {
        const s = String(c || '').trim().toLowerCase().replace(/\s+/g, '');
        const MAP = _colorAliasMap || (_colorAliasMap = {
            '블랙': 'black', '검정': 'black', '검은색': 'black', '흑': 'black',
            '화이트': 'white', '흰색': 'white', '백색': 'white', '백': 'white',
            '그레이': 'gray', '회색': 'gray', '그레': 'gray',
            '실버': 'silver', '은색': 'silver', '은': 'silver',
            '레드': 'red', '빨강': 'red', '빨간색': 'red', '적색': 'red',
            '블루': 'blue', '파랑': 'blue', '파란색': 'blue', '청색': 'blue',
            '그린': 'green', '초록': 'green', '녹색': 'green',
            '옐로우': 'yellow', '노랑': 'yellow', '노란색': 'yellow', '황색': 'yellow',
            '골드': 'gold', '금색': 'gold', '금': 'gold',
            '오렌지': 'orange', '주황': 'orange', '주황색': 'orange',
            '퍼플': 'purple', '보라': 'purple', '보라색': 'purple',
            '브라운': 'brown', '갈색': 'brown',
            '베이지': 'beige', '크림': 'beige',
            'bk': 'black', 'blk': 'black',
            'wh': 'white', 'wht': 'white',
            'si': 'silver', 'sil': 'silver', 'sl': 'silver',
            'gy': 'gray', 'gry': 'gray',
            'rd': 'red',
            'bl': 'blue', 'blu': 'blue',
            'gn': 'green', 'grn': 'green',
            'yl': 'yellow', 'yel': 'yellow',
            'gd': 'gold',
            'or': 'orange', 'org': 'orange',
            'vi': 'purple', 'vio': 'purple',
            'br': 'brown', 'brn': 'brown'
        });
        if (MAP[s] !== undefined) return MAP[s];
        const sortedKeys = _colorAliasKeys || (_colorAliasKeys = Object.keys(MAP).sort(function(a, b) { return b.length - a.length; }));
        for (let i = 0; i < sortedKeys.length; i++) {
            const k = sortedKeys[i];
            if (s.startsWith(k)) return MAP[k];
        }
        return s;
    }

    // ── 연타/더블탭 방지 ────────────────────────────────────────────────
    // 저장·등록 버튼을 빠르게 두 번 누르면 onclick 핸들러가 2회 실행돼 같은 값이
    // 중복 저장될 수 있다. guardClick(key, fn) 으로 감싸면 같은 key 의 작업이
    // 끝날 때까지 재실행을 무시한다. (Storage.add 레벨의 중복 방지와 2중 안전장치)
    //   예) onclick="UIUtils.guardClick('paint-insp-'+workId, () => Mod._save(workId), event)"
    const _guardBusyKeys = new Set();
    async function guardClick(key, fn, evtOrBtn, opts) {
        opts = opts || {};
        const k = String(key || '');
        if (!k || typeof fn !== 'function') {
            return (typeof fn === 'function') ? fn() : undefined;
        }
        if (_guardBusyKeys.has(k)) {
            if (!opts.silent) toast('처리 중입니다. 잠시만 기다려 주세요.', 'warning');
            return undefined;
        }
        _guardBusyKeys.add(k);
        let btn = null;
        if (evtOrBtn) {
            if (evtOrBtn.tagName) btn = evtOrBtn;
            else if (evtOrBtn.currentTarget && evtOrBtn.currentTarget.tagName) btn = evtOrBtn.currentTarget;
            else if (evtOrBtn.target && evtOrBtn.target.tagName) btn = evtOrBtn.target;
        }
        if (btn) {
            btn.disabled = true;
            btn.dataset._guardPrevOpacity = btn.style.opacity || '';
            btn.style.opacity = '0.6';
            btn.style.pointerEvents = 'none';
        }
        try {
            return await fn();
        } finally {
            _guardBusyKeys.delete(k);
            if (btn) {
                btn.disabled = false;
                btn.style.opacity = btn.dataset._guardPrevOpacity || '';
                btn.style.pointerEvents = '';
                delete btn.dataset._guardPrevOpacity;
            }
        }
    }

    // ── PDF 공통 뷰어 (PDF.js) ──────────────────────────────────────────
    // 안드로이드 크롬은 iframe/embed 안의 PDF를 표시하지 못하므로(빈 화면·다운로드),
    // PDF.js로 각 페이지를 canvas에 그려 태블릿에서도 같은 화면에서 보이게 한다.
    const PDFJS_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
    let _pdfJsPromise = null;

    function loadPdfJs() {
        if (window.pdfjsLib) {
            if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
                window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.min.js';
            }
            return Promise.resolve(window.pdfjsLib);
        }
        if (_pdfJsPromise) return _pdfJsPromise;
        _pdfJsPromise = new Promise(function (resolve, reject) {
            const script = document.createElement('script');
            script.src = PDFJS_BASE + 'pdf.min.js';
            script.async = true;
            script.onload = function () {
                if (!window.pdfjsLib) { reject(new Error('pdfjsLib not available')); return; }
                window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.min.js';
                resolve(window.pdfjsLib);
            };
            script.onerror = function () { reject(new Error('PDF.js 로드 실패')); };
            document.head.appendChild(script);
        }).catch(function (err) {
            _pdfJsPromise = null;
            throw err;
        });
        return _pdfJsPromise;
    }

    function isPdfFile(type, name) {
        return String(type || '').toLowerCase().includes('pdf') || /\.pdf$/i.test(String(name || ''));
    }

    async function _pdfBytes(src) {
        if (src instanceof Blob) return new Uint8Array(await src.arrayBuffer());
        const s = String(src || '');
        const m = /^data:[^,]*;base64,/i.exec(s);
        if (m) {
            const bin = atob(s.slice(m[0].length));
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return bytes;
        }
        const res = await fetch(s);
        if (!res.ok) throw new Error('파일을 불러오지 못했습니다 (' + res.status + ')');
        return new Uint8Array(await res.arrayBuffer());
    }

    function _injectPdfViewerStyles() {
        if (document.getElementById('_pdfViewerStyle')) return;
        const style = document.createElement('style');
        style.id = '_pdfViewerStyle';
        style.textContent = `
            .pdfv-overlay { position:fixed; inset:0; z-index:20000; display:flex; flex-direction:column; background:#2b2f36; }
            .pdfv-bar { display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding:8px 12px; background:#1a1f2b; color:#fff; flex-shrink:0; }
            .pdfv-title { flex:1 1 160px; min-width:0; font-size:13px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
            .pdfv-bar button, .pdfv-bar a { display:inline-flex; align-items:center; gap:3px; min-height:36px; padding:0 12px; border:0; border-radius:8px;
                background:#2d3561; color:#fff; font-size:13px; font-weight:600; cursor:pointer; text-decoration:none; white-space:nowrap; }
            .pdfv-bar button:hover, .pdfv-bar a:hover { background:#3d4d8a; }
            .pdfv-bar .pdfv-close { background:#b91c1c; }
            .pdfv-bar .material-symbols-outlined { font-size:18px; }
            .pdfv-zoom { min-width:52px; text-align:center; font-size:13px; font-weight:700; }
            .pdfv-pages { flex:1; overflow:auto; padding:16px 8px 40px; display:flex; flex-direction:column; align-items:flex-start; gap:14px; -webkit-overflow-scrolling:touch; }
            .pdfv-pages canvas { display:block; flex-shrink:0; margin:0 auto; background:#fff; box-shadow:0 2px 12px rgba(0,0,0,.45); max-width:none; }
            .pdfv-msg { margin:auto; padding:24px; max-width:420px; text-align:center; color:#e5e7eb; font-size:14px; line-height:1.6; }
            .pdfv-msg a { color:#93c5fd; font-weight:700; }
            @media print {
                body.pdfv-printing > *:not(.pdfv-overlay) { display:none !important; }
                body.pdfv-printing .pdfv-overlay { position:static; background:#fff; display:block; }
                body.pdfv-printing .pdfv-bar { display:none !important; }
                body.pdfv-printing .pdfv-pages { display:block; overflow:visible; padding:0; }
                body.pdfv-printing .pdfv-pages canvas { width:100% !important; height:auto !important; box-shadow:none; page-break-after:always; break-after:page; }
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * PDF를 화면 위 전체 창으로 연다.
     * @param {{src: string|Blob, title?: string, fileName?: string, autoPrint?: boolean}} options
     *   src: data URL / blob URL / 서버 URL / Blob
     */
    function openPdfViewer(options) {
        const opts = options || {};
        const src = opts.src;
        if (!src) { toast('PDF 파일이 없습니다.', 'warning'); return; }
        _injectPdfViewerStyles();

        const fileName = opts.fileName || 'document.pdf';
        const linkHref = typeof src === 'string' ? src : URL.createObjectURL(src);
        const overlay = document.createElement('div');
        overlay.className = 'pdfv-overlay';
        overlay.innerHTML = `
            <div class="pdfv-bar">
                <div class="pdfv-title">${_esc(opts.title || fileName)}</div>
                <span class="pdfv-zoom" data-role="pageinfo"></span>
                <button type="button" data-act="out" title="축소"><span class="material-symbols-outlined">zoom_out</span></button>
                <span class="pdfv-zoom" data-role="zoom">100%</span>
                <button type="button" data-act="in" title="확대"><span class="material-symbols-outlined">zoom_in</span></button>
                <button type="button" data-act="fit" title="화면 폭에 맞춤"><span class="material-symbols-outlined">fit_width</span>폭 맞춤</button>
                <button type="button" data-act="print" title="인쇄"><span class="material-symbols-outlined">print</span>인쇄</button>
                <a data-role="download" href="${_esc(linkHref)}" download="${_esc(fileName)}" title="다운로드"><span class="material-symbols-outlined">download</span>다운로드</a>
                <button type="button" class="pdfv-close" data-act="close" title="닫기"><span class="material-symbols-outlined">close</span>닫기</button>
            </div>
            <div class="pdfv-pages"><div class="pdfv-msg">PDF를 불러오는 중...</div></div>`;
        document.body.appendChild(overlay);

        const pagesEl = overlay.querySelector('.pdfv-pages');
        const zoomEl = overlay.querySelector('[data-role="zoom"]');
        const pageInfoEl = overlay.querySelector('[data-role="pageinfo"]');
        let pdf = null;
        let zoom = 1;
        let renderSeq = 0;
        let closed = false;
        let rerenderTimer = 0;

        function close() {
            if (closed) return;
            closed = true;
            renderSeq++;
            document.removeEventListener('keydown', onKey, true);
            window.removeEventListener('afterprint', afterPrint);
            document.body.classList.remove('pdfv-printing');
            overlay.remove();
            if (pdf) { try { pdf.destroy(); } catch (e) {} }
            if (linkHref !== src) URL.revokeObjectURL(linkHref);
        }

        function onKey(e) {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        }

        function afterPrint() {
            document.body.classList.remove('pdfv-printing');
        }

        function print() {
            if (!pdf) return;
            document.body.classList.add('pdfv-printing');
            window.print();
            setTimeout(afterPrint, 1000);
        }

        function updatePageInfo() {
            if (!pdf) return;
            const canvases = pagesEl.querySelectorAll('canvas');
            const top = pagesEl.scrollTop + pagesEl.clientHeight / 3;
            let current = 1;
            canvases.forEach(function (c, i) { if (c.offsetTop <= top) current = i + 1; });
            pageInfoEl.textContent = current + ' / ' + pdf.numPages;
        }

        async function renderAll() {
            const seq = ++renderSeq;
            zoomEl.textContent = Math.round(zoom * 100) + '%';
            const availW = Math.max(200, pagesEl.clientWidth - 16);
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const frag = document.createDocumentFragment();
            const canvases = [];
            for (let n = 1; n <= pdf.numPages; n++) {
                const c = document.createElement('canvas');
                frag.appendChild(c);
                canvases.push(c);
            }
            const prevRatio = pagesEl.scrollHeight ? pagesEl.scrollTop / pagesEl.scrollHeight : 0;
            for (let n = 1; n <= pdf.numPages; n++) {
                const page = await pdf.getPage(n);
                if (seq !== renderSeq) return;
                const base = page.getViewport({ scale: 1 });
                const cssScale = (availW / base.width) * zoom;
                const viewport = page.getViewport({ scale: cssScale * dpr });
                const c = canvases[n - 1];
                c.width = Math.floor(viewport.width);
                c.height = Math.floor(viewport.height);
                c.style.width = Math.floor(viewport.width / dpr) + 'px';
                c.style.height = Math.floor(viewport.height / dpr) + 'px';
                await page.render({ canvasContext: c.getContext('2d'), viewport: viewport }).promise;
                if (seq !== renderSeq) return;
                if (n === 1) {
                    pagesEl.innerHTML = '';
                    pagesEl.appendChild(frag);
                    pagesEl.scrollTop = prevRatio * pagesEl.scrollHeight;
                }
            }
            updatePageInfo();
        }

        function setZoom(next) {
            zoom = Math.max(0.5, Math.min(4, Math.round(next * 100) / 100));
            zoomEl.textContent = Math.round(zoom * 100) + '%';
            clearTimeout(rerenderTimer);
            rerenderTimer = setTimeout(function () { if (pdf) renderAll(); }, 150);
        }

        overlay.querySelector('.pdfv-bar').addEventListener('click', function (e) {
            const btn = e.target.closest('[data-act]');
            if (!btn) return;
            const act = btn.dataset.act;
            if (act === 'close') close();
            else if (act === 'in') setZoom(zoom + 0.25);
            else if (act === 'out') setZoom(zoom - 0.25);
            else if (act === 'fit') setZoom(1);
            else if (act === 'print') print();
        });
        pagesEl.addEventListener('scroll', updatePageInfo, { passive: true });
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('afterprint', afterPrint);

        (async function () {
            try {
                const lib = await loadPdfJs();
                const bytes = await _pdfBytes(src);
                if (closed) return;
                pdf = await lib.getDocument({ data: bytes }).promise;
                if (closed) { pdf.destroy(); return; }
                await renderAll();
                if (opts.autoPrint && !closed) setTimeout(print, 300);
            } catch (err) {
                console.error('[PDF Viewer]', err);
                if (closed) return;
                pagesEl.innerHTML = `<div class="pdfv-msg">PDF를 표시하지 못했습니다.<br>
                    <small>${_esc(err && err.message || err)}</small><br><br>
                    <a href="${_esc(linkHref)}" target="_blank" rel="noopener">새 탭에서 열기</a> ·
                    <a href="${_esc(linkHref)}" download="${_esc(fileName)}">다운로드</a></div>`;
            }
        })();

        return { close: close };
    }

    /** 불량 입력 칸의 이름 아래에 붙이는 설명 한 줄. 길면 …으로 줄이고 전체는 마우스를 올리면 보인다.
        설명이 없어도 빈 줄을 둬서 옆 칸과 입력란 높이가 맞게 한다. */
    function defectDescLine(defect) {
        const text = String((defect && defect.description) || '').replace(/\s+/g, ' ').trim()
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        return `<div title="${text}" style="font-size:0.68rem;font-weight:400;line-height:1.3;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;">${text || '&nbsp;'}</div>`;
    }

    // ── Public API ───────────────────────────────────────────────────────
    return {
        guardClick,
        defectDescLine,
        today,
        now,
        monthAgo,
        daysAgo,
        formatNumber,
        normCarModel,
        sameCarModel,
        toInputNumber,
        sanitizeNumberInputs,
        toast,
        openModal,
        closeModal,
        closeAllModals,
        showModal,
        openChildModal,
        closeChildModal,
        showChildModal,
        isPrimaryModalOpen,
        isChildModalOpen,
        confirm,
        badge,
        itemTypeBadge,
        carModelLabel,
        isAsCarModel,
        sortCarModels,
        masterCarModelSet,
        filterKnownCarModels,
        renderPagination,
        makeDraggableModal,
        normalizeColorAlias,
        loadPdfJs,
        isPdfFile,
        openPdfViewer
    };
})();


/* =========================================================
   ProdAppleMenu — Apple-style card tab menu (global)
   card()  : 개별 카드 버튼 HTML
   strip() : 가로 배열 컨테이너 HTML
   hero()  : 제목+설명+카드 탭 전체 블록 HTML
   ========================================================= */
const ProdAppleMenu = (function() {
    function card({ label, icon, subtitle, active, onClick, accent, tabKey }) {
        subtitle = subtitle || '';
        active = active || false;
        onClick = onClick || '';
        accent = accent || '#2563eb';
        tabKey = tabKey || '';
        return '<button type="button"' +
            ' class="mes-apple-menu-card' + (active ? ' active' : '') + '"' +
            ' style="--menu-accent:' + accent + ';"' +
            (tabKey ? ' data-tab="' + tabKey + '"' : '') +
            (onClick ? ' onclick="' + onClick.replace(/"/g, '&quot;') + '"' : '') +
            '>' +
            '<span class="mes-apple-menu-card-icon">' +
            '<span class="material-symbols-outlined">' + icon + '</span>' +
            '</span>' +
            '<span class="mes-apple-menu-card-body">' +
            '<span class="mes-apple-menu-card-title">' + label + '</span>' +
            (subtitle ? '<span class="mes-apple-menu-card-subtitle">' + subtitle + '</span>' : '') +
            '</span>' +
            '</button>';
    }
    function strip(items) {
        return '<div class="mes-apple-menu-strip">' + items.map(function(i) { return card(i); }).join('') + '</div>';
    }
    function hero(title, desc, items) {
        return '<div class="mes-apple-menu-hero">' +
            '<div class="mes-apple-menu-head">' +
            '<h3>' + title + '</h3>' +
            (desc ? '<p>' + desc + '</p>' : '') +
            '</div>' +
            strip(items) +
            '</div>';
    }
    return { card: card, strip: strip, hero: hero };
})();
