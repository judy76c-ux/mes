/**
 * 현황 모니터 슬라이드 구성 화면
 * 대시보드의 현황 모니터 메뉴는 이 화면으로 진입하고,
 * 저장된 구성은 별도의 슬라이드 실행 화면에서 송출한다.
 */
const StatusMonitorConfigModule = (function() {
    const KEY = 'mes_status_monitor_slide_config_v1';
    const CONFIGS_KEY = 'mes_status_monitor_slide_configs_v2';
    const ACTIVE_KEY = 'mes_status_monitor_active_config_v1';
    const PAGE_OPTIONS = [
        { id:'dashboard', label:'대시보드', icon:'dashboard', desc:'생산·품질·재고 종합 현황' },
        { id:'cp-status', label:'관리계획서 현황', icon:'fact_check', desc:'관리계획서·공정별 표준', group:'prod-standards', route:'prod-standards', docType:'cp-status' },
        { id:'film-thickness', label:'도막두께 기준서', icon:'layers', desc:'하도·상도 스프레이 및 검사 기준', group:'prod-standards', route:'prod-standards', docType:'film-thickness' },
        { id:'color-gloss', label:'색차·광택 기준서', icon:'palette', desc:'색차·광택 판정 기준과 측정 방법', group:'prod-standards', route:'prod-standards', docType:'color-gloss' },
        { id:'filter-mesh', label:'여과망 기준서', icon:'filter_alt', desc:'도료 여과망 사양과 교체 주기', group:'prod-standards', route:'prod-standards', docType:'filter-mesh' },
        { id:'paint-tds', label:'도장 사양서(TDS)', icon:'description', desc:'도료사 배포 TDS와 적용 사양', group:'prod-standards', route:'prod-standards', docType:'paint-tds' },
        { id:'process-flow-chart', label:'공정 흐름도', icon:'account_tree', desc:'제품별 공정 흐름과 주요 관리점', group:'prod-standards', route:'prod-standards', docType:'process-flow-chart' },
        { id:'pfmea', label:'PFMEA', icon:'report_problem', desc:'공정별 잠재 불량과 관리·개선조치', group:'prod-standards', route:'prod-standards', docType:'pfmea' },
        { id:'mixing', label:'배합 기준서', icon:'science', desc:'제품별 도료 배합 기준과 적용 조건', group:'prod-standards', route:'prod-standards', docType:'mixing' },
        { id:'paint-usage', label:'사용량 기준표', icon:'straighten', desc:'제품별 도료 사용량 기준표', group:'prod-standards', route:'prod-standards', docType:'paint-usage' },
        { id:'work-standard', label:'작업 표준서', icon:'assignment', desc:'작업 절차·조건·안전 기준' },
        { id:'inj-incoming-std', label:'사출 수입검사 기준서', icon:'fact_check', desc:'사출 소재 검사 기준' },
        { id:'paint-incoming-std', label:'도료 수입검사 기준서', icon:'format_paint', desc:'도료 입고 검사 기준' },
        { id:'drying-std', label:'건조·셋팅룸 기준서', icon:'thermostat', desc:'온도·시간 기준' },
        { id:'robot-pg-std', label:'로봇 프로그램 기준서', icon:'smart_toy', desc:'로봇 프로그램 기준' },
        { id:'safety-standard', label:'안전 관리 기준서', icon:'health_and_safety', desc:'안전 관리 기준' }
    ];

    let _items = [];
    let _interval = 10;
    let _name = '현장 기본 모니터';
    let _configs = [];
    let _activeId = '';
    let _catalogOptions = [];
    let _libraryOptions = [];
    const _dashboardOptions = (typeof DashboardModule !== 'undefined' && DashboardModule.getMonitorSlides ? DashboardModule.getMonitorSlides() : []).map(function(slide) {
        return { id:'dashboard:' + slide.id, label:slide.label, icon:'monitor_heart', desc:'대시보드 현황 화면', group:'dashboard', route:'dashboard', dashboardSlide:slide.id };
    });

    function _allOptions() { return PAGE_OPTIONS.concat(_dashboardOptions, _catalogOptions, _libraryOptions); }

    function _esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, function(ch) {
            return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]);
        });
    }

    function _read() {
        try {
            const stored = JSON.parse(localStorage.getItem(CONFIGS_KEY) || 'null');
            if (Array.isArray(stored) && stored.length) {
                _configs = stored;
            } else {
                const legacy = JSON.parse(localStorage.getItem(KEY) || 'null');
                _configs = legacy ? [{ id:'legacy-default', name:legacy.name || '현장 기본 모니터', interval:legacy.interval || 10, items:legacy.items || [] }] : [];
                if (_configs.length) localStorage.setItem(CONFIGS_KEY, JSON.stringify(_configs));
            }
            _activeId = localStorage.getItem(ACTIVE_KEY) || (_configs[0] && _configs[0].id) || '';
            const active = _configs.find(config => config.id === _activeId) || _configs[0];
            if (active) { _activeId = active.id; _name = active.name || _name; _interval = Math.max(3, Number(active.interval) || 10); _items = Array.isArray(active.items) ? active.items.map(item => ({...item})) : []; }
        } catch (e) {
            _configs = []; _items = [];
        }
    }

    function _newId() { return 'smc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7); }

    function _renderSavedConfigs() {
        const el = document.getElementById('smcSaved');
        if (!el) return;
        el.innerHTML = _configs.length ? _configs.map(function(config) {
            const active = config.id === _activeId;
            const preview = active ? `<div class="smc-saved-preview">${(config.items || []).length ? config.items.map(function(item, index) { return `<div class="smc-saved-preview-item"><span>${index + 1}</span><strong>${_esc(_itemDisplay(item).label)}</strong><small>${Number(item.seconds) || Number(config.interval) || 10}초</small></div>`; }).join('') : '<span class="smc-saved-preview-empty">저장된 슬라이드가 없습니다.</span>'}</div>` : '';
            return `<div class="smc-saved-entry"><div class="smc-saved-row${active ? ' is-active' : ''}">
                <button type="button" class="smc-saved-load" data-load-config="${_esc(config.id)}"><span class="material-symbols-outlined">${active ? 'radio_button_checked' : 'radio_button_unchecked'}</span><span><strong>${_esc(config.name)}</strong><small>${(config.items || []).length}개 화면 · 기본 ${Number(config.interval) || 10}초</small></span></button>
                <button type="button" class="btn btn-primary btn-sm smc-saved-run" data-run-config="${_esc(config.id)}"><span class="material-symbols-outlined">play_arrow</span> 슬라이드 실행</button>
                <button type="button" class="btn btn-outline btn-sm" data-delete-config="${_esc(config.id)}" title="구성 삭제"><span class="material-symbols-outlined">delete</span></button>
            </div>${preview}</div>`;
        }).join('') : '<div class="smc-empty">저장된 구성이 없습니다. 현재 설정을 저장해 주세요.</div>';
    }

    function _loadConfig(id) {
        const config = _configs.find(item => item.id === id); if (!config) return;
        _activeId = config.id; _name = config.name || '현장 기본 모니터'; _interval = Math.max(3, Number(config.interval) || 10);
        _items = Array.isArray(config.items) ? config.items.map(item => ({...item})) : [];
        localStorage.setItem(ACTIVE_KEY, _activeId); _render(document.getElementById('contentArea'));
    }

    function _newConfig() {
        _activeId = ''; _name = '새 현황 모니터'; _interval = 10; _items = [];
        _render(document.getElementById('contentArea'));
    }

    function _option(pageId) { return pageId ? _allOptions().find(page => (page.pageId || page.id) === pageId) : null; }

    function _itemDisplay(item) {
        const page = _option(item.pageId) || (item.url && _libraryOptions.find(option => option.url === item.url));
        const isPdf = item.kind === 'pdf' || (page && page.kind === 'pdf') || !!item.url;
        let fileName = '';
        if (isPdf && item.url) {
            try { fileName = decodeURIComponent(item.url.split(/[?#]/)[0].split('/').pop()); } catch (e) { /* Keep the stored name. */ }
        }
        return {
            label: (page && page.label) || item.label || fileName || item.pageId || '이름 없는 문서',
            icon: isPdf ? 'picture_as_pdf' : ((page && page.icon) || 'description'),
            desc: isPdf ? (((page && page.folderName) || item.folderName || '문서 자료함') + ' · PDF') : ((page && page.desc) || '')
        };
    }

    function _renderSelected() {
        const el = document.getElementById('smcSelected');
        if (!el) return;
        if (!_items.length) {
            el.innerHTML = '<div class="smc-empty">오른쪽 문서 목록에서 화면에 표시할 페이지를 추가하세요.</div>';
            return;
        }
        el.innerHTML = _items.map(function(item, index) {
            const page = _itemDisplay(item);
            return `<div class="smc-slide-row" data-index="${index}">
                <div class="smc-order">${index + 1}</div>
                <span class="material-symbols-outlined smc-row-icon">${page.icon}</span>
                <div class="smc-row-info"><strong>${_esc(page.label)}</strong><small>${_esc(page.desc)}</small></div>
                <label class="smc-seconds">전환 <input type="number" min="3" max="3600" value="${Number(item.seconds) || _interval}" data-action="seconds" data-index="${index}"> 초</label>
                <button class="btn btn-outline btn-sm" type="button" data-action="up" data-index="${index}" title="위로">▲</button>
                <button class="btn btn-outline btn-sm" type="button" data-action="down" data-index="${index}" title="아래로">▼</button>
                <button class="btn btn-outline btn-sm" type="button" data-action="remove" data-index="${index}" title="삭제"><span class="material-symbols-outlined">close</span></button>
            </div>`;
        }).join('');
    }

    function _renderOptions() {
        const el = document.getElementById('smcOptions');
        if (!el) return;
        const openFolders = new Set(Array.from(el.querySelectorAll('[data-group-children^="library:"]:not(.is-collapsed)')).map(group => group.dataset.groupChildren));
        const dashboardExpanded = !!el.querySelector('[data-group-children="dashboard"]:not(.is-collapsed)');
        const selected = new Set(_items.map(item => item.pageId));
        const renderOption = function(page) {
            const pageId = page.pageId || page.id;
            const active = selected.has(pageId);
            return `<button class="smc-option${active ? ' is-selected' : ''}" type="button" data-page-id="${_esc(pageId)}" data-page-label="${_esc(page.label)}" data-page-kind="${_esc(page.kind || '')}" data-page-url="${_esc(page.url || '')}" data-page-route="${_esc(page.route || pageId)}" data-page-doctype="${_esc(page.docType || page.linkTarget || '')}" data-page-slide="${_esc(page.dashboardSlide || '')}">
                <span class="material-symbols-outlined">${page.icon}</span><span><strong>${_esc(page.label)}</strong><small>${_esc(page.desc)}</small></span>
                <span class="material-symbols-outlined smc-option-check">add_circle</span>
            </button>`;
        };
        const allOptions = _allOptions();
        const dashboardChildren = allOptions.filter(page => page.group === 'dashboard');
        const standardChildren = allOptions.filter(page => page.group === 'prod-standards');
        const otherPages = allOptions.filter(page => page.id !== 'dashboard' && page.group !== 'dashboard' && page.group !== 'prod-standards' && page.group !== 'document-library');
        const libraryPages = allOptions.filter(page => page.group === 'document-library');
        const folders = new Map();
        libraryPages.forEach(function(page) {
            const key = 'library:' + (page.folderId || page.folderName || 'unknown');
            if (!folders.has(key)) folders.set(key, { name:page.folderName || '자료함', pages:[] });
            folders.get(key).pages.push(page);
        });
        el.innerHTML = `<div class="smc-option-group">
                <button class="smc-group-toggle" type="button" data-group-toggle="dashboard" aria-expanded="${dashboardExpanded}">
                    <span class="material-symbols-outlined">dashboard</span><span><strong>대시보드</strong><small>현황 화면 ${dashboardChildren.length}개</small></span><span class="material-symbols-outlined smc-group-arrow">${dashboardExpanded ? 'expand_more' : 'chevron_right'}</span>
                </button><div class="smc-group-children${dashboardExpanded ? '' : ' is-collapsed'}" data-group-children="dashboard">${dashboardChildren.map(renderOption).join('')}</div>
            </div><div class="smc-option-group">
                <button class="smc-group-toggle" type="button" data-group-toggle="prod-standards">
                    <span class="material-symbols-outlined">rule</span><span><strong>제조 관리 표준</strong><small>세부 기준서 ${standardChildren.length}개</small></span><span class="material-symbols-outlined smc-group-arrow">chevron_right</span>
                </button><div class="smc-group-children is-collapsed" data-group-children="prod-standards">${standardChildren.map(renderOption).join('')}</div>
            </div>
            ${libraryPages.length ? `<div class="smc-option-group smc-option-group-library"><div class="smc-group-caption">문서 자료함 PDF</div>${Array.from(folders, function([key, folder]) {
                const expanded = openFolders.has(key);
                return `<div class="smc-option-group"><button class="smc-group-toggle" type="button" data-group-toggle="${_esc(key)}" aria-expanded="${expanded}">
                    <span class="material-symbols-outlined">folder</span><span><strong>${_esc(folder.name)}</strong><small>PDF ${folder.pages.length}개</small></span><span class="material-symbols-outlined smc-group-arrow">${expanded ? 'expand_more' : 'chevron_right'}</span>
                </button><div class="smc-group-children${expanded ? '' : ' is-collapsed'}" data-group-children="${_esc(key)}">${folder.pages.map(renderOption).join('')}</div></div>`;
            }).join('')}</div>` : ''}
            <div class="smc-option-group smc-option-group-other"><div class="smc-group-caption">현황·기타 표준서</div>${otherPages.map(renderOption).join('')}</div>`;
        el.querySelectorAll('[data-group-toggle]').forEach(function(button) {
            button.addEventListener('click', function() {
                const children = Array.from(el.querySelectorAll('[data-group-children]')).find(group => group.dataset.groupChildren === button.dataset.groupToggle);
                const arrow = button.querySelector('.smc-group-arrow');
                const collapsed = children && children.classList.toggle('is-collapsed');
                button.setAttribute('aria-expanded', String(!collapsed));
                if (arrow) arrow.textContent = collapsed ? 'chevron_right' : 'expand_more';
            });
        });
        el.querySelectorAll('[data-page-id]').forEach(function(button) {
            button.addEventListener('click', function(event) {
                event.preventDefault();
                event.stopPropagation();
                toggleItem(button.dataset.pageId, {
                    label: button.dataset.pageLabel,
                    kind: button.dataset.pageKind,
                    url: button.dataset.pageUrl,
                    route: button.dataset.pageRoute,
                    docType: button.dataset.pageDoctype,
                    dashboardSlide: button.dataset.pageSlide
                });
            });
        });
    }

    function _updateCount() {
        const count = document.getElementById('smcCount');
        if (count) count.textContent = _items.length + '개 화면';
    }

    function toggleItem(pageId, fallback) {
        const option = _option(pageId) || (fallback ? {
            id: pageId, label: fallback.label || pageId, icon: fallback.icon || 'description',
            desc: fallback.desc || '문서 자료함 PDF', kind: fallback.kind || '', url: fallback.url || '',
            route: fallback.route || pageId, docType: fallback.docType || '', dashboardSlide: fallback.dashboardSlide || ''
        } : null);
        if (!option) { UIUtils.toast('선택한 문서를 불러오지 못했습니다.', 'warning'); return; }
        _items.push({ pageId, label: option.label, seconds: _interval, route: option.route || pageId, docType: option.docType || option.linkTarget || '', dashboardSlide: option.dashboardSlide || '', kind: option.kind || '', url: option.url || '' });
        _renderSelected(); _renderOptions(); _updateCount();
    }

    function _render(container) {
        container.innerHTML = `<div class="smc-page fade-in-up">
            <div class="page-header smc-header"><div><h3 style="margin:0;">현황 모니터 슬라이드 구성</h3><p class="page-description">현장 모니터에 순서대로 표시할 기준서·표준서 페이지를 선택하세요.</p></div>
                <div class="page-actions"><button class="btn btn-primary" type="button" id="smcRun"><span class="material-symbols-outlined">play_arrow</span> 슬라이드 실행</button></div>
            </div>
            <div class="card smc-settings"><div class="card-body"><label class="form-group"><span class="form-label">구성 이름</span><input class="form-input" id="smcName" value="${_esc(_name)}" maxlength="60"></label><label class="form-group"><span class="form-label">기본 전환 시간</span><input class="form-input" id="smcInterval" type="number" min="3" max="3600" value="${_interval}"></label><button class="btn btn-outline" type="button" id="smcSave"><span class="material-symbols-outlined">save</span> 구성 저장</button><button class="btn btn-outline" type="button" id="smcNew"><span class="material-symbols-outlined">add</span> 새 구성</button></div></div>
            <section class="card smc-saved-card"><div class="card-header"><h4>저장된 구성</h4><span style="font-size:.75rem;color:var(--text-muted);">여러 개를 저장해 선택해서 사용</span></div><div class="card-body" id="smcSaved"></div></section>
            <div class="smc-layout"><section class="card"><div class="card-header"><h4>슬라이드 순서</h4><span class="smc-count" id="smcCount"></span></div><div class="card-body" id="smcSelected"></div></section>
                <section class="card"><div class="card-header"><h4>내부 기준서·표준서 선택</h4><span style="font-size:.75rem;color:var(--text-muted);">클릭하여 추가</span></div><div class="card-body smc-options" id="smcOptions"></div></section></div>
        </div>`;
        _renderSavedConfigs(); _renderSelected(); _renderOptions();
        if (Router.ensureLazyLoaded) {
            Router.ensureLazyLoaded('prod-standards').then(function() {
                if (typeof ProdStandardsModule !== 'undefined' && typeof ProdStandardsModule.getProcessStandardCatalog === 'function') {
                    _catalogOptions = ProdStandardsModule.getProcessStandardCatalog().map(function(item) {
                        return { ...item, pageId:'catalog:' + item.id, group:'prod-standards' };
                    });
                    _renderOptions(); _renderSelected();
                }
                if (typeof DocumentLibraryModule !== 'undefined' && DocumentLibraryModule.getFiles) {
                    return DocumentLibraryModule.getFiles();
                }
                return [];
            }).then(function(files) {
                _libraryOptions = (files || []).map(function(file) {
                    return { pageId:'library:' + file.id, label:file.name, icon:'picture_as_pdf', desc:'PDF', folderId:file.folderId, folderName:file.folderName || '자료함', group:'document-library', kind:'pdf', url:file.url };
                });
                _renderOptions(); _renderSelected(); _renderSavedConfigs();
            }).catch(function() {});
        }
        _updateCount();
        document.getElementById('smcSelected').addEventListener('click', function(event) {
            const button = event.target.closest('[data-action]'); if (!button) return;
            const index = Number(button.dataset.index); const action = button.dataset.action;
            if (action === 'remove') _items.splice(index, 1);
            if (action === 'up' && index > 0) [_items[index - 1], _items[index]] = [_items[index], _items[index - 1]];
            if (action === 'down' && index < _items.length - 1) [_items[index + 1], _items[index]] = [_items[index], _items[index + 1]];
            _renderSelected(); _renderOptions(); _updateCount();
        });
        document.getElementById('smcSelected').addEventListener('change', function(event) {
            if (event.target.dataset.action === 'seconds') _items[Number(event.target.dataset.index)].seconds = Math.max(3, Number(event.target.value) || _interval);
        });
        document.getElementById('smcSave').addEventListener('click', function() { save(false); });
        document.getElementById('smcNew').addEventListener('click', _newConfig);
        document.getElementById('smcSaved').addEventListener('click', function(event) {
            const load = event.target.closest('[data-load-config]');
            if (load) { _loadConfig(load.dataset.loadConfig); return; }
            const run = event.target.closest('[data-run-config]');
            if (run) {
                const config = _configs.find(item => item.id === run.dataset.runConfig);
                if (!config || !(config.items || []).length) { UIUtils.toast('슬라이드 항목이 없는 구성입니다.', 'warning'); return; }
                _activeId = config.id;
                localStorage.setItem(ACTIVE_KEY, _activeId);
                Router.navigate('status-monitor');
                return;
            }
            const remove = event.target.closest('[data-delete-config]');
            if (!remove) return;
            const id = remove.dataset.deleteConfig;
            _configs = _configs.filter(config => config.id !== id);
            if (_activeId === id) { _activeId = _configs[0]?.id || ''; if (_activeId) { const next = _configs[0]; _name = next.name; _interval = Number(next.interval) || 10; _items = (next.items || []).map(item => ({...item})); } else { _name = '새 현황 모니터'; _interval = 10; _items = []; } }
            localStorage.setItem(CONFIGS_KEY, JSON.stringify(_configs)); localStorage.setItem(ACTIVE_KEY, _activeId); _render(document.getElementById('contentArea'));
            UIUtils.toast('구성을 삭제했습니다.', 'success');
        });
        document.getElementById('smcRun').addEventListener('click', function() { save(true); });
    }

    function save(runAfter) {
        _name = (document.getElementById('smcName')?.value || '현장 기본 모니터').trim() || '현장 기본 모니터';
        _interval = Math.max(3, Number(document.getElementById('smcInterval')?.value) || 10);
        if (!_items.length) { UIUtils.toast('슬라이드로 표시할 페이지를 하나 이상 선택하세요.', 'warning'); return; }
        _items.forEach(item => { item.seconds = Math.max(3, Number(item.seconds) || _interval); });
        const saved = { id:_activeId || _newId(), name:_name, interval:_interval, items:_items.map(item => ({...item})) };
        const existing = _configs.findIndex(config => config.id === saved.id);
        if (existing >= 0) _configs[existing] = saved; else _configs.push(saved);
        _activeId = saved.id;
        localStorage.setItem(CONFIGS_KEY, JSON.stringify(_configs));
        localStorage.setItem(ACTIVE_KEY, _activeId);
        UIUtils.toast(existing >= 0 ? '현황 모니터 구성을 수정했습니다.' : '새 현황 모니터 구성을 저장했습니다.', 'success');
        if (runAfter) Router.navigate('status-monitor');
    }

    function render(container) { _read(); _render(container); }
    return { render, toggleItem, getConfig: function() { _read(); return { name:_name, interval:_interval, items:_items.slice() }; } };
})();
