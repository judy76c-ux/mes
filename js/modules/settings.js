/**
 * 관리/설정 모듈
 * 제품 마스터, 불량 유형, 시스템 설정, 데이터 백업/복원
 */

const SettingsModule = (function() {
    const PRODUCTS_STORE = DB.STORES.PRODUCTS;
    const DEFECTS_STORE = DB.STORES.DEFECT_TYPES;

    /** 불량 유형 마스터 쓰기 — Storage 가드 통과용 (관리/설정 전용) */
    async function _mutateDefectTypes(fn) {
        return Storage.runWithDefectTypesWrite(fn);
    }

    const PAINT_STORE = DB.STORES.PAINT_MATERIALS;
    const INSPECTORS_STORE = DB.STORES.INSPECTORS;
    const OPERATORS_STORE = DB.STORES.OPERATORS;

    const SETTINGS_TAB_KEY = 'mes_settings_tab';
    const DOCUMENT_DESIGN_KEY = 'mes_document_designs_v1';
    const API_BASE_CONFIG_KEY = 'mes_api_base';
    const API_BASE_LS_KEY = '__mes_api_base__';
    let currentTab = (() => {
        try { return sessionStorage.getItem(SETTINGS_TAB_KEY) || 'products'; } catch(e) { return 'products'; }
    })();
    let _pendingExternalProductPrefill = null;
    let _pendingPhoto = null; // 모달 사진 임시 보관
    let _pendingSeal = null;  // 모달 서명/날인 임시 보관
    // 제품 목록은 제품 수정/삭제 후 전체 탭을 다시 그린다. DOM만 읽어
    // 필터를 복원하면 모달 전환 시 선택값이 사라질 수 있으므로 모듈 상태에도 보관한다.
    let _productFilters = { carModel: '', customer: '' };

    // ── 제조 공정 타입 관리 ──────────────────────────────────────────
    const DEFAULT_PROCESS_TYPES = ['사출', '도장-A', '도장-B', '레이저', '인쇄', '외관 검사', '외관+각인 검사'];
    let _processTypes = [...DEFAULT_PROCESS_TYPES];
    const PROCESS_CONFIG_KEY = 'processTypes';
    // CP 공정 흐름 화면 등 다른 모듈은 '도장(A)'/'도장(B)' 표기를 쓰는데,
    // 제품 마스터의 process1~4 값은 항상 '도장-A'/'도장-B'여야 드롭다운/뱃지가 정상 표시된다.
    const PROCESS_ALIAS_MAP = { '도장(A)': '도장-A', '도장(B)': '도장-B' };
    const _normalizeProcessAlias = val => PROCESS_ALIAS_MAP[val] || val;

    // ── 세부 공정 관리 ───────────────────────────────────────────────
    const SUB_PROCESS_CONFIG_KEY = 'subProcessTypes';
    // CP 관리계획서 공정 명칭과 일치하는 기본 세부 공정
    const DEFAULT_SUB_PROCESS_TYPES = {
        '사출':           ['재료 투입', '사출 성형', '냉각', '취출', '게이트 처리', '외관 검사'],
        '도장-A':         ['로딩', '세척', '제전', '배합', '하도 공급', '상도 공급', '하도 스프레이', '상도 스프레이', '건조', '언로딩', '외관 검사', '포장'],
        '도장-B':         ['로딩', '세척', '제전', '배합', '하도 공급', '상도 공급', '하도 스프레이', '상도 스프레이', '건조', '언로딩', '외관 검사', '포장'],
        '레이저':         ['레이져', '공정 검사'],
        '인쇄':           ['로딩', '인쇄', '건조', '검사', '언로딩'],
        '외관 검사':      ['외관 검사', '합부 판정'],
        '외관+각인 검사': ['외관 검사', '각인 검사', '합부 판정'],
        '조립압착':       ['부품 준비', '조립', '압착', '검사'],
    };
    let _subProcessTypes = {};          // { mainProcess: [subProc, ...] }
    let _selectedMainForSub = '';       // 현재 선택된 주공정 (세부 공정 패널)


    async function render(container) {
        if (currentTab === 'documentDesign') currentTab = 'products';
        await _loadProcessTypes();
        container.innerHTML = `
            <div class="fade-in-up">
                <div class="mes-apple-menu-hero">${ProdAppleMenu.strip([
                        { label: '제품 정보',   icon: 'category',              subtitle: '제품 마스터',    active: currentTab === 'products',     onClick: "SettingsModule.switchTab('products')",     tabKey: 'products',     accent: '#2563eb' },
                        { label: '불량 유형',   icon: 'report_problem',        subtitle: '불량 코드',      active: currentTab === 'defects',      onClick: "SettingsModule.switchTab('defects')",      tabKey: 'defects',      accent: '#ef4444' },
                        { label: '도료 관리',   icon: 'palette',               subtitle: '도료 마스터',    active: currentTab === 'paint',        onClick: "SettingsModule.switchTab('paint')",        tabKey: 'paint',        accent: '#059669' },
                        { label: '사출자재',    icon: 'inventory_2',           subtitle: '사출 자재 목록', active: currentTab === 'injectMat',    onClick: "SettingsModule.switchTab('injectMat')",    tabKey: 'injectMat',    accent: '#6366f1' },
                        { label: '원재료',      icon: 'science',               subtitle: '원재료 관리',    active: currentTab === 'rawMaterials', onClick: "SettingsModule.switchTab('rawMaterials')", tabKey: 'rawMaterials', accent: '#8b5cf6' },
                        { label: '공정 관리',   icon: 'settings_applications', subtitle: '공정 유형',      active: currentTab === 'process',      onClick: "SettingsModule.switchTab('process')",      tabKey: 'process',      accent: '#0891b2' },
                        { label: '백업/복원',   icon: 'backup',                subtitle: 'DB 백업',        active: currentTab === 'backup',       onClick: "SettingsModule.switchTab('backup')",       tabKey: 'backup',       accent: '#64748b' },
                        { label: '시스템',      icon: 'settings',              subtitle: '알림/권한',      active: currentTab === 'system',       onClick: "SettingsModule.switchTab('system')",       tabKey: 'system',       accent: '#475569' },
                        { label: '사용자 관리', icon: 'manage_accounts',       subtitle: '계정 관리',      active: currentTab === 'users',        onClick: "SettingsModule.switchTab('users')",        tabKey: 'users',        accent: '#7c3aed' }
                    ])}</div>

                <!-- 탭 콘텐츠 -->
                <div id="settingsContent"></div>
            </div>
        `;

        renderTabContent();
        if (_pendingExternalProductPrefill) {
            const pending = _pendingExternalProductPrefill;
            _pendingExternalProductPrefill = null;
            setTimeout(() => openAddProductModal(pending), 0);
        }
    }

    function switchTab(tab) {
        if (tab === 'documentDesign') tab = 'products';
        currentTab = tab;
        try { sessionStorage.setItem(SETTINGS_TAB_KEY, tab); } catch(e) {}
        const container = document.getElementById('contentArea');
        render(container);
    }

    // 다른 업무 화면에서 제품 기본정보 누락을 발견했을 때 제품 추가 화면으로 연결한다.
    // Router의 설정 권한 확인을 거친 뒤 render()에서 제품 추가 모달을 연다.
    function openProductMasterAdd(prefill = {}) {
        currentTab = 'products';
        try { sessionStorage.setItem(SETTINGS_TAB_KEY, 'products'); } catch(e) {}
        _pendingExternalProductPrefill = {
            carModel: String(prefill.carModel || '').trim(),
            partName: String(prefill.partName || '').trim(),
            color: String(prefill.color || '').trim()
        };
        Router.navigate('settings');
    }

    // 필터 값 저장: 탭 재렌더링 전에 현재 필터 값을 읽어 둠
    function _saveFilters(ids) {
        const saved = {};
        ids.forEach(id => {
            const el = document.getElementById(id);
            if (el) saved[id] = el.value || '';
        });
        return saved;
    }
    // 필터 값 복원 후 필터 함수 호출
    function _restoreFilters(saved, filterFn) {
        let any = false;
        Object.entries(saved).forEach(([id, val]) => {
            const el = document.getElementById(id);
            if (el && val) { el.value = val; any = true; }
        });
        if (any) filterFn();
    }

    function renderTabContent() {
        const el = document.getElementById('settingsContent');

        switch (currentTab) {
            case 'products': {
                const saved = {
                    carModelFilter: _productFilters.carModel,
                    customerFilter: _productFilters.customer,
                    ..._saveFilters(['carModelFilter', 'customerFilter'])
                };
                renderProductsTab(el);
                _restoreFilters(saved, filterProductList);
                break;
            }
            case 'defects':
                renderDefectsTab(el);
                break;
            case 'paint': {
                const saved = _saveFilters(['paintSupplierFilter', 'paintManufacturerFilter']);
                renderPaintTab(el);
                _restoreFilters(saved, filterPaintList);
                break;
            }
            case 'injectMat': {
                const saved = _saveFilters(['injectMatCarModelFilter', 'injectMatSupplierFilter', 'injectMatItemTypeFilter']);
                renderInjectMatTab(el);
                _restoreFilters(saved, filterInjectMatList);
                break;
            }
            case 'rawMaterials': {
                const saved = _saveFilters(['rawMatSupplierFilter', 'rmCarModelFilter']);
                renderRawMatTab(el);
                _restoreFilters(saved, filterRawMatList);
                break;
            }
            case 'inspectors':
                renderInspectorsTab(el);
                break;
            case 'operators':
                renderOperatorsTab(el);
                break;
            case 'certifications':
                renderCertificationTab(el);
                break;
            case 'process':
                renderProcessTab(el);
                break;
            case 'backup':
                renderBackupTab(el);
                break;
            case 'system':
                renderSystemTab(el);
                break;
            case 'users':
                renderUsersTab(el);
                break;
        }
    }

    // =====================================================
    // 제품 창고 탭
    // =====================================================
    // 제품 CSV 열 정의 (순서 고정)
    const PRODUCT_COLUMNS = [{
            key: 'carModel',
            label: '차종'
        },
        {
            key: 'partName',
            label: '품명'
        },
        {
            key: 'color',
            label: '컬러'
        },
        {
            key: 'itemType',
            label: '품목구분'
        },
        {
            key: 'packUnit',
            label: '납품포장용량'
        },
        {
            key: 'customer',
            label: '납품처'
        },
        {
            key: 'salePrice',
            label: '판매가격'
        },
        {
            key: 'injectionPrice',
            label: '사출매입가'
        },
        {
            key: 'manufacturePrice',
            label: '제조가격'
        },
        {
            key: 'process1',
            label: '공정-1'
        },
        {
            key: 'ct1',
            label: 'C/T-1'
        },
        {
            key: 'cvt1',
            label: 'CVT-1'
        },
        {
            key: 'process2',
            label: '공정-2'
        },
        {
            key: 'ct2',
            label: 'C/T-2'
        },
        {
            key: 'cvt2',
            label: 'CVT-2'
        },
        {
            key: 'process3',
            label: '공정-3'
        },
        {
            key: 'ct3',
            label: 'C/T-3'
        },
        {
            key: 'cvt3',
            label: 'CVT-3'
        },
        {
            key: 'process4',
            label: '공정-4'
        },
        {
            key: 'ct4',
            label: 'C/T-4'
        },
        {
            key: 'cvt4',
            label: 'CVT-4'
        }
    ];

    function filterProductList() {
        const selectedModel = (document.getElementById('carModelFilter') || {}).value || '';
        const selectedCustomer = (document.getElementById('customerFilter') || {}).value || '';

        // onchange 직후뿐 아니라 제품 수정/삭제로 재렌더링될 때도 같은 조건을 사용한다.
        _productFilters.carModel = selectedModel;
        _productFilters.customer = selectedCustomer;

        const tbody = document.querySelector('#settingsContent .data-table tbody');
        if (!tbody) return;

        const rows = tbody.querySelectorAll('tr');
        let visibleCount = 0;

        if (rows.length === 1 && rows[0].cells.length === 1) return;

        rows.forEach(row => {
            const modelCell = row.cells[1];
            if (!modelCell) return;

            const rowModel = (row.dataset.carModel || modelCell.textContent || '').trim();
            const rowCustomer = (row.dataset.customer || '').trim();

            const modelMatch = selectedModel === '' || rowModel === selectedModel;
            const customerMatch = selectedCustomer === '' || rowCustomer === selectedCustomer;

            if (modelMatch && customerMatch) {
                row.style.display = '';
                visibleCount++;
            } else {
                row.style.display = 'none';
            }
        });

        const countSpan = document.getElementById('productCount');
        if (countSpan) countSpan.textContent = visibleCount;
    }

    /* ── 차종명 공정어 정리 / 고아 납품계획 연결 ─────────────────────────
     * 차종 칸에 "A8사출"처럼 공정명이 붙어 저장된 사례가 있다. 이러면 영업 계획·
     * 생산계획 자료에서 실제로 없는 차종이 한 줄 더 생기고, 같은 품목의 계획이
     * 둘로 쪼개져 수량이 맞지 않게 보인다.
     */
    const _PROCESS_WORDS = ['사출', '도장', '레이져', '레이저', '인쇄', '증착'];

    function _hasProcessWordInCar(carModel) {
        const v = String(carModel || '').trim();
        if (!v) return false;
        // 차종 전체가 공정어 하나뿐인 경우(예: "사출")도 잘못된 차종이므로 포함한다.
        return _PROCESS_WORDS.some(w => v.includes(w));
    }

    /** 차종명에서 공정어와 그 앞뒤 구분기호를 떼어낸다. ("A8사출" → "A8", "A8-도장" → "A8") */
    function _stripProcessWord(carModel) {
        let v = String(carModel || '').trim();
        _PROCESS_WORDS.forEach(w => { v = v.split(w).join(' '); });
        return v.replace(/[\s\-_/]+/g, ' ').trim();
    }

    function _carKeyOf(v) {
        return String(v || '').trim().toLowerCase().replace(/\s+/g, '');
    }

    /** [한 번에 고치기] 차종명에서 공정어 제거 */
    async function fixProcessWordCarModels() {
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const targets = products
            .filter(p => _hasProcessWordInCar(p.carModel))
            .map(p => ({ p, next: _stripProcessWord(p.carModel) }))
            .filter(x => x.next && x.next !== String(x.p.carModel || '').trim());
        if (!targets.length) {
            UIUtils.toast('자동으로 고칠 수 있는 차종명이 없습니다. (공정어를 빼면 차종이 비는 건은 수기 확인 필요)', 'info');
            return;
        }
        // UIUtils.confirm은 본문을 이스케이프하므로 HTML 없이 일반 텍스트로 만든다.
        const preview = targets.slice(0, 5).map(x => `${x.p.carModel} → ${x.next}`).join(', ');
        UIUtils.confirm(
            `차종명에서 공정어를 제거합니다. (${targets.length}건)  ` +
            `${preview}${targets.length > 5 ? ' …' : ''}`,
            async () => {
                let fixed = 0;
                for (const x of targets) {
                    try {
                        await Storage.update(PRODUCTS_STORE, x.p.id, { ...x.p, carModel: x.next });
                        fixed++;
                    } catch (e) {
                        console.error('[차종명 정리] 실패:', x.p.id, e);
                    }
                }
                UIUtils.toast(`차종명 정리 완료: ${fixed}건 수정됨`, fixed > 0 ? 'success' : 'warning');
                if (fixed > 0) SettingsModule.switchTab('products');
            }
        );
    }

    // ── 제품 등록 검증 패널 ──────────────────────────────────────────────
    function buildProductValidationPanel() {
        const products  = Storage.getAll(PRODUCTS_STORE) || [];
        const injMats   = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const injInv    = Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [];
        const pNameSet  = new Set(products.map(p => (p.partName || '').trim()).filter(Boolean));
        const paintMaterials = Storage.getAll(DB.STORES.PAINT_MATERIALS) || [];
        const paintMap = {};
        paintMaterials.forEach(pm => { if (pm.id) paintMap[pm.id] = pm; });

        // ── 검사 항목 ──────────────────────────────────────────────────
        // [1] 필수정보 누락 (carModel / partName / color 없음)
        const missingBasic = products.filter(p => !p.carModel || !p.partName || !p.color);

        // [2] 공정 미설정
        const noProcess = products.filter(p =>
            !p.process1 && !p.process2 && !p.process3 && !p.process4);

        // [3] 사출자재 미연결 (제품 품명을 참조하는 사출자재 없음)
        const noInjMat = products.filter(p => {
            const pn = (p.partName || '').trim();
            if (!pn) return false;
            return !injMats.some(m =>
                (m.mfgProductName  || '').trim() === pn ||
                (m.mfgProductName2 || '').trim() === pn ||
                (m.productIds && m.productIds.includes(p.id))
            );
        });

        // [4] 사출자재 제작품목 미설정 (mfgProductName/2 + productIds 모두 없음)
        const noMfgMap = injMats.filter(m =>
            !(m.mfgProductName || '').trim() &&
            !(m.mfgProductName2 || '').trim() &&
            (!m.productIds || m.productIds.length === 0)
        );

        // [5] injColor 미설정 — 같은 injPartName인 자재가 여러 개인데 injColor 없는 것
        const injPartGroups = {};
        injMats.forEach(m => {
            const k = (m.injPartName || '').trim();
            if (!k) return;
            if (!injPartGroups[k]) injPartGroups[k] = [];
            injPartGroups[k].push(m);
        });
        const noColorMats = [];
        Object.values(injPartGroups).forEach(grp => {
            if (grp.length > 1) grp.forEach(m => { if (!m.injColor) noColorMats.push(m); });
        });

        // [6] 사출자재 제작품목 품명 불일치 (mfgProductName이 제품마스터에 없음)
        const orphanMfg = injMats.filter(m => {
            const n1 = (m.mfgProductName  || '').trim();
            const n2 = (m.mfgProductName2 || '').trim();
            if (!n1 && !n2) return false;
            return (n1 && !pNameSet.has(n1)) || (n2 && !pNameSet.has(n2));
        });

        // [7] 사출창고 재고에 있지만 사출자재 등록 없는 품목 (injPartName 불일치)
        const invPartNames = [...new Set(injInv.map(r => (r.partName || '').trim()).filter(Boolean))];
        const injMatPartNames = new Set(injMats.map(m => (m.injPartName || '').trim()).filter(Boolean));
        const orphanInv = invPartNames.filter(n => !injMatPartNames.has(n));

        // [8] 도장 공정 있는데 도료 미등록 (배열 자체 없거나, 있어도 주제 도료 선택된 행이 하나도 없는 경우 포함)
        const paintProcessSet = new Set(['도장-A', '도장-B']);
        const noPaintMat = products.filter(p => {
            const procs = [p.process1, p.process2, p.process3, p.process4].filter(Boolean);
            if (!procs.some(pr => paintProcessSet.has(pr))) return false;
            const mats = p.paintMaterials || [];
            return mats.length === 0 || !mats.some(r => r.mainId);
        });

        // [9] 도료 등록됐는데 경화제/신너 미선택 (사용불필요 제외)
        const incompletePaint = products.filter(p =>
            (p.paintMaterials || []).some(r =>
                _isPaintRowIncomplete(r, paintMap)
            )
        );

        // [9-1] 도료 ID는 입력되어 있으나 도료 마스터에 없는 경우
        const invalidPaintRefs = [];
        products.forEach(p => {
            (p.paintMaterials || []).forEach((r, rowIdx) => {
                const refs = _getInvalidPaintRefs(r, paintMap);
                if (refs.length) invalidPaintRefs.push({ product: p, row: r, rowIdx, refs });
            });
        });

        // [10] 사출 단가 불일치: 자재 unitPrice ≠ 연결 제품 injectionPrice
        const priceMismatch = [];
        injMats.forEach(mat => {
            const matPrice = mat.unitPrice ? Number(mat.unitPrice) : null;
            // 연결 제품 수집
            const linkedProds = [];
            if (mat.productIds && mat.productIds.length > 0) {
                mat.productIds.forEach(pid => {
                    const p = products.find(pr => pr.id === pid);
                    if (p) linkedProds.push(p);
                });
            } else {
                const n1 = (mat.mfgProductName  || '').trim();
                const n2 = (mat.mfgProductName2 || '').trim();
                products.forEach(p => {
                    const pn = (p.partName || '').trim();
                    if (pn && (pn === n1 || pn === n2)) linkedProds.push(p);
                });
            }
            linkedProds.forEach(p => {
                if (!p.injectionPrice) return;
                const prodPrice = Number(p.injectionPrice);
                if (matPrice === null) {
                    // 자재 단가 미설정인데 제품 매입가 있음
                    priceMismatch.push({ mat, prod: p, matPrice: null, prodPrice });
                } else if (matPrice !== prodPrice) {
                    priceMismatch.push({ mat, prod: p, matPrice, prodPrice });
                }
            });
        });

        // [11] 품명 중복 (carModel + partName 동일, 색상 다름)
        const nameSeen = {};
        products.forEach(p => {
            const k = `${p.carModel||''}||${(p.partName||'').trim()}`;
            if (!nameSeen[k]) nameSeen[k] = [];
            nameSeen[k].push(p);
        });
        const dupNames = Object.entries(nameSeen).filter(([, arr]) => arr.length > 1);

        // [12] 사출자재 텍스트만 연결 (productIds 미등록)
        //     mfgProductName/2 는 있지만 productIds 가 비어있는 자재 → ID 연결 권장
        const textOnlyMats = injMats.filter(m => {
            const n1 = (m.mfgProductName  || '').trim();
            const n2 = (m.mfgProductName2 || '').trim();
            return (n1 || n2) && !(m.productIds && m.productIds.length > 0);
        });

        // [13] 차종명에 공정어가 섞인 제품 (예: "A8사출" — 차종은 A8, 사출은 공정)
        //      엑셀 붙여넣기/수기 입력 때 차종 칸에 공정명을 덧붙여 저장한 사례가 있어,
        //      영업 계획·생산계획 자료에서 실제로 없는 차종이 한 줄 더 생긴다.
        const processWordCars = products
            .filter(p => _hasProcessWordInCar(p.carModel))
            .map(p => ({ product: p, suggested: _stripProcessWord(p.carModel) }));

        // ── 요약 집계 ──────────────────────────────────────────────────
        const errors   = missingBasic.length + orphanMfg.length;
        const warnings = noProcess.length + noInjMat.length + noMfgMap.length +
                         noColorMats.length + orphanInv.length + dupNames.length +
                         textOnlyMats.length + noPaintMat.length + incompletePaint.length + invalidPaintRefs.length +
                         priceMismatch.length + processWordCars.length;
        const allOk    = errors === 0 && warnings === 0;

        const headerColor = allOk ? 'var(--accent-green)'
                          : errors > 0 ? 'var(--accent-red)' : '#d97706';
        const headerBg    = allOk ? 'rgba(52,211,153,0.07)'
                          : errors > 0 ? 'rgba(220,38,38,0.07)' : 'rgba(217,119,6,0.07)';
        const headerBdr   = allOk ? 'rgba(52,211,153,0.3)'
                          : errors > 0 ? 'rgba(220,38,38,0.3)' : 'rgba(217,119,6,0.3)';
        const headerIcon  = allOk ? '✅' : errors > 0 ? '⛔' : '⚠';
        const headerLabel = allOk ? '제품 등록 검증 — 모두 정상'
                          : `제품 등록 검증 — ${errors > 0 ? `오류 ${errors}건` : ''}${errors > 0 && warnings > 0 ? ' · ' : ''}${warnings > 0 ? `경고 ${warnings}건` : ''}`;

        // ── 행 렌더 헬퍼 ───────────────────────────────────────────────
        function issueRow(level, title, items, renderItem) {
            if (items.length === 0) return '';  // 이상 없음 항목은 표시 안 함

            const color = level === 'error' ? 'var(--accent-red)' : '#d97706';
            const icon  = level === 'error' ? '⛔' : '⚠';
            const bg    = level === 'error' ? 'rgba(220,38,38,0.05)' : 'rgba(217,119,6,0.05)';
            const id    = 'pvDetail_' + title.replace(/\s/g,'');
            return `
            <div style="border:1px solid ${color}33;border-radius:6px;overflow:hidden;margin-bottom:6px;">
                <div onclick="(function(el){el.style.display=el.style.display==='none'?'':'none';})(document.getElementById('${id}'))"
                     style="display:flex;align-items:center;justify-content:space-between;
                            padding:6px 12px;background:${bg};cursor:pointer;user-select:none;">
                    <span style="font-size:0.83rem;font-weight:600;color:${color};">
                        ${icon} ${title} <span style="background:${color};color:#fff;border-radius:10px;
                            padding:1px 7px;font-size:0.72rem;margin-left:4px;">${items.length}</span>
                    </span>
                    <span style="font-size:0.72rem;color:var(--text-muted);">클릭하여 상세보기 ▾</span>
                </div>
                <div id="${id}" style="display:none;padding:8px 12px;background:var(--bg-primary);
                                       font-size:0.80rem;max-height:220px;overflow-y:auto;">
                    ${items.map(renderItem).join('')}
                </div>
            </div>`;
        }

        // ── 행 렌더러들 ────────────────────────────────────────────────
        const rowMissingBasic = p => {
            const missing = [!p.carModel && '차종', !p.partName && '품명', !p.color && '컬러'].filter(Boolean);
            return `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid var(--border-color);">
                <span style="flex:1;"><strong>${p.carModel||'?'}</strong> / ${p.partName||'?'} / ${p.color||'?'}
                    <span style="color:var(--accent-red);font-size:0.75rem;margin-left:6px;">[${missing.join(', ')} 없음]</span></span>
                <button onclick="SettingsModule.editProduct('${p.id}')"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;">수정</button>
            </div>`;
        };

        const rowNoProcess = p =>
            `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid var(--border-color);">
                <span style="flex:1;"><strong>${p.carModel||'-'}</strong> / ${p.partName||'-'} / ${p.color||'-'}</span>
                <button onclick="SettingsModule.editProduct('${p.id}')"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;">수정</button>
            </div>`;

        const rowNoInjMat = p =>
            `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid var(--border-color);">
                <span style="flex:1;"><strong>${p.carModel||'-'}</strong> / ${p.partName||'-'} / ${p.color||'-'}
                    <span style="color:var(--text-muted);font-size:0.75rem;margin-left:4px;">→ 사출자재 미연결 — 수정에서 입력 가능</span></span>
                <button onclick="UIUtils.closeModal();SettingsModule.editProduct('${p.id}');"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;">수정</button>
            </div>`;

        const rowNoMfgMap = m => {
            const enc = encodeURIComponent(JSON.stringify({
                carModel:    m.carModel    || '',
                partName:    m.injPartName || '',
                color:       m.injColor    || '',
                injPartName: m.injPartName || '',
                injColor:    m.injColor    || ''
            }));
            return `<div style="display:flex;align-items:center;gap:6px;padding:4px 0;border-bottom:1px solid var(--border-color);flex-wrap:wrap;">
                <span style="flex:1;min-width:0;"><strong>${m.carModel||'-'}</strong> / 사출품명: ${m.injPartName||'-'}
                    <span style="color:var(--text-muted);font-size:0.75rem;margin-left:4px;">컬러: ${m.injColor||'(-)'}</span>
                    <span style="color:var(--accent-red);font-size:0.75rem;margin-left:4px;">→ 제작품목 미설정</span></span>
                <button onclick="UIUtils.closeModal();SettingsModule.openAddProductModal(JSON.parse(decodeURIComponent('${enc}')))"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;
                           border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    + 제품 추가</button>
            </div>`;
        };

        const rowNoColor = m =>
            `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid var(--border-color);">
                <span style="flex:1;"><strong>${m.carModel||'-'}</strong> / ${m.injPartName||'-'}
                    <span style="color:var(--accent-red);font-size:0.75rem;margin-left:4px;">같은 부품명이 여러 개인데 컬러 미설정</span></span>
                <button onclick="SettingsModule.editInjectMat('${m.id}')"
                    style="padding:2px 8px;font-size:0.72rem;background:#d97706;color:#fff;border:none;border-radius:4px;cursor:pointer;">수정</button>
            </div>`;

        const rowOrphanMfg = m => {
            const bad = [(m.mfgProductName||'').trim(), (m.mfgProductName2||'').trim()]
                .filter(n => n && !pNameSet.has(n));
            return `<div style="display:flex;align-items:center;gap:6px;padding:4px 0;border-bottom:1px solid var(--border-color);flex-wrap:wrap;">
                <span style="flex:1;min-width:0;"><strong>${m.carModel||'-'}</strong> / ${m.injPartName||'-'}
                    → 제작품목 "<span style="color:var(--accent-red);">${bad.join(', ')}</span>" 이 제품마스터에 없음</span>
                <button onclick="UIUtils.closeModal();SettingsModule.editInjectMat('${m.id}')"
                    style="padding:2px 8px;font-size:0.72rem;background:#d97706;color:#fff;
                           border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    사출자재 제작품목 수정</button>
            </div>`;
        };

        const rowOrphanInv = n => {
            const enc = encodeURIComponent(n);
            // 해당 품명의 창고 재고 건수
            const cnt = injInv.filter(r => (r.partName || '').trim() === n).length;
            return `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid var(--border-color);flex-wrap:wrap;">
                <span style="flex:1;min-width:0;">창고 품명 <strong>"${n}"</strong>
                    <span style="color:var(--text-muted);font-size:0.75rem;margin-left:4px;">→ 사출자재 마스터에 동일 사출품명 없음</span>
                    <span style="color:var(--text-muted);font-size:0.72rem;margin-left:6px;">(재고 ${cnt}건)</span></span>
                <button onclick="SettingsModule.switchTab('injectMat')"
                    style="padding:2px 8px;font-size:0.72rem;background:#d97706;color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    사출자재 등록</button>
                <button onclick="SettingsModule.openInvPartNameEditModal(decodeURIComponent('${enc}'))"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    창고품명 수정</button>
            </div>`;
        };

        const rowDupName = ([key, arr]) => {
            const [cm, pn] = key.split('||');
            return `<div style="padding:3px 0;border-bottom:1px solid var(--border-color);">
                <strong>${cm||'-'}</strong> / ${pn||'-'} — ${arr.length}개 컬러:
                ${arr.map(p => `<span style="background:rgba(217,119,6,0.15);color:#92400e;border:1px solid #d97706;
                    border-radius:4px;padding:0 6px;font-size:0.75rem;margin-left:4px;">${p.color||'(-)'}
                    <button onclick="SettingsModule.editProduct('${p.id}')"
                        style="margin-left:3px;padding:0 4px;font-size:0.68rem;background:#d97706;
                        color:#fff;border:none;border-radius:2px;cursor:pointer;">수정</button></span>`).join('')}
            </div>`;
        };

        const rowTextOnly = m =>
            `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid var(--border-color);flex-wrap:wrap;">
                <span style="flex:1;min-width:0;">
                    <strong>${m.carModel||'-'}</strong> / ${m.injPartName||'-'}
                    → 제작품목: <em>${m.mfgProductName||'-'}${m.mfgProductName2 ? ' / '+m.mfgProductName2 : ''}</em>
                    <span style="color:#b45309;font-size:0.75rem;margin-left:4px;">텍스트만 연결 — 제품 ID 미등록</span>
                </span>
                <button onclick="SettingsModule.autoLinkProductIds('${m.id}', true)"
                    style="padding:2px 8px;font-size:0.72rem;background:#6366f1;color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    자동 ID 연결</button>
                <button onclick="UIUtils.closeModal();SettingsModule.editInjectMat('${m.id}')"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    수정</button>
            </div>`;

        const rowPriceMismatch = ({ mat, prod, matPrice, prodPrice }) => {
            const prodLabel = `${prod.carModel||'-'} / ${prod.partName||'-'}${prod.color ? ' / '+prod.color : ''}`;
            const matLabel  = `${mat.injPartName||'-'}${mat.injColor ? ' ('+mat.injColor+')' : ''}`;
            const matPriceStr  = matPrice !== null ? Number(matPrice).toLocaleString() + '원' : '미설정';
            const prodPriceStr = Number(prodPrice).toLocaleString() + '원';
            return `<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid var(--border-color);flex-wrap:wrap;">
                <span style="flex:1;min-width:0;font-size:0.82rem;">
                    <strong>${prodLabel}</strong>
                    <span style="color:var(--text-muted);margin:0 4px;">·</span>
                    자재: <em>${matLabel}</em>
                    <span style="margin-left:6px;color:#d97706;">
                        자재단가 <b style="color:${matPrice===null?'var(--accent-red)':'#b45309'};">${matPriceStr}</b>
                        → 제품매입가 <b style="color:var(--accent-blue);">${prodPriceStr}</b>
                    </span>
                </span>
                <button onclick="SettingsModule._applyProdPriceToMat('${mat.id}', ${prodPrice})"
                    style="padding:2px 8px;font-size:0.72rem;background:#d97706;color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    단가 맞추기</button>
                <button onclick="UIUtils.closeModal();SettingsModule.editInjectMat('${mat.id}')"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    수정</button>
            </div>`;
        };

        const rowNoPaintMat = p =>
            `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid var(--border-color);">
                <span style="flex:1;"><strong>${p.carModel||'-'}</strong> / ${p.partName||'-'} / ${p.color||'-'}
                    <span style="color:#d97706;font-size:0.75rem;margin-left:4px;">→ 도장 공정(${[p.process1,p.process2,p.process3,p.process4].filter(v=>paintProcessSet.has(v)).join('/')}) 있으나 도료 미등록</span></span>
                <button onclick="UIUtils.closeModal();SettingsModule.editProduct('${p.id}')"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;">수정</button>
            </div>`;

        // 그룹화: { 'carModel||color': [product, ...] }
        const incompletePaintGroups = {};
        incompletePaint.forEach(p => {
            const key = `${p.carModel||''}||${p.color||''}`;
            if (!incompletePaintGroups[key]) incompletePaintGroups[key] = [];
            incompletePaintGroups[key].push(p);
        });

        function renderIncompletePaintSection() {
            if (incompletePaint.length === 0) return '';
            const id = 'pvDetail_도료경화제신너미선택';
            const groupHtml = Object.entries(incompletePaintGroups).map(([key, group]) => {
                const carModel = group[0].carModel || '-';
                const color = group[0].color || '-';
                const ids = group.map(p => p.id).join(',');
                const groupBtn = group.length > 1
                    ? `<button onclick="SettingsModule.openBulkPaintModal('${encodeURIComponent(carModel)}','${encodeURIComponent(color)}')"
                           style="padding:2px 10px;font-size:0.72rem;background:#d97706;color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                           일괄 적용 (${group.length}건)
                       </button>`
                    : '';
                const rows = group.map(p => {
                    const bad = (p.paintMaterials||[]).filter(r => _isPaintRowIncomplete(r, paintMap));
                    const detail = bad.map(r => `${r.paintSpec||'?'}${!r.hardId?' (경화제없음)':''}${!r.thinnerId?' (신너없음)':''}`).join(', ');
                    return `<div style="display:flex;align-items:center;gap:8px;padding:2px 0 2px 12px;">
                        <span style="flex:1;font-size:0.78rem;color:var(--text-secondary);">${p.partName||'-'}
                            <span style="color:#d97706;margin-left:4px;">→ ${detail}</span></span>
                        <button onclick="UIUtils.closeModal();SettingsModule.editProduct('${p.id}')"
                            style="padding:1px 7px;font-size:0.7rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;">수정</button>
                    </div>`;
                }).join('');
                return `<div style="border-bottom:1px solid var(--border-color);padding:5px 0;">
                    <div style="display:flex;align-items:center;gap:8px;padding:2px 0;">
                        <span style="flex:1;font-weight:700;font-size:0.82rem;"><strong>${carModel}</strong> / <span style="color:var(--accent-blue);">${color}</span>
                            <span style="font-size:0.72rem;font-weight:400;color:var(--text-muted);margin-left:4px;">${group.length}개 품목</span></span>
                        ${groupBtn}
                    </div>
                    ${rows}
                </div>`;
            }).join('');
            return `
            <div style="border:1px solid #d9770633;border-radius:6px;overflow:hidden;margin-bottom:6px;">
                <div onclick="(function(el){el.style.display=el.style.display==='none'?'':'none';})(document.getElementById('${id}'))"
                     style="display:flex;align-items:center;justify-content:space-between;
                            padding:6px 12px;background:rgba(217,119,6,0.05);cursor:pointer;user-select:none;">
                    <span style="font-size:0.83rem;font-weight:600;color:#d97706;">
                        ⚠ 도료 경화제/신너 미선택
                        <span style="background:#d97706;color:#fff;border-radius:10px;padding:1px 7px;font-size:0.72rem;margin-left:4px;">${incompletePaint.length}</span>
                    </span>
                    <span style="font-size:0.72rem;color:var(--text-muted);">클릭하여 상세보기 ▾</span>
                </div>
                <div id="${id}" style="display:none;padding:8px 12px;background:var(--bg-primary);font-size:0.80rem;max-height:280px;overflow-y:auto;">
                    ${groupHtml}
                </div>
            </div>`;
        }

        // 차종별 미등록 ID 그룹 집계 (차종 → slot::id → count)
        const _carModelInvalidCount = {};
        invalidPaintRefs.forEach(item => {
            const model = item.product && item.product.carModel ? item.product.carModel : '-';
            if (!_carModelInvalidCount[model]) _carModelInvalidCount[model] = {};
            (item.refs || []).forEach(([slot, id]) => {
                const key = slot + '::' + id;
                _carModelInvalidCount[model][key] = (_carModelInvalidCount[model][key] || 0) + 1;
            });
        });

        const rowInvalidPaintRef = item => {
            const p = item.product || {};
            const model = p.carModel || '-';
            const spec = item.row && item.row.paintSpec ? item.row.paintSpec : `도료행 ${Number(item.rowIdx || 0) + 1}`;
            const refs = item.refs.map(([slot, id]) => `${slot}: ${id}`).join(', ');
            const hasBulk = (item.refs || []).some(([slot, id]) => {
                const key = slot + '::' + id;
                return (_carModelInvalidCount[model] && (_carModelInvalidCount[model][key] || 0) > 1);
            });
            const bulkBtn = hasBulk ? `<button onclick="SettingsModule.openBulkFixPaintRefModal('${model.replace(/'/g,'\\\'')}')"
                style="padding:2px 8px;font-size:0.72rem;background:#d97706;color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">차종 일괄수정</button>` : '';
            return `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid var(--border-color);">
                <span style="flex:1;"><strong>${model}</strong> / ${p.partName||'-'} / ${p.color||'-'}
                    <span style="color:#dc2626;font-size:0.75rem;margin-left:4px;">${spec} → 도료 마스터 미등록 ID (${refs})</span></span>
                ${bulkBtn}
                <button onclick="UIUtils.closeModal();SettingsModule.editProduct('${p.id}')"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;">수정</button>
            </div>`;
        };

        const rowProcessWordCar = it => {
            const p = it.product;
            return `<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid var(--border-color);flex-wrap:wrap;">
                <span style="flex:1;min-width:0;">차종 "<span style="color:var(--accent-red);font-weight:700;">${p.carModel||'-'}</span>"
                    / ${p.partName||'-'} / ${p.color||'-'}
                    ${it.suggested ? `<span style="color:var(--text-muted);font-size:0.75rem;margin-left:4px;">→ "${it.suggested}" 로 고침</span>`
                                   : `<span style="color:var(--accent-red);font-size:0.75rem;margin-left:4px;">→ 공정어를 빼면 차종이 비어 수기 확인 필요</span>`}</span>
                <button onclick="UIUtils.closeModal();SettingsModule.editProduct('${p.id}')"
                    style="padding:2px 8px;font-size:0.72rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;">수정</button>
            </div>`;
        };

        return `
        <div class="card" style="margin-bottom:16px;border:1px solid ${headerBdr};background:${headerBg};">
            <div class="card-header" style="padding:10px 16px;cursor:pointer;user-select:none;border-bottom:1px solid ${headerBdr};"
                 onclick="(function(el){
                     el.style.display=el.style.display==='none'?'':'none';
                     document.getElementById('pvToggleIcon').textContent=el.style.display===''?'expand_less':'expand_more';
                 })(document.getElementById('pvBody'))">
                <div style="display:flex;align-items:center;justify-content:space-between;width:100%;">
                    <div style="display:flex;align-items:center;gap:10px;">
                        <span class="material-symbols-outlined" style="color:${headerColor};font-size:1.2rem;">fact_check</span>
                        <span style="font-weight:700;color:${headerColor};font-size:0.92rem;">${headerLabel}</span>
                        ${!allOk ? `<span style="font-size:0.75rem;color:var(--text-muted);">클릭하여 상세 보기</span>` : ''}
                    </div>
                    <span id="pvToggleIcon" class="material-symbols-outlined" style="color:var(--text-muted);font-size:1.1rem;">${allOk ? 'expand_more' : 'expand_less'}</span>
                </div>
            </div>
            <div id="pvBody" style="padding:12px 16px;display:${allOk ? 'none' : 'block'};">
                ${issueRow('error',   '필수정보 누락 (차종/품명/컬러)',                missingBasic,     rowMissingBasic)}
                ${issueRow('error',   '사출자재 제작품목 품명 불일치',                  orphanMfg,        rowOrphanMfg)}
                ${issueRow('warning', '사출 단가 불일치 (자재 단가 ≠ 제품 사출매입가)',  priceMismatch,    rowPriceMismatch)}
                ${issueRow('warning', '도장 공정 있으나 도료 미등록',                  noPaintMat,       rowNoPaintMat)}
                ${issueRow('warning', '도료 마스터 미등록 ID 참조',                    invalidPaintRefs, rowInvalidPaintRef)}
                ${renderIncompletePaintSection()}
                ${issueRow('warning', '공정 미설정 (공정1~4 모두 없음)',               noProcess,        rowNoProcess)}
                ${issueRow('warning', '사출자재 미연결 (이 품명 참조 자재 없음)',       noInjMat,         rowNoInjMat)}
                ${issueRow('warning', '사출자재 제작품목 미설정',                      noMfgMap,         rowNoMfgMap)}
                ${issueRow('warning', '사출자재 텍스트 연결만 있음 (ID 미등록)',        textOnlyMats,     rowTextOnly)}
                ${issueRow('warning', '사출자재 컬러 미설정 (동명 자재 여러 개)',        noColorMats,      rowNoColor)}
                ${issueRow('warning', '사출창고 재고 — 자재마스터 불일치',              orphanInv,        rowOrphanInv)}
                ${issueRow('warning', '차종명에 공정어 섞임 (사출·도장·레이져)',        processWordCars, rowProcessWordCar)}
                ${processWordCars.length ? `
                <div style="margin:-2px 0 8px;display:flex;justify-content:flex-end;">
                    <button onclick="SettingsModule.fixProcessWordCarModels()"
                        style="padding:3px 12px;font-size:0.78rem;background:#d97706;color:#fff;
                               border:none;border-radius:4px;cursor:pointer;">
                        🛠 차종명 공정어 한 번에 제거 (${processWordCars.filter(x => x.suggested).length}건)</button>
                </div>` : ''}
                ${issueRow('warning', '동일 차종·품명 (컬러 다름, 품명 분리 검토)',     dupNames,       rowDupName)}
                <div style="margin-top:8px;display:flex;justify-content:flex-end;">
                    <button onclick="SettingsModule.switchTab('products')"
                        style="padding:3px 12px;font-size:0.78rem;background:transparent;
                               color:var(--text-muted);border:1px solid var(--border-color);
                               border-radius:4px;cursor:pointer;">🔄 재검사</button>
                </div>
            </div>
        </div>`;
    }

    /* 제품 구분 정렬 순서: 양산 → 개발 → A/S (그 외/미지정은 맨 뒤) */
    const _PRODUCT_TYPE_ORDER = ['양산', '개발', ItemType.AS];
    function _productTypeRank(itemType) {
        const norm = ItemType.isAs(itemType) ? ItemType.AS : String(itemType || '').replace(/품$/, '').trim();
        const idx = _PRODUCT_TYPE_ORDER.indexOf(norm);
        return idx < 0 ? _PRODUCT_TYPE_ORDER.length : idx;
    }

    function renderProductsTab(el) {
        const products = Storage.getAll(PRODUCTS_STORE).sort((a, b) =>
            _productTypeRank(a.itemType) - _productTypeRank(b.itemType) ||
            (a.carModel || '').localeCompare(b.carModel || '', 'ko') || (a.partName || '').localeCompare(b.partName || '', 'ko')
        );
        const injMaterials  = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const paintMaterials = Storage.getAll(DB.STORES.PAINT_MATERIALS) || [];
        const paintMap = {};
        paintMaterials.forEach(pm => { if (pm.id) paintMap[pm.id] = pm; });
        const productsById = {};
        products.forEach(p => { if (p.id) productsById[p.id] = p; });
        const injByProductId = {};
        const injByPartName = {};
        injMaterials.forEach(m => {
            (m.productIds || []).forEach(pid => {
                if (!pid) return;
                if (!injByProductId[pid]) injByProductId[pid] = [];
                injByProductId[pid].push(m);
            });
            [m.mfgProductName, m.mfgProductName2].forEach(name => {
                const key = String(name || '').trim();
                if (!key) return;
                if (!injByPartName[key]) injByPartName[key] = [];
                injByPartName[key].push(m);
            });
        });
        const uniqueCarModels = UIUtils.sortCarModels(products.map(p => p.carModel), products);
        const uniqueCustomers = [...new Set(products.map(p => p.customer).filter(Boolean))].sort();
        const colspan = 10;

        // 루프 밖에서 한 번만 정의 (133번 생성 방지)
        const labelForSpec = spec => spec === 'Primer' ? '프라이머' : spec === 'Color' ? '컬러' : (spec || '도료');
        const paintName = id => _isNoNeedPaintSelection(id) ? '사용불필요' : (id && paintMap[id] ? (paintMap[id].name || '-') : (id ? '미등록' : '-'));
        const paintTitle = id => {
            if (_isNoNeedPaintSelection(id)) return '경화제 사용불필요';
            const pm = id ? paintMap[id] : null;
            return pm ? `${pm.supplier || '-'} / ${pm.manufacturer || '-'} / ${pm.name || '-'}` : (id ? `미등록 ID: ${id}` : '');
        };

        el.innerHTML = `
            <div id="productValidationPlaceholder" style="margin-bottom:16px;padding:12px 16px;background:var(--bg-secondary);border-radius:8px;color:var(--text-muted);font-size:0.85rem;">
                <span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;animation:spin 1s linear infinite;">refresh</span>
                등록 검증 중...
            </div>
            <div class="card">
                <div class="card-header" style="flex-wrap: wrap; gap: 10px;">
                    <div style="display:flex; align-items:center; gap: 12px; flex-wrap:wrap;">
                        <h4 style="margin:0;"><span class="material-symbols-outlined">category</span> 제품 목록 (<span id="productCount">${products.length}</span>건)</h4>
                        <select id="carModelFilter" class="form-input" style="width: 140px; padding: 4px 8px;" onchange="SettingsModule.filterProductList()">
                            <option value="">전체 차종</option>
                            ${uniqueCarModels.map(model => `<option value="${_esc(model)}">${_esc(model)}</option>`).join('')}
                        </select>
                        <select id="customerFilter" class="form-input" style="width: 140px; padding: 4px 8px;" onchange="SettingsModule.filterProductList()">
                            <option value="">전체 납품처</option>
                            ${uniqueCustomers.map(c => `<option value="${_esc(c)}">${_esc(c)}</option>`).join('')}
                        </select>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button class="btn btn-outline" onclick="SettingsModule.downloadProductCSV()"
                            title="제품 마스터를 CSV로 다운로드">
                            <span class="material-symbols-outlined">download</span> CSV 다운로드
                        </button>
                        <button class="btn btn-secondary" onclick="SettingsModule.showDuplicatePartNameReport()"
                            style="border-color:#d97706;color:#d97706;"
                            title="동일 품명 제품 현황 진단">
                            <span class="material-symbols-outlined">manage_search</span> 품명 중복 진단
                        </button>
                        <button class="btn btn-secondary" onclick="SettingsModule.cleanupEmptyProcessRows()"
                            style="border-color:#6b7280;color:#6b7280;"
                            title="'선택 안함' 공정 행 및 고아 CVT/CT 데이터 일괄 정리">
                            <span class="material-symbols-outlined">auto_fix_high</span> 공정 행 정리
                        </button>
                        <button class="btn btn-secondary" onclick="SettingsModule.applyLaserCtDefaults()"
                            style="border-color:#7c3aed;color:#7c3aed;"
                            title="각인기 CT·지그 시간이 비어 있는 레이저 제품에 지그 15초 / 각인기 CT = C.TIME − 15초 일괄 저장">
                            <span class="material-symbols-outlined">timer</span> 레이저 CT 구성 적용
                        </button>
                        <button class="btn btn-secondary" onclick="SettingsModule.migrateInspectionTypes()"
                            style="border-color:#7c3aed;color:#7c3aed;"
                            title="레이저 마지막 공정 → 외관+각인검사, 도장-B → 외관검사 일괄 적용">
                            <span class="material-symbols-outlined">checklist</span> 검사유형 일괄적용
                        </button>
                        <button class="btn btn-primary" onclick="SettingsModule.openAddProductModal()">
                            <span class="material-symbols-outlined">add</span> 제품 추가
                        </button>
                    </div>
                </div>
                <div class="card-body" style="padding:0;">
                    <div class="data-table-wrapper">
                        ${(() => {
                            // 품명 최대 길이 → 열 너비 계산 (글자당 ~7.5px, 최소 160 최대 400)
                            const _maxPNLen = products.reduce((m, p) => Math.max(m, (p.partName || '').length), 0);
                            const _pnW = Math.max(160, Math.min(400, Math.round(_maxPNLen * 7.5)));
                            window.__productPartNameColW = _pnW;
                            return '';
                        })()}
                        <table class="data-table">
                            <thead>
                                <tr>
                                    <th style="width:36px;">No</th>
                                    <th style="width:56px;">차종</th>
                                    <th style="width:${window.__productPartNameColW || 260}px;white-space:nowrap;">품명</th>
                                    <th style="width:70px;white-space:nowrap;">도장컬러</th>
                                    <th style="width:48px;white-space:nowrap;text-align:center;">구분</th>
                                    <th style="width:64px;white-space:nowrap;text-align:center;">포장</th>
                                    <th style="white-space:nowrap;">공정별 사양</th>
                                    <th style="white-space:nowrap;">사용 사출 자재</th>
                                    <th style="white-space:nowrap;">도료 자재</th>
                                    <th style="width:80px;">작업</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${products.length === 0 ?
                `<tr><td colspan="${colspan}" style="text-align:center;padding:40px;color:var(--text-muted);">등록된 제품이 없습니다.</td></tr>` :
                products.map((p, i) => {
                    const paintRows = Array.isArray(p.paintMaterials) ? p.paintMaterials : [];
                    const paintBadges = paintRows.length > 0
                        ? paintRows.map(row => {
                            const mainId = row.mainId || row.paintMaterialId || '';
                            const hardId = row.hardId || (_isHardenerNotRequired({ ...row, mainId }, paintMap) ? '사용불필요' : '');
                            const thinnerId = row.thinnerId || '';
                            const spec = row.paintSpec || (mainId && paintMap[mainId] ? paintMap[mainId].paintSpec : '');
                            const specColor = spec === 'Primer' ? '#6366f1' : spec === 'Color' ? '#ec4899' : '#6b7280';
                            const processTag = row.processTag || '';
                            return `<div style="display:flex;align-items:center;gap:3px;flex-wrap:nowrap;font-size:.62rem;line-height:1.35;margin:1px 0;white-space:nowrap;">
                                ${processTag ? `<span style="font-weight:800;color:#2563eb;background:rgba(37,99,235,0.10);border:1px solid rgba(37,99,235,0.35);border-radius:3px;padding:0 4px;min-width:44px;text-align:center;">${processTag}</span>` : ''}
                                <span style="font-weight:800;color:${specColor};background:${specColor}15;border:1px solid ${specColor}55;border-radius:3px;padding:0 4px;min-width:42px;text-align:center;">${labelForSpec(spec)}</span>
                                <span title="${paintTitle(mainId)}" style="font-weight:700;color:${_isPaintIdMissing(mainId, paintMap) ? '#ef4444' : 'var(--text-primary)'};">${paintName(mainId)}</span>
                                <span style="color:var(--text-muted);">/</span>
                                <span title="${paintTitle(hardId)}" style="color:${_isPaintIdMissing(hardId, paintMap) ? '#ef4444' : '#92400e'};">${paintName(hardId)}</span>
                                <span style="color:var(--text-muted);">/</span>
                                <span title="${paintTitle(thinnerId)}" style="color:${_isPaintIdMissing(thinnerId, paintMap) ? '#ef4444' : '#0369a1'};">${paintName(thinnerId)}</span>
                            </div>`;
                          }).join('')
                        : '<span style="color:var(--text-muted);font-size:0.75rem;">-</span>';

                    // 사용 사출 자재 매칭: productIds(우선) 또는 mfgProductName 텍스트(fallback)
                    const pName  = (p.partName || '').trim();
                    const pColor = (p.color    || '').trim().toLowerCase();
                    const usedById = p.id ? (injByProductId[p.id] || []) : [];
                    const usedByName = pName ? (injByPartName[pName] || []) : [];
                    const seenMatIds = new Set();
                    const usedMats = [...usedById, ...usedByName].filter(m => {
                        const key = m.id || `${m.carModel || ''}|${m.supplier || ''}|${m.injPartName || ''}|${m.injColor || ''}`;
                        if (seenMatIds.has(key)) return false;
                        seenMatIds.add(key);
                        return true;
                    });

                    // 컬러 일치 여부: 제품 컬러 ↔ 사출 자재 injColor (포함 비교)
                    const matBadges = usedMats.length > 0
                        ? usedMats.map(m => {
                            const mColor = (m.injColor || '').trim().toLowerCase();
                            // 제품 컬러와 자재 컬러가 일치하면 초록, 아니면 노란
                            const colorMatch = pColor && mColor && (mColor.includes(pColor) || pColor.includes(mColor));
                            const badgeBg    = colorMatch ? 'rgba(52,211,153,0.15)' : 'rgba(251,191,36,0.15)';
                            const badgeBdr   = colorMatch ? 'var(--accent-green)'   : '#d97706';
                            const badgeClr   = colorMatch ? 'var(--accent-green)'   : '#92400e';
                            const colorLabel = m.injColor || '—';
                            const tip = `생산처: ${m.supplier || '-'} / 자재컬러: ${m.injColor || '-'}`;
                            return `<span title="${tip}"
                                style="display:inline-flex;align-items:center;gap:3px;white-space:nowrap;
                                       background:${badgeBg};border:1px solid ${badgeBdr};border-radius:5px;
                                       padding:2px 8px;font-size:0.72rem;line-height:1.6;">
                                <span style="font-weight:700;color:${badgeClr};">${m.injPartName || '-'}</span>
                                <span style="color:${badgeClr};opacity:0.5;">·</span>
                                <span style="color:${badgeClr};opacity:0.85;">${colorLabel}</span>
                            </span>`;
                          }).join('')
                        : '<span style="color:var(--text-muted);font-size:0.8rem;">-</span>';

                    const itBadge = p.itemType === '양산품'
                        ? '<span class="badge" style="background:rgba(52,211,153,0.15);color:var(--accent-green);border:1px solid var(--accent-green);font-size:.68rem;">양산</span>'
                        : p.itemType === '개발품'
                        ? '<span class="badge" style="background:rgba(59,130,246,0.15);color:var(--accent-blue);border:1px solid var(--accent-blue);font-size:.68rem;">개발</span>'
                        : ItemType.isAs(p.itemType)
                        ? '<span class="badge" style="background:rgba(245,158,11,0.15);color:#d97706;border:1px solid #d97706;font-size:.68rem;">A/S품</span>'
                        : '<span style="color:var(--text-muted);font-size:0.75rem;">-</span>';

                    return `
                                    <tr data-car-model="${_esc(p.carModel || '')}" data-customer="${_esc(p.customer || '')}">
                                        <td style="text-align:center;">${i + 1}</td>
                                        <td style="white-space:nowrap;font-size:.78rem;max-width:56px;overflow:hidden;text-overflow:ellipsis;" title="${p.carModel || ''}">${p.carModel || '-'}</td>
                                        <td style="width:${window.__productPartNameColW || 260}px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                                            <strong style="font-size:.86rem;">${p.partName || '-'}</strong>
                                            ${p.linkedProductId ? (() => { const lp = productsById[p.linkedProductId]; return lp ? `<span title="레이져 분리 연결: ${lp.partName} (${lp.customer||''})" style="display:inline-flex;align-items:center;gap:2px;margin-left:4px;padding:1px 5px;background:rgba(109,40,217,0.1);border:1px solid rgba(109,40,217,0.3);border-radius:4px;font-size:0.68rem;color:#7c3aed;white-space:nowrap;vertical-align:middle;"><span class="material-symbols-outlined" style="font-size:11px;">call_split</span>${lp.customer||lp.partName}</span>` : ''; })() : ''}
                                        </td>
                                        <td style="font-size:.8rem;white-space:nowrap;">${p.color || '-'}</td>
                                        <td style="text-align:center;">${itBadge}</td>
                                        <td style="text-align:center;font-size:.8rem;white-space:nowrap;">${p.packUnit || '-'}</td>
                                        <td style="white-space:nowrap;">
                                            <div style="display:flex; align-items:center; gap:6px; font-size:0.75rem; flex-wrap:nowrap; white-space:nowrap;">
                                                ${(() => {
                                // 검사 유형은 파란 공정 뱃지에서 제외하고 초록 뱃지로만 표시
                                const _inspSet = new Set(['외관 검사', '외관+각인 검사']);
                                const _procBadge = (proc, cvt, ct, n) => proc && !_inspSet.has(proc)
                                    ? `<div style="display:flex;align-items:center;gap:4px;flex-shrink:0;white-space:nowrap;">${_isProductAltSlot(p, n) ? '<span style="color:#7c3aed;font-weight:700;font-size:0.75rem;">또는</span>' : ''}<span class="badge badge-info" style="white-space:nowrap;">${proc}</span> <span style="color:var(--text-muted);">${cvt || '-'}|${ct || '-'}</span></div>`
                                    : '';
                                // 검사 유형 제외한 마지막 실공정 기준으로 검사 유형 결정
                                const _computedInspType = (() => {
                                    if (p.appearanceInspType) return p.appearanceInspType;
                                    for (let _i = 4; _i >= 1; _i--) {
                                        const _lp = p[`process${_i}`];
                                        if (!_lp || _inspSet.has(_lp)) continue;
                                        return (_lp.includes('레이저') || _lp.includes('레이져')) ? '외관+각인 검사' : '외관 검사';
                                    }
                                    return '외관 검사';
                                })();
                                const _inspLabel = _computedInspType === '외관+각인 검사' ? '외관+각인 검사' : '외관검사';
                                // 실공정 존재 여부 (검사 유형 제외)
                                const _hasRealProc = [p.process1,p.process2,p.process3,p.process4].some(pr => pr && !_inspSet.has(pr));
                                // 외관 CVT/CT: 저장값 없으면 마지막 실공정 기준 계산
                                let _aCvt = p.appearanceCvt, _aCt = p.appearanceCt;
                                if (!_aCvt || !_aCt) {
                                    for (let _n = 4; _n >= 1; _n--) {
                                        const _lp = p[`process${_n}`]; if (!_lp || _inspSet.has(_lp)) continue;
                                        const _lv = parseFloat(p[`cvt${_n}`]) || 0;
                                        const _lt = parseFloat(p[`ct${_n}`]) || 0;
                                        if (_lp.includes('레이저') || _lp.includes('레이져')) {
                                            _aCvt = _aCvt || (_lv ? String(Math.round(_lv/2*10)/10) : '');
                                            _aCt  = _aCt  || (_lt ? String(Math.round(_lt/2)) : '');
                                        } else if (_lp === '도장-B') {
                                            _aCvt = _aCvt || '1';
                                            _aCt  = _aCt  || ((_lt && _lv) ? String(Math.round((_lt/_lv)*4)) : '');
                                        }
                                        break;
                                    }
                                }
                                const _inspBadgeStyle = _computedInspType === '외관+각인 검사'
                                    ? 'background:rgba(124,58,237,0.15);color:#7c3aed;border:1px solid rgba(124,58,237,0.4);'
                                    : 'background:rgba(16,185,129,0.15);color:#059669;border:1px solid rgba(16,185,129,0.4);';
                                const _appearBadge = _hasRealProc
                                    ? `<div style="display:flex;align-items:center;gap:4px;flex-shrink:0;white-space:nowrap;"><span class="badge" style="white-space:nowrap;${_inspBadgeStyle}">${_inspLabel}</span> <span style="color:var(--text-muted);">${_aCvt || '-'}|${_aCt || '-'}</span></div>`
                                    : '';
                                return [
                                    _procBadge(p.process1, p.cvt1, p.ct1, 1),
                                    _procBadge(p.process2, p.cvt2, p.ct2, 2),
                                    _procBadge(p.process3, p.cvt3, p.ct3, 3),
                                    _procBadge(p.process4, p.cvt4, p.ct4, 4),
                                    _appearBadge
                                ].filter(Boolean).join('<span class="material-symbols-outlined" style="font-size:14px;color:var(--text-muted);flex-shrink:0;">arrow_forward</span>');
                            })()}
                                                ${![p.process1,p.process2,p.process3,p.process4].some(pr => pr && pr !== '외관 검사' && pr !== '외관+각인 검사') ? '-' : ''}
                                            </div>
                                        </td>
                                        <td style="white-space:nowrap;"><div style="display:flex;flex-wrap:nowrap;gap:4px;">${matBadges}</div></td>
                                        <td><div style="display:flex;flex-direction:column;gap:1px;">${paintBadges}</div></td>
                                        <td style="white-space:nowrap;">
                                            <button class="btn btn-sm btn-outline" onclick="SettingsModule.viewProduct('${p.id}')">보기</button>
                                        </td>
                                    </tr>
                                `;
                }).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
        // 검증 패널은 비동기로 교체 — 탭 진입 시 블로킹 방지
        setTimeout(() => {
            const ph = document.getElementById('productValidationPlaceholder');
            if (ph) ph.outerHTML = buildProductValidationPanel();
        }, 0);
    }

    // 관리 코드 자동 생성 함수 (차종-품명-컬러-NO)
    function generateProductCode(carModel, partName, color) {
        if (!carModel || !partName || !color) return '';

        // 기존 제품 중 같은 차종/품명/컬러 조합 찾기
        const products = Storage.getAll(PRODUCTS_STORE);
        const sameCombo = products.filter(p =>
            p.carModel === carModel &&
            p.partName === partName &&
            p.color === color
        );

        // 다음 번호 = 기존 개수 + 1
        const nextNo = sameCombo.length + 1;
        const noStr = String(nextNo).padStart(3, '0'); // 001, 002...

        // 코드 생성: 차종-품명-컬러-NO (공백 제거)
        const code = `${carModel.replace(/\s+/g, '')}-${partName.replace(/\s+/g, '')}-${color.replace(/\s+/g, '')}-${noStr}`;
        return code;
    }

    // 사출자재 피커 HTML — 차종 필터 + 자재 드롭다운
    function _injMatPickerHTML(idPrefix) {
        const mats = (Storage.getAll(INJECT_MAT_STORE) || [])
            .slice().sort((a, b) =>
                ((a.carModel||'')+(a.injPartName||'')).localeCompare((b.carModel||'')+(b.injPartName||''))
            );
        if (!mats.length) return '';
        const carModels = UIUtils.sortCarModels(mats.map(m => (m.carModel||'').trim()), mats);
        const carOpts = carModels.map(cm =>
            `<option value="${cm.replace(/"/g,'&quot;')}">${cm}</option>`).join('');
        const matOpts = mats.map(m => {
            const label = [m.carModel, m.injPartName, m.injColor ? `(${m.injColor})` : ''].filter(Boolean).join(' / ');
            return `<option value="${(m.id||'').replace(/"/g,'&quot;')}" data-car="${(m.carModel||'').replace(/"/g,'&quot;')}">${label.replace(/</g,'&lt;').replace(/>/g,'&gt;')}</option>`;
        }).join('');
        return `<div style="background:rgba(59,130,246,0.05);border:1px solid rgba(59,130,246,0.25);border-radius:6px;padding:10px 12px;margin-bottom:12px;">
            <div style="font-size:0.78rem;color:var(--accent-blue);font-weight:600;margin-bottom:8px;display:flex;align-items:center;gap:5px;">
                <span class="material-symbols-outlined" style="font-size:15px;">manage_search</span>
                기존 사출자재에서 선택
                <span style="font-weight:400;color:var(--text-muted);font-size:0.72rem;">&nbsp;— 선택 시 아래 항목 자동 채움, 빈 채로 두면 직접 입력</span>
            </div>
            <div class="form-row" style="margin-bottom:0;">
                <div class="form-group">
                    <label class="form-label">차종 필터</label>
                    <select class="form-input" id="${idPrefix}InjPickCarModel"
                        onchange="SettingsModule._filterInjPickList('${idPrefix}')">
                        <option value="">전체</option>
                        ${carOpts}
                    </select>
                </div>
                <div class="form-group" style="flex:2;">
                    <label class="form-label">사출자재 선택</label>
                    <select class="form-input" id="${idPrefix}InjPickSelect"
                        onchange="SettingsModule._applyInjPickMat('${idPrefix}')">
                        <option value="">-- 선택 안 함 (직접 입력) --</option>
                        ${matOpts}
                    </select>
                </div>
            </div>
        </div>`;
    }

    function _filterInjPickList(idPrefix) {
        const carSel = document.getElementById(idPrefix + 'InjPickCarModel');
        const matSel = document.getElementById(idPrefix + 'InjPickSelect');
        if (!carSel || !matSel) return;
        const carVal = carSel.value;
        Array.from(matSel.options).forEach(opt => {
            if (!opt.value) { opt.hidden = false; return; }
            opt.hidden = Boolean(carVal && opt.dataset.car !== carVal);
        });
        matSel.value = '';
        _applyInjPickMat(idPrefix);
    }

    function _applyInjPickMat(idPrefix) {
        const matSel = document.getElementById(idPrefix + 'InjPickSelect');
        if (!matSel) return;
        const matId = matSel.value;
        const mat = matId ? (Storage.getAll(INJECT_MAT_STORE) || []).find(m => m.id === matId) : null;

        const g = id => document.getElementById(id);
        const setField = (id, val, locked) => {
            const el = g(id);
            if (!el) return;
            if (locked) {
                el.value = val || '';
                el.readOnly = true;
                el.style.background = 'var(--bg-secondary)';
                el.style.color = 'var(--text-secondary)';
            } else {
                el.readOnly = false;
                el.style.background = '';
                el.style.color = '';
            }
        };

        const isNew = Boolean(g(idPrefix + 'AutoInjPartName'));
        const f = isNew
            ? { part: idPrefix+'AutoInjPartName', color: idPrefix+'AutoInjColor', sup: idPrefix+'AutoInjSupplier',
                price: idPrefix+'AutoInjPrice', cavity: idPrefix+'AutoInjCavity', weight: idPrefix+'AutoInjWeight',
                linkId: idPrefix+'AutoInjLinkId' }
            : { part: idPrefix+'EditInjPartName_0', color: idPrefix+'EditInjColor_0', sup: idPrefix+'EditInjSupplier_0',
                price: idPrefix+'EditInjPrice_0', cavity: idPrefix+'EditInjCavity_0', weight: idPrefix+'EditInjWeight_0',
                linkId: idPrefix+'EditInjLinkId_0' };

        if (mat) {
            setField(f.part,   mat.injPartName,  true);
            setField(f.color,  mat.injColor,     true);
            setField(f.sup,    mat.supplier,     true);
            setField(f.price,  mat.unitPrice,    true);
            setField(f.cavity, mat.cavityCount,  true);
            setField(f.weight, mat.weight,       true);
            const linkEl = g(f.linkId); if (linkEl) linkEl.value = matId;
        } else {
            [f.part, f.color, f.sup, f.price, f.cavity, f.weight].forEach(id => setField(id, '', false));
            const linkEl = g(f.linkId); if (linkEl) linkEl.value = '';
        }
    }

    function _productFormHTML(p = {}, idPrefix = 'addProd') {
        const _validProcSet = new Set(_processTypes);
        const v = k => {
            const val = p[k] !== undefined ? p[k] : '';
            if (/^process[1-4]$/.test(k)) {
                const normalized = _normalizeProcessAlias(val);
                return _validProcSet.has(normalized) ? normalized : '';
            }
            return val;
        };
        const isEdit = idPrefix === 'editProd';
        const processes = ['', ..._processTypes];
        const processOptions = val => processes.map(proc => `<option value="${proc}" ${val === proc ? 'selected' : ''}>${proc || '선택 안함'}</option>`).join('');

        // 도장-A / 도장-B 컬러 행 초기 표시 여부 (둘 다 있을 때만)
        const _procVals = [v('process1'), v('process2'), v('process3'), v('process4')];
        // 대체 라인: 앞 공정과 둘 중 한 라인에서 작업하는 도장 칸 — 단계 수·2색 판단에서 뺀다
        const _altPossible = n => n >= 2 && _isAltPaintPair(_procVals[n - 2], _procVals[n - 1]);
        // 레이저 공정: C.TIME(총 CT) = 각인기 CT + 지그 로딩/언로딩 시간. 기존 C.TIME만 있는 제품은 총 CT로 그대로 둔다.
        // 구성값이 비어 있는 기존 레이저 제품은 지그 15초 기본값(각인기 CT = C.TIME − 15)을 미리 채워 보여 준다.
        const _laserSplitVals = n => {
            const eng = String(v(`engraveCt${n}`)).trim();
            const jig = String(v(`jigCt${n}`)).trim();
            if (eng !== '' || jig !== '' || !_isLaserProc(_procVals[n - 1])) return { eng, jig, isDefault: false };
            const d = _laserCtDefaults(v(`ct${n}`));
            return d ? { eng: String(d.engraveCt), jig: String(d.jigCt), isDefault: true } : { eng, jig, isDefault: false };
        };
        const _laserSplitRow = n => {
            const sv = _laserSplitVals(n);
            const hasSplit = sv.eng !== '' || sv.jig !== '';
            const hint = sv.isDefault ? `지그 기본값 ${LASER_DEFAULT_JIG_SEC}초 적용 — 저장하면 반영됩니다` : (hasSplit ? '' : '미입력 시 기존 C.TIME을 총 CT·각인기 CT로 사용');
            return `
                <div id="${idPrefix}LaserCtRow${n}" style="display:${_isLaserProc(_procVals[n - 1]) ? 'flex' : 'none'};flex-wrap:wrap;align-items:center;gap:10px;margin:-4px 0 8px;padding:8px 10px;border-radius:8px;background:rgba(124,58,237,0.06);border:1px dashed rgba(124,58,237,0.35);font-size:0.82rem;">
                    <span style="font-weight:700;color:#7c3aed;white-space:nowrap;">제조공정-${n} 레이저 C.TIME 구성</span>
                    <div style="display:flex;align-items:center;gap:4px;">
                        <label class="form-label" style="white-space:nowrap;margin-bottom:0;">각인기 CT</label>
                        <input type="text" class="form-input" id="${idPrefix}EngraveCt${n}" placeholder="예: 35" value="${sv.eng}" style="margin-top:0;width:80px;" oninput="SettingsModule.onLaserCtSplitInput('${idPrefix}', ${n})">
                        <span style="color:var(--text-muted);white-space:nowrap;">sec</span>
                    </div>
                    <span style="color:var(--text-muted);">+</span>
                    <div style="display:flex;align-items:center;gap:4px;">
                        <label class="form-label" style="white-space:nowrap;margin-bottom:0;">지그 로딩/언로딩</label>
                        <input type="text" class="form-input" id="${idPrefix}JigCt${n}" placeholder="예: 15" value="${sv.jig}" style="margin-top:0;width:80px;" oninput="SettingsModule.onLaserCtSplitInput('${idPrefix}', ${n})">
                        <span style="color:var(--text-muted);white-space:nowrap;">sec</span>
                    </div>
                    <span style="color:var(--text-muted);">=</span>
                    <span style="white-space:nowrap;">총 CT(C.TIME) <strong id="${idPrefix}LaserTotalCt${n}" style="color:var(--accent-blue);">${v(`ct${n}`) || '-'}</strong> sec</span>
                    <span id="${idPrefix}LaserCtHint${n}" style="color:var(--text-muted);white-space:nowrap;">${hint}</span>
                </div>`;
        };
        const _seqProcVals = _procVals.filter((proc, i) => !(_altPossible(i + 1) && p['processAlt' + (i + 1)]));
        const _showPaintColorRow = _seqProcVals.includes('도장-A') && _seqProcVals.includes('도장-B');
        const _paintCounts = _seqProcVals.reduce((counts, proc) => {
            if (proc === '도장-A' || proc === '도장-B') counts[proc] = (counts[proc] || 0) + 1;
            return counts;
        }, {});
        const _splitBasicColors = String(v('color') || '').split(/\s*\+\s*/).map(x => x.trim()).filter(Boolean);
        const _repeatedPaintLines = Object.keys(_paintCounts).filter(line => _paintCounts[line] > 1);
        const _stageColorValue = (line, stage) => {
            const key = line === '도장-B' ? `paintColorB${stage}` : `paintColorA${stage}`;
            return v(key) || _splitBasicColors[stage - 1] || '';
        };
        const _repeatedPaintColorHtml = _repeatedPaintLines.length ? `
            <div id="${idPrefix}RepeatedPaintColorRow" class="form-row" style="margin-top:0;">
                ${_repeatedPaintLines.map(line => {
                    const letter = line === '도장-B' ? 'B' : 'A';
                    return [1, 2].map(stage => `
                        <div class="form-group" style="flex:1;">
                            <label class="form-label">${line} ${stage}차 컬러</label>
                            <input type="text" class="form-input" id="${idPrefix}PaintColor${letter}${stage}"
                                placeholder="예: ${stage === 1 ? 'BK' : 'CLEAR'}" value="${_stageColorValue(line, stage)}">
                        </div>
                    `).join('');
                }).join('')}
            </div>` : '';
        const _filledProcs = _seqProcVals.filter(Boolean);
        const _stageTotal = _filledProcs.length + 1; // +1 = 외관검사
        const _stageBg = _stageTotal >= 4 ? '#7c3aed' : _stageTotal === 3 ? 'var(--accent-blue)' : 'var(--accent-green)';

        // 외관 검사 CVT/CTime 기본값 계산 (저장된 값 없을 때만)
        const _calcAppearanceDefaults = () => {
            if (v('appearanceCvt') || v('appearanceCt')) return { cvt: v('appearanceCvt'), ct: v('appearanceCt') };
            // 마지막 공정부터 역순으로 탐색
            for (let n = 4; n >= 1; n--) {
                const proc = v(`process${n}`);
                if (!proc) continue;
                const lcvt = parseFloat(v(`cvt${n}`)) || 0;
                const lct = parseFloat(v(`ct${n}`)) || 0;
                if (proc.includes('레이저') || proc.includes('레이져')) {
                    return {
                        cvt: lcvt ? String(Math.round(lcvt / 2 * 10) / 10) : '',
                        ct: lct ? String(Math.round(lct / 2)) : ''
                    };
                }
                if (proc === '도장-B') {
                    return {
                        cvt: '1',
                        ct: (lct && lcvt) ? String(Math.round((lct / lcvt) * 4)) : ''
                    };
                }
                break; // 다른 공정이면 기본값 없음
            }
            return { cvt: v('appearanceCvt'), ct: v('appearanceCt') };
        };
        const _appDefaults = _calcAppearanceDefaults();
        // 검사 유형 기본값: 저장값 우선, 없으면 마지막 공정 기준 자동 결정
        const _defaultInspType = (() => {
            const stored = v('appearanceInspType');
            if (stored) return stored;
            for (let n = 4; n >= 1; n--) {
                const proc = v(`process${n}`);
                if (!proc) continue;
                return (proc.includes('레이저') || proc.includes('레이져')) ? '외관+각인 검사' : '외관 검사';
            }
            return '외관 검사';
        })();

        // 수정 모드: 이 제품에 연결된 사출 자재 조회
        const linkedInjMats = isEdit
            ? (Storage.getAll(INJECT_MAT_STORE) || []).filter(m => {
                // ID 기반 연결 우선
                if (m.productIds && m.productIds.length > 0)
                    return m.productIds.includes(p.id);
                // 텍스트 기반 fallback (carModel + partName 일치)
                return p.partName && m.carModel === p.carModel && (
                    (m.mfgProductName  || '').trim() === p.partName.trim() ||
                    (m.mfgProductName2 || '').trim() === p.partName.trim()
                );
              })
            : [];

        // 도료 다중 선택 초기 렌더링
        const allPaints = Storage.getAll(PAINT_STORE) || [];
        const formPaintMap = {};
        allPaints.forEach(pm => { if (pm.id) formPaintMap[pm.id] = pm; });
        const _paintProcessTags = _getPaintProcessTagsFromValues(_procVals);
        const initialPaintRows = (p.paintMaterials && p.paintMaterials.length > 0)
            ? p.paintMaterials.map((row, idx, arr) => {
                const mainId = row.mainId || row.paintMaterialId || '';
                const mainPm = mainId ? formPaintMap[mainId] : null;
                const mainPaintSpec = mainPm ? (mainPm.paintSpec || '') : '';
                return {
                    processTag: _resolvePaintProcessTag(row.processTag || row.paintProcess || row.process || '', _paintProcessTags, idx, arr.length),
                    paintSpec:  row.paintSpec || row.typeFilter || mainPaintSpec || '',
                    rowManufacturer: row.rowManufacturer || row.paintMaker || row.manufacturer || (mainPm && mainPm.manufacturer) || '',
                    rowSupplier: row.rowSupplier || '',
                    mainId,
                    hardId:     row.hardId || (_isHardenerNotRequired({ ...row, mainId }, formPaintMap) ? '사용불필요' : ''),
                    thinnerId:  row.thinnerId || ''
                };
            })
            : [{ processTag: _paintProcessTags[0] || '도장-A' }];
        const uniquePaintSuppliers = [...new Set(allPaints.map(p => p.supplier).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
        const initialPaintTableHtml = _paintTableHtml(idPrefix, initialPaintRows, allPaints, '', _paintProcessTags);

        // 기존 제품에서 뽑은 고유 값 목록 — 기본정보 입력란(차종·품명·컬러·납품처)에 datalist로 제공해
        // 기존 값을 먼저 선택하도록 유도하고(오타·표기 불일치 방지), 없으면 직접 입력할 수 있게 한다.
        const _allProdsForLists = Storage.getAll(PRODUCTS_STORE) || [];
        const _distinctVals = (key) => [...new Set(_allProdsForLists
            .map(pr => String(pr[key] == null ? '' : pr[key]).trim())
            .filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
        const _optsHtml = (items) => items.map(x => `<option value="${String(x).replace(/"/g, '&quot;')}"></option>`).join('');
        const _carModelListId = `${idPrefix}CarModelList`;
        const _partNameListId = `${idPrefix}PartNameList`;
        const _colorListId    = `${idPrefix}ColorList`;
        const _customerListId = `${idPrefix}CustomerList`;
        const _basicDatalists = `
            <datalist id="${_carModelListId}">${_optsHtml(_distinctVals('carModel'))}</datalist>
            <datalist id="${_partNameListId}">${_optsHtml(_distinctVals('partName'))}</datalist>
            <datalist id="${_colorListId}">${_optsHtml(_distinctVals('color'))}</datalist>
            <datalist id="${_customerListId}">${_optsHtml(_distinctVals('customer'))}</datalist>
        `;

        return `
            <style>
                #modalBody .form-row {
                    gap: 10px !important;
                    margin-bottom: 8px !important;
                }
                #modalBody .form-group {
                    margin-bottom: 6px !important;
                }
                #modalBody .form-label {
                    font-size: 0.74rem !important;
                    margin-bottom: 4px !important;
                }
                #modalBody .form-input,
                #modalBody .form-select {
                    min-height: 32px !important;
                    height: 32px !important;
                    padding: 5px 10px !important;
                    font-size: 0.82rem !important;
                }
                #modalBody [id$="PartNameHint"] {
                    min-height: 10px !important;
                    margin-top: 2px !important;
                    font-size: 0.68rem !important;
                }
                #modalBody [id$="ProcessContainer"] > div {
                    padding: 5px 8px !important;
                    margin-bottom: 5px !important;
                    gap: 8px !important;
                    border-radius: 6px !important;
                }
                #modalBody [id$="ProcessContainer"] .form-label {
                    width: 76px !important;
                }
                #modalBody [id$="ProcessContainer"] button {
                    height: 32px !important;
                    padding: 0 8px !important;
                }
                #modalBody [id$="PaintList"] table th,
                #modalBody [id$="PaintList"] table td {
                    padding: 4px 6px !important;
                    line-height: 1.2 !important;
                    font-size: 0.74rem !important;
                }
                #modalBody [id$="PaintList"] .form-select {
                    height: 30px !important;
                    min-height: 30px !important;
                    padding: 3px 8px !important;
                    font-size: 0.76rem !important;
                }
                #modalBody [style*="margin:16px 0 12px"],
                #modalBody [style*="margin:20px 0 12px"] {
                    margin-top: 10px !important;
                    margin-bottom: 6px !important;
                    padding-bottom: 5px !important;
                }
            </style>
            <div style="font-weight:600;color:var(--text-primary);margin-bottom:12px;padding-bottom:8px;border-bottom:2px solid var(--accent-blue);">
                <span class="material-symbols-outlined" style="vertical-align:middle;font-size:18px;">category</span>
                기본 정보
            </div>
            ${_basicDatalists}
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">차종 <span style="font-size:0.66rem;font-weight:400;color:var(--text-muted);">(기존 목록에서 선택 · 없으면 입력)</span></label>
                    <input type="text" class="form-input" id="${idPrefix}CarModel" placeholder="예: HMG-A" value="${v('carModel')}"
                        list="${_carModelListId}" autocomplete="off"
                        oninput="SettingsModule.updateLinkedProductOptions('${idPrefix}')">
                </div>
                <div class="form-group">
                    <label class="form-label">품명 <span style="color:var(--accent-red)">*</span> <span style="font-size:0.66rem;font-weight:400;color:var(--text-muted);">(기존 목록에서 선택 · 없으면 입력)</span></label>
                    <input type="text" class="form-input" id="${idPrefix}PartName" placeholder="예: 프론트 범퍼" value="${v('partName')}"
                        list="${_partNameListId}" autocomplete="off"
                        oninput="SettingsModule.updateProductInjInfo('${idPrefix}'); SettingsModule.checkPartNameDuplicate('${idPrefix}');">
                    <div id="${idPrefix}PartNameHint" style="margin-top:4px;font-size:0.76rem;min-height:18px;"></div>
                </div>
                <div class="form-group">
                    <label class="form-label">도장 컬러 <span style="font-size:0.68rem;font-weight:400;color:var(--text-muted);">(공통 기본값 · 기존 목록 선택 가능)</span></label>
                    <input type="text" class="form-input" id="${idPrefix}Color" placeholder="예: 화이트" value="${v('color')}"
                        list="${_colorListId}" autocomplete="off">
                </div>
            </div>
            ${_repeatedPaintColorHtml}
            <div id="${idPrefix}PaintColorRow" class="form-row" style="margin-top:0;display:${_showPaintColorRow ? '' : 'none'};">
                <div class="form-group" style="flex:1;">
                    <label class="form-label" style="display:flex;align-items:center;gap:5px;">
                        <span style="width:9px;height:9px;border-radius:2px;background:var(--accent-blue);display:inline-block;flex-shrink:0;"></span>
                        도장-A 컬러
                        <span style="font-size:0.66rem;font-weight:400;color:var(--text-muted);">미입력 시 공통 컬러 사용</span>
                    </label>
                    <input type="text" class="form-input" id="${idPrefix}PaintColorA" placeholder="예: 하도 그레이" value="${v('paintColorA')}">
                </div>
                <div class="form-group" style="flex:1;">
                    <label class="form-label" style="display:flex;align-items:center;gap:5px;">
                        <span style="width:9px;height:9px;border-radius:2px;background:var(--accent-orange);display:inline-block;flex-shrink:0;"></span>
                        도장-B 컬러
                        <span style="font-size:0.66rem;font-weight:400;color:var(--text-muted);">미입력 시 공통 컬러 사용</span>
                    </label>
                    <input type="text" class="form-input" id="${idPrefix}PaintColorB" placeholder="예: 외관 블랙" value="${v('paintColorB')}">
                </div>
                <div class="form-group" style="flex:1;"></div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">품목구분 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="${idPrefix}ItemType">
                        <option value="" ${!v('itemType') ? 'selected' : ''}>-- 선택 --</option>
                        <option value="양산품" ${v('itemType') === '양산품' ? 'selected' : ''}>양산품</option>
                        <option value="개발품" ${v('itemType') === '개발품' ? 'selected' : ''}>개발품</option>
                        <option value="A/S품" ${ItemType.isAs(v('itemType')) ? 'selected' : ''}>A/S품</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">납품포장용량</label>
                    <input type="text" class="form-input" id="${idPrefix}PackUnit" placeholder="예: 1EA/BOX" value="${v('packUnit')}">
                </div>
                <div class="form-group">
                    <label class="form-label">납품처 <span style="font-size:0.66rem;font-weight:400;color:var(--text-muted);">(기존 목록에서 선택 · 없으면 입력)</span></label>
                    <input type="text" class="form-input" id="${idPrefix}Customer" placeholder="예: 현대모비스" value="${v('customer')}"
                        list="${_customerListId}" autocomplete="off">
                </div>
            </div>

            <!-- 레이져 분리 연결 제품 -->
            ${(function() {
                const allProds = Storage.getAll(PRODUCTS_STORE) || [];
                // 이미 다른 제품의 연결 대상(target)인 제품 ID 맵: targetId → sourceProd
                const targetMap = {};
                allProds.forEach(prod => { if (prod.linkedProductId) targetMap[prod.linkedProductId] = prod; });

                // 현재 제품이 다른 제품의 연결 대상인지 확인 (수정 모드일 때)
                const linkedByProd = isEdit && p.id ? targetMap[p.id] : null;

                if (linkedByProd) {
                    // 읽기 전용: 반대쪽에서 연결한 경우
                    return `<div style="margin:10px 0 8px;padding:10px 14px;background:rgba(109,40,217,0.05);border:1px solid rgba(109,40,217,0.2);border-radius:8px;">
                        <div style="display:flex;align-items:center;gap:8px;">
                            <span class="material-symbols-outlined" style="font-size:16px;color:#7c3aed;">call_split</span>
                            <span style="font-weight:600;font-size:0.82rem;color:#7c3aed;">레이져 단계 납품처 분리 연결</span>
                        </div>
                        <div style="margin-top:6px;padding:6px 10px;background:rgba(109,40,217,0.08);border-radius:6px;font-size:0.82rem;display:flex;align-items:center;gap:6px;">
                            <span class="material-symbols-outlined" style="font-size:14px;color:#7c3aed;">link</span>
                            <span style="color:#7c3aed;font-weight:600;">${linkedByProd.partName}</span>
                            <span style="color:var(--text-muted);">제품과 연결되어 있습니다 (반대쪽에서 설정됨)</span>
                        </div>
                        <input type="hidden" id="${idPrefix}LinkedProductId" value="">
                    </div>`;
                }

                // 연결 가능한 제품 목록: 같은 차종, 자신 제외, 이미 다른 소스의 대상이 아닌 것, 자신의 현재 선택값은 허용
                const curLinkedId = v('linkedProductId');
                const carModelVal = v('carModel');
                const availableProds = allProds
                    .filter(prod => {
                        if (isEdit && prod.id === p.id) return false;       // 자기 자신 제외
                        if (carModelVal && prod.carModel !== carModelVal) return false; // 다른 차종 제외
                        if (targetMap[prod.id] && prod.id !== curLinkedId) return false; // 이미 다른 제품의 대상인 경우 제외 (현재 선택값은 유지)
                        return true;
                    })
                    .sort((a, b) => (a.partName||'').localeCompare(b.partName||'','ko'));

                const hasLink = !!curLinkedId;
                return `<div style="margin:10px 0 8px;padding:10px 14px;background:rgba(109,40,217,0.05);border:1px solid rgba(109,40,217,0.2);border-radius:8px;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;">
                        <input type="checkbox" id="${idPrefix}LinkedEnable"
                            ${hasLink ? 'checked' : ''}
                            onchange="(function(cb){var row=document.getElementById('${idPrefix}LinkedRow');if(row)row.style.display=cb.checked?'':'none';if(!cb.checked){var sel=document.getElementById('${idPrefix}LinkedProductId');if(sel)sel.value='';};})(this)"
                            style="width:15px;height:15px;cursor:pointer;accent-color:#7c3aed;">
                        <span class="material-symbols-outlined" style="font-size:16px;color:#7c3aed;">call_split</span>
                        <span style="font-weight:600;font-size:0.82rem;color:#7c3aed;">레이져 단계 납품처 분리 연결</span>
                        <span style="font-size:0.72rem;color:var(--text-muted);">— 도장까지 같은 제품, 레이져 작업 시 납품처별로 분리 (XFD 1spot 같은 경우)</span>
                    </label>
                    <div id="${idPrefix}LinkedRow" style="margin-top:8px;display:${hasLink ? '' : 'none'};">
                        <label class="form-label">연결 제품 (레이져 분리 대상)</label>
                        <select class="form-select" id="${idPrefix}LinkedProductId" style="font-size:0.82rem;">
                            <option value="">-- 연결 안 함 --</option>
                            ${availableProds.map(prod => `<option value="${prod.id}" ${curLinkedId === prod.id ? 'selected' : ''}>${prod.partName || ''} (${prod.customer || '납품처 없음'})</option>`).join('')}
                        </select>
                    </div>
                </div>`;
            })()}

            <div style="font-weight:600;color:var(--text-primary);margin:16px 0 12px;padding-bottom:8px;border-bottom:2px solid var(--accent-blue);">
                <span class="material-symbols-outlined" style="vertical-align:middle;font-size:18px;">payments</span>
                가격 정보
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">판매가격 (원)</label>
                    <input type="number" class="form-input" id="${idPrefix}SalePrice" placeholder="0" min="0" value="${v('salePrice')}">
                </div>
                <div class="form-group">
                    <label class="form-label">사출매입가 (원)</label>
                    <input type="number" class="form-input" id="${idPrefix}InjectionPrice" placeholder="0" min="0" value="${v('injectionPrice')}">
                </div>
                <div class="form-group">
                    <label class="form-label">제조가격 (원)</label>
                    <input type="number" class="form-input" id="${idPrefix}ManufacturePrice" placeholder="0" min="0" value="${v('manufacturePrice')}">
                </div>
            </div>

            <div style="font-weight:600;color:var(--text-primary);margin:16px 0 12px;padding-bottom:8px;border-bottom:2px solid var(--accent-blue);display:flex;align-items:center;gap:10px;">
                <span class="material-symbols-outlined" style="vertical-align:middle;font-size:18px;">account_tree</span>
                제조 공정 및 사양 (C/T, CVT)
                <span id="${idPrefix}StageCount" style="font-size:0.75rem;font-weight:700;padding:2px 10px;border-radius:20px;background:${_stageBg};color:#fff;">${_stageTotal}단계 제품</span>
            </div>
            
            <div id="${idPrefix}ProcessContainer">
                <!-- 제조공정 Row 1 (항상 노출) -->
                <div id="${idPrefix}Row1" style="background:var(--bg-secondary); padding:10px; border-radius:8px; margin-bottom:8px; display:flex !important; flex-wrap:nowrap; align-items:center; gap:12px;">
                    <div style="display:flex; align-items:center; gap:8px; flex: 0 0 380px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0; width:85px;">제조공정-1 <span style="color:var(--accent-red)">*</span></label>
                        <select class="form-input" id="${idPrefix}Process1" style="margin-top:0;" onchange="SettingsModule.onProductProcessChange('${idPrefix}')">${processOptions(v('process1'))}</select>
                    </div>
                    <div style="display:flex; align-items:center; gap:4px; flex: 0 0 200px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0;">CVT</label>
                        <input type="text" class="form-input" id="${idPrefix}Cvt1" placeholder="예: 1" value="${v('cvt1')}" style="margin-top:0;">
                    </div>
                    <div style="display:flex; align-items:center; gap:4px; flex: 0 0 220px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0;">C.TIME</label>
                        <input type="text" class="form-input" id="${idPrefix}Ct1" placeholder="예: 60" value="${v('ct1')}" style="margin-top:0;" ${(_laserSplitVals(1).eng || _laserSplitVals(1).jig) ? 'readonly title="각인기 CT + 지그 로딩/언로딩 시간으로 자동 계산"' : ''} oninput="SettingsModule.onLaserCtSplitInput('${idPrefix}', 1)">
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">sec</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex: 0 0 160px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0; width:65px;">작업 인원</label>
                        <input type="text" class="form-input" id="${idPrefix}Worker1" placeholder="0" value="${v('worker1') || ({'도장-A':'6','도장-B':'10','레이저':'3','레이져':'3'})[v('process1')] || ''}" style="margin-top:0;width:52px;">
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">명</span>
                    </div>
                    <button type="button" class="btn btn-sm btn-outline" id="${idPrefix}AddBtn2" style="height:38px; padding:0 10px; ${v('process2') || v('process3') ? 'display:none !important;' : ''}" onclick="this.style.setProperty('display', 'none', 'important'); document.getElementById('${idPrefix}Row2').style.setProperty('display', 'flex', 'important');">
                        <span class="material-symbols-outlined" style="font-size:18px;">add</span>
                    </button>
                </div>

                ${_laserSplitRow(1)}

                <!-- 제조공정 Row 2 (동적 노출 - 데이터가 있을 때만 flex) -->
                <div id="${idPrefix}Row2" style="background:var(--bg-secondary); padding:10px; border-radius:8px; margin-bottom:8px; display:${v('process2') ? 'flex' : 'none'} !important; flex-wrap:nowrap; align-items:center; gap:12px;">
                    <div style="display:flex; align-items:center; gap:8px; flex: 0 0 380px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0; width:85px;">제조공정-2</label>
                        <select class="form-input" id="${idPrefix}Process2" style="margin-top:0;" onchange="SettingsModule.onProductProcessChange('${idPrefix}')">${processOptions(v('process2'))}</select>
                    </div>
                    <div style="display:flex; align-items:center; gap:4px; flex: 0 0 200px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0;">CVT</label>
                        <input type="text" class="form-input" id="${idPrefix}Cvt2" placeholder="예: 1" value="${v('cvt2')}" style="margin-top:0;">
                    </div>
                    <div style="display:flex; align-items:center; gap:4px; flex: 0 0 220px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0;">C.TIME</label>
                        <input type="text" class="form-input" id="${idPrefix}Ct2" placeholder="예: 60" value="${v('ct2')}" style="margin-top:0;" ${(_laserSplitVals(2).eng || _laserSplitVals(2).jig) ? 'readonly title="각인기 CT + 지그 로딩/언로딩 시간으로 자동 계산"' : ''} oninput="SettingsModule.onLaserCtSplitInput('${idPrefix}', 2)">
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">sec</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex: 0 0 160px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0; width:65px;">작업 인원</label>
                        <input type="text" class="form-input" id="${idPrefix}Worker2" placeholder="0" value="${v('worker2') || ({'도장-A':'6','도장-B':'10','레이저':'3','레이져':'3'})[v('process2')] || ''}" style="margin-top:0;width:52px;">
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">명</span>
                    </div>
                    <label id="${idPrefix}AltWrap2" title="앞 공정과 둘 중 한 라인에서 작업 (예: 도장-B 또는 도장-A)" style="display:${_altPossible(2) ? 'flex' : 'none'};align-items:center;gap:4px;white-space:nowrap;font-size:0.8rem;font-weight:600;color:#7c3aed;cursor:pointer;">
                        <input type="checkbox" id="${idPrefix}Alt2" ${_altPossible(2) && p.processAlt2 ? 'checked' : ''} onchange="SettingsModule.onProductProcessChange('${idPrefix}')">
                        제조공정-1 대체 라인
                    </label>
                    <div style="display:flex;gap:4px;">
                        <button type="button" class="btn btn-sm btn-outline" id="${idPrefix}AddBtn3" style="height:38px; padding:0 10px; ${v('process3') ? 'display:none !important;' : ''}" onclick="this.style.setProperty('display', 'none', 'important'); document.getElementById('${idPrefix}Row3').style.setProperty('display', 'flex', 'important');">
                            <span class="material-symbols-outlined" style="font-size:18px;">add</span>
                        </button>
                        <button type="button" class="btn btn-sm btn-danger" style="height:38px; padding:0 10px;" onclick="SettingsModule.removeProcessRow('${idPrefix}', 2)">
                            <span class="material-symbols-outlined" style="font-size:18px;">remove</span>
                        </button>
                    </div>
                </div>

                ${_laserSplitRow(2)}

                <!-- 제조공정 Row 3 (동적 노출 - 데이터가 있을 때만 flex) -->
                <div id="${idPrefix}Row3" style="background:var(--bg-secondary); padding:10px; border-radius:8px; margin-bottom:8px; display:${v('process3') ? 'flex' : 'none'} !important; flex-wrap:nowrap; align-items:center; gap:12px;">
                    <div style="display:flex; align-items:center; gap:8px; flex: 0 0 380px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0; width:85px;">제조공정-3</label>
                        <select class="form-input" id="${idPrefix}Process3" style="margin-top:0;" onchange="SettingsModule.onProductProcessChange('${idPrefix}')">${processOptions(v('process3'))}</select>
                    </div>
                    <div style="display:flex; align-items:center; gap:4px; flex: 0 0 200px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0;">CVT</label>
                        <input type="text" class="form-input" id="${idPrefix}Cvt3" placeholder="예: 1" value="${v('cvt3')}" style="margin-top:0;">
                    </div>
                    <div style="display:flex; align-items:center; gap:4px; flex: 0 0 220px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0;">C.TIME</label>
                        <input type="text" class="form-input" id="${idPrefix}Ct3" placeholder="예: 60" value="${v('ct3')}" style="margin-top:0;" ${(_laserSplitVals(3).eng || _laserSplitVals(3).jig) ? 'readonly title="각인기 CT + 지그 로딩/언로딩 시간으로 자동 계산"' : ''} oninput="SettingsModule.onLaserCtSplitInput('${idPrefix}', 3)">
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">sec</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex: 0 0 160px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0; width:65px;">작업 인원</label>
                        <input type="text" class="form-input" id="${idPrefix}Worker3" placeholder="0" value="${v('worker3') || ({'도장-A':'6','도장-B':'10','레이저':'3','레이져':'3'})[v('process3')] || ''}" style="margin-top:0;width:52px;">
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">명</span>
                    </div>
                    <label id="${idPrefix}AltWrap3" title="앞 공정과 둘 중 한 라인에서 작업 (예: 도장-B 또는 도장-A)" style="display:${_altPossible(3) ? 'flex' : 'none'};align-items:center;gap:4px;white-space:nowrap;font-size:0.8rem;font-weight:600;color:#7c3aed;cursor:pointer;">
                        <input type="checkbox" id="${idPrefix}Alt3" ${_altPossible(3) && p.processAlt3 ? 'checked' : ''} onchange="SettingsModule.onProductProcessChange('${idPrefix}')">
                        제조공정-2 대체 라인
                    </label>
                    <div style="display:flex;gap:4px;">
                        <button type="button" class="btn btn-sm btn-outline" id="${idPrefix}AddBtn4" style="height:38px; padding:0 10px; ${v('process4') ? 'display:none !important;' : ''}" onclick="this.style.setProperty('display', 'none', 'important'); document.getElementById('${idPrefix}Row4').style.setProperty('display', 'flex', 'important');">
                            <span class="material-symbols-outlined" style="font-size:18px;">add</span>
                        </button>
                        <button type="button" class="btn btn-sm btn-danger" style="height:38px; padding:0 10px;" onclick="SettingsModule.removeProcessRow('${idPrefix}', 3)">
                            <span class="material-symbols-outlined" style="font-size:18px;">remove</span>
                        </button>
                    </div>
                </div>

                ${_laserSplitRow(3)}

                <!-- 제조공정 Row 4 (동적 노출 - 데이터가 있을 때만 flex) -->
                <div id="${idPrefix}Row4" style="background:var(--bg-secondary); padding:10px; border-radius:8px; margin-bottom:8px; display:${v('process4') ? 'flex' : 'none'} !important; flex-wrap:nowrap; align-items:center; gap:12px;">
                    <div style="display:flex; align-items:center; gap:8px; flex: 0 0 380px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0; width:85px;">제조공정-4</label>
                        <select class="form-input" id="${idPrefix}Process4" style="margin-top:0;" onchange="SettingsModule.onProductProcessChange('${idPrefix}')">${processOptions(v('process4'))}</select>
                    </div>
                    <div style="display:flex; align-items:center; gap:4px; flex: 0 0 200px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0;">CVT</label>
                        <input type="text" class="form-input" id="${idPrefix}Cvt4" placeholder="예: 1" value="${v('cvt4')}" style="margin-top:0;">
                    </div>
                    <div style="display:flex; align-items:center; gap:4px; flex: 0 0 220px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0;">C.TIME</label>
                        <input type="text" class="form-input" id="${idPrefix}Ct4" placeholder="예: 60" value="${v('ct4')}" style="margin-top:0;" ${(_laserSplitVals(4).eng || _laserSplitVals(4).jig) ? 'readonly title="각인기 CT + 지그 로딩/언로딩 시간으로 자동 계산"' : ''} oninput="SettingsModule.onLaserCtSplitInput('${idPrefix}', 4)">
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">sec</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex: 0 0 160px;">
                        <label class="form-label" style="white-space:nowrap; margin-bottom:0; width:65px;">작업 인원</label>
                        <input type="text" class="form-input" id="${idPrefix}Worker4" placeholder="0" value="${v('worker4') || ({'도장-A':'6','도장-B':'10','레이저':'3','레이져':'3'})[v('process4')] || ''}" style="margin-top:0;width:52px;">
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">명</span>
                    </div>
                    <label id="${idPrefix}AltWrap4" title="앞 공정과 둘 중 한 라인에서 작업 (예: 도장-B 또는 도장-A)" style="display:${_altPossible(4) ? 'flex' : 'none'};align-items:center;gap:4px;white-space:nowrap;font-size:0.8rem;font-weight:600;color:#7c3aed;cursor:pointer;">
                        <input type="checkbox" id="${idPrefix}Alt4" ${_altPossible(4) && p.processAlt4 ? 'checked' : ''} onchange="SettingsModule.onProductProcessChange('${idPrefix}')">
                        제조공정-3 대체 라인
                    </label>
                    <button type="button" class="btn btn-sm btn-danger" style="height:38px; padding:0 10px;" onclick="SettingsModule.removeProcessRow('${idPrefix}', 4)">
                        <span class="material-symbols-outlined" style="font-size:18px;">remove</span>
                    </button>
                </div>
                ${_laserSplitRow(4)}
            </div>

            <div style="background:rgba(16,185,129,0.06);border:1px solid rgba(16,185,129,0.22);border-radius:8px;padding:10px;margin:8px 0 12px;">
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;flex-wrap:wrap;">
                    <div style="display:flex;align-items:center;gap:6px;color:var(--text-primary);font-weight:700;font-size:0.86rem;">
                        <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-green);">visibility</span>
                        외관 검사 기초 정보
                        <span style="font-size:0.74rem;font-weight:400;color:var(--text-muted);">수동 검사 공정의 작업 효율 판단용 · 외관검사 <strong>예상 검사 시간</strong> 산출 기준</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:14px;margin-left:8px;">
                        <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:0.84rem;font-weight:600;">
                            <input type="radio" name="${idPrefix}AppearanceInspType" value="외관 검사"
                                ${_defaultInspType === '외관 검사' ? 'checked' : ''}
                                style="accent-color:var(--accent-green);width:15px;height:15px;cursor:pointer;">
                            외관 검사
                        </label>
                        <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:0.84rem;font-weight:600;color:#7c3aed;">
                            <input type="radio" name="${idPrefix}AppearanceInspType" value="외관+각인 검사"
                                ${_defaultInspType === '외관+각인 검사' ? 'checked' : ''}
                                style="accent-color:#7c3aed;width:15px;height:15px;cursor:pointer;">
                            외관+각인 검사
                        </label>
                    </div>
                </div>
                <div style="display:flex;align-items:center;gap:12px;flex-wrap:nowrap;">
                    <div style="display:flex;align-items:center;gap:4px;flex:0 0 220px;">
                        <label class="form-label" style="white-space:nowrap;margin-bottom:0;">CVT</label>
                        <input type="text" class="form-input" id="${idPrefix}AppearanceCvt" placeholder="예: 1" value="${_appDefaults.cvt}" style="margin-top:0;">
                    </div>
                    <div style="display:flex;align-items:center;gap:4px;flex:0 0 240px;">
                        <label class="form-label" style="white-space:nowrap;margin-bottom:0;">C.TIME</label>
                        <input type="text" class="form-input" id="${idPrefix}AppearanceCt" placeholder="예: 60" value="${_appDefaults.ct}" style="margin-top:0;">
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">sec</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;flex:0 0 200px;">
                        <label class="form-label" style="white-space:nowrap;margin-bottom:0;width:70px;">검사 인원</label>
                        <span style="font-weight:700;">1</span>
                        <span style="font-size:0.78rem;color:var(--text-muted);white-space:nowrap;">명 (1인 기준 CVT/C.TIME)</span>
                    </div>
                </div>
            </div>

            <input type="hidden" id="${idPrefix}Code" value="${v('code')}">

            <!-- 도료 정보 섹션 -->
            <div style="font-weight:600;color:var(--text-primary);margin:20px 0 12px;padding-bottom:8px;border-bottom:2px solid var(--accent-blue);display:flex;align-items:center;">
                <span class="material-symbols-outlined" style="vertical-align:middle;font-size:18px;">water_drop</span>
                <span style="margin-left:4px;">도료 정보</span>
                <span style="font-size:0.75rem;font-weight:400;color:var(--text-muted);margin-left:8px;">도료 유형 먼저 선택 후 도료를 선택하세요 (복수 추가 가능)</span>
            </div>
            <div id="${idPrefix}PaintList">
                ${initialPaintTableHtml}
            </div>
            <button type="button" onclick="SettingsModule.addProductPaintRow('${idPrefix}')"
                style="display:inline-flex;align-items:center;gap:4px;padding:5px 14px;border:1px dashed var(--accent-blue);border-radius:6px;background:transparent;color:var(--accent-blue);cursor:pointer;font-size:0.82rem;margin-bottom:12px;">
                <span class="material-symbols-outlined" style="font-size:15px;">add</span> 도료 추가
            </button>


            ${isEdit ? `
            <!-- ─── 수정 모드: 사출 자재 정보 표시 + 수정/등록 ──────── -->
            <div style="font-weight:600;color:var(--text-primary);margin:20px 0 10px;padding-bottom:8px;border-bottom:2px solid var(--accent-blue);display:flex;align-items:center;justify-content:space-between;">
                <div>
                    <span class="material-symbols-outlined" style="vertical-align:middle;font-size:18px;">precision_manufacturing</span>
                    사출 자재 정보
                    ${linkedInjMats.length === 0 ? `<span style="margin-left:8px;font-size:0.72rem;background:rgba(217,119,6,0.15);color:#b45309;border:1px solid rgba(217,119,6,0.4);border-radius:4px;padding:1px 7px;">⚠ 미연결</span>` : ''}
                </div>
                <button type="button" id="${idPrefix}InjEditBtn"
                    onclick="document.getElementById('${idPrefix}InjViewMode').style.display='none';
                             document.getElementById('${idPrefix}InjEditMode').style.display='block';
                             this.style.display='none';"
                    style="display:${linkedInjMats.length > 0 ? 'flex' : 'none'};align-items:center;gap:5px;padding:5px 14px;border:1px solid var(--accent-blue);border-radius:6px;background:transparent;color:var(--accent-blue);cursor:pointer;font-size:0.82rem;font-weight:600;">
                    <span class="material-symbols-outlined" style="font-size:16px;">edit</span> 수정
                </button>
            </div>

            <!-- 읽기 모드 (기본, 연결된 자재 있을 때만) -->
            <div id="${idPrefix}InjViewMode" style="margin-bottom:12px;display:${linkedInjMats.length > 0 ? 'block' : 'none'};">
                <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;">
                <table style="width:100%;border-collapse:collapse;font-size:0.82rem;">
                    <thead><tr style="background:var(--bg-secondary);">
                        <th style="padding:7px 12px;text-align:left;font-weight:600;color:var(--text-secondary);border-bottom:1px solid var(--border-color);">사출 부품명</th>
                        <th style="padding:7px 12px;text-align:left;font-weight:600;color:var(--text-secondary);border-bottom:1px solid var(--border-color);">사출 컬러</th>
                        <th style="padding:7px 12px;text-align:left;font-weight:600;color:var(--text-secondary);border-bottom:1px solid var(--border-color);">생산처</th>
                        <th style="padding:7px 12px;text-align:right;font-weight:600;color:var(--text-secondary);border-bottom:1px solid var(--border-color);">단가</th>
                        <th style="padding:7px 12px;text-align:right;font-weight:600;color:var(--text-secondary);border-bottom:1px solid var(--border-color);">캐비티</th>
                        <th style="padding:7px 12px;text-align:right;font-weight:600;color:var(--text-secondary);border-bottom:1px solid var(--border-color);">중량(g)</th>
                    </tr></thead>
                    <tbody>
                        ${linkedInjMats.map(m => `
                        <tr style="border-top:1px solid var(--border-color);">
                            <td style="padding:7px 12px;font-weight:600;">${m.injPartName || '-'}</td>
                            <td style="padding:7px 12px;">${m.injColor || '-'}</td>
                            <td style="padding:7px 12px;">${m.supplier || '-'}</td>
                            <td style="padding:7px 12px;text-align:right;">${m.unitPrice ? Number(m.unitPrice).toLocaleString()+'원' : '-'}</td>
                            <td style="padding:7px 12px;text-align:right;">${m.cavityCount || '-'}</td>
                            <td style="padding:7px 12px;text-align:right;">${m.weight || '-'}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>
                </div>
            </div>

            <!-- 편집 모드: 자재 있으면 수정 버튼 클릭 후 표시, 없으면 바로 표시 -->
            <div id="${idPrefix}InjEditMode" style="display:${linkedInjMats.length === 0 ? 'block' : 'none'};margin-bottom:12px;">
                <input type="hidden" id="${idPrefix}InjEditCount" value="${linkedInjMats.length > 0 ? linkedInjMats.length : 1}">
                ${linkedInjMats.length > 0 ? linkedInjMats.map((m, i) => `
                <input type="hidden" id="${idPrefix}EditInjId_${i}" value="${m.id}">
                <div style="background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:8px;padding:12px;${i > 0 ? 'margin-top:8px;' : ''}">
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                        <div style="font-size:0.75rem;color:var(--text-muted);font-weight:600;">${linkedInjMats.length > 1 ? `자재 ${i+1}` : '사출자재'}</div>
                        <button type="button"
                            onclick="SettingsModule._unlinkInjMat('${m.id}', '${p.id}')"
                            style="display:flex;align-items:center;gap:3px;padding:3px 10px;border:1px solid var(--accent-red);border-radius:5px;background:transparent;color:var(--accent-red);cursor:pointer;font-size:0.75rem;">
                            <span class="material-symbols-outlined" style="font-size:14px;">link_off</span> 연결 해제
                        </button>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label class="form-label">사출 부품명(금형명)</label>
                            <input type="text" class="form-input" id="${idPrefix}EditInjPartName_${i}" value="${(m.injPartName||'').replace(/"/g,'&quot;')}">
                        </div>
                        <div class="form-group">
                            <label class="form-label">사출 컬러</label>
                            <input type="text" class="form-input" id="${idPrefix}EditInjColor_${i}" value="${(m.injColor||'').replace(/"/g,'&quot;')}">
                        </div>
                        <div class="form-group">
                            <label class="form-label">생산처</label>
                            <input type="text" class="form-input" id="${idPrefix}EditInjSupplier_${i}" value="${(m.supplier||'').replace(/"/g,'&quot;')}">
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label class="form-label">단가 (원)</label>
                            <input type="number" class="form-input" id="${idPrefix}EditInjPrice_${i}" value="${m.unitPrice||''}" min="0">
                        </div>
                        <div class="form-group">
                            <label class="form-label">캐비티 수</label>
                            <input type="number" class="form-input" id="${idPrefix}EditInjCavity_${i}" value="${m.cavityCount||''}" min="1">
                        </div>
                        <div class="form-group">
                            <label class="form-label">중량 (g)</label>
                            <input type="number" class="form-input" id="${idPrefix}EditInjWeight_${i}" value="${m.weight||''}" min="0">
                        </div>
                    </div>
                </div>`).join('') : `
                <!-- 사출자재 없음 → 기존 선택 or 신규 등록 -->
                <input type="hidden" id="${idPrefix}EditInjId_0" value="">
                <input type="hidden" id="${idPrefix}EditInjLinkId_0" value="">
                <div style="background:rgba(217,119,6,0.05);border:1px dashed rgba(217,119,6,0.5);border-radius:8px;padding:12px;">
                    <div style="font-size:0.78rem;color:#b45309;margin-bottom:10px;font-weight:600;">
                        ⚠ 연결된 사출자재가 없습니다 — 기존 자재를 선택하거나 아래에 직접 입력하세요
                    </div>
                    ${_injMatPickerHTML(idPrefix)}
                    <div class="form-row">
                        <div class="form-group">
                            <label class="form-label">사출 부품명(금형명)</label>
                            <input type="text" class="form-input" id="${idPrefix}EditInjPartName_0" placeholder="예: KNOB LED">
                        </div>
                        <div class="form-group">
                            <label class="form-label">사출 컬러</label>
                            <input type="text" class="form-input" id="${idPrefix}EditInjColor_0" placeholder="예: GRAY">
                        </div>
                        <div class="form-group">
                            <label class="form-label">생산처</label>
                            <input type="text" class="form-input" id="${idPrefix}EditInjSupplier_0" placeholder="예: (주)협력사">
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label class="form-label">단가 (원)</label>
                            <input type="number" class="form-input" id="${idPrefix}EditInjPrice_0" placeholder="0" min="0">
                        </div>
                        <div class="form-group">
                            <label class="form-label">캐비티 수</label>
                            <input type="number" class="form-input" id="${idPrefix}EditInjCavity_0" placeholder="1" min="1">
                        </div>
                        <div class="form-group">
                            <label class="form-label">중량 (g)</label>
                            <input type="number" class="form-input" id="${idPrefix}EditInjWeight_0" placeholder="0" min="0">
                        </div>
                    </div>
                    <div style="font-size:0.73rem;color:var(--text-muted);margin-top:4px;">
                        ※ 부품명만 입력해도 사출자재가 자동 등록됩니다. 비워두면 등록되지 않습니다.
                    </div>
                </div>`}
                ${linkedInjMats.length > 0 ? `<div style="font-size:0.73rem;color:var(--text-muted);margin-top:6px;">
                    ※ 제작품목명은 자동으로 현재 "품명"으로 유지됩니다. 원재료 등은 <strong>사출자재</strong> 탭에서 수정하세요.
                </div>` : ''}
            </div>

            ` : `
            <!-- ─── 신규 모드: 사출 자재 동시 등록 ──────────────── -->
            <div style="font-weight:600;color:var(--text-primary);margin:20px 0 10px;padding-bottom:8px;border-bottom:2px solid #34d399;display:flex;align-items:center;justify-content:space-between;">
                <div>
                    <span class="material-symbols-outlined" style="vertical-align:middle;font-size:18px;color:#34d399;">add_link</span>
                    사출 자재 연동 등록
                    <span style="font-size:0.72rem;font-weight:400;color:var(--text-muted);margin-left:8px;">저장 시 사출 자재를 함께 등록합니다</span>
                </div>
                <label style="display:flex;align-items:center;gap:6px;font-size:0.85rem;font-weight:500;cursor:pointer;color:var(--text-secondary);">
                    <input type="checkbox" id="${idPrefix}AutoInjEnabled" checked
                        onchange="document.getElementById('${idPrefix}AutoInjSection').style.display=this.checked?'block':'none'">
                    자동 등록
                </label>
            </div>
            <div id="${idPrefix}AutoInjSection" style="display:block;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:8px;padding:14px;margin-bottom:16px;">
                <div style="font-size:0.78rem;color:var(--text-secondary);background:rgba(52,211,153,0.1);border-radius:6px;padding:8px 12px;margin-bottom:12px;line-height:1.5;">
                    <span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;color:#34d399;">info</span>
                    <strong>제작품목명</strong>은 위 <strong>"품명"</strong>으로 자동 설정됩니다 — 이름 일치가 보장되어 창고 예약 집계가 정확해집니다.
                </div>
                <input type="hidden" id="${idPrefix}AutoInjLinkId" value="">
                ${_injMatPickerHTML(idPrefix)}
                <div class="form-row">
                    <div class="form-group">
                        <label class="form-label">사출 부품명(금형명) <span style="color:var(--accent-red)">*</span></label>
                        <input type="text" class="form-input" id="${idPrefix}AutoInjPartName" placeholder="예: FRONT BUMPER">
                    </div>
                    <div class="form-group">
                        <label class="form-label">사출 컬러</label>
                        <input type="text" class="form-input" id="${idPrefix}AutoInjColor" placeholder="예: Black, White">
                    </div>
                    <div class="form-group">
                        <label class="form-label">생산처</label>
                        <input type="text" class="form-input" id="${idPrefix}AutoInjSupplier" placeholder="예: (주)우성">
                    </div>
                </div>
                <div class="form-row">
                    <div class="form-group">
                        <label class="form-label">단가 (원)</label>
                        <input type="number" class="form-input" id="${idPrefix}AutoInjPrice" placeholder="0" min="0">
                    </div>
                    <div class="form-group">
                        <label class="form-label">캐비티 수</label>
                        <input type="number" class="form-input" id="${idPrefix}AutoInjCavity" placeholder="예: 4" min="1">
                    </div>
                    <div class="form-group">
                        <label class="form-label">중량 (g)</label>
                        <input type="number" class="form-input" id="${idPrefix}AutoInjWeight" placeholder="예: 1250" min="0">
                    </div>
                </div>
                <div style="font-size:0.73rem;color:var(--text-muted);margin-top:4px;">
                    ※ 원재료·캐비티 등 추가 정보는 저장 후 <strong>사출자재</strong> 탭에서 수정할 수 있습니다.
                </div>
            </div>
            `}
        `;
    }

    // 품명/차종/컬러 입력 시 제품코드를 자동 생성하는 리스너를 연결한다. (추가/템플릿 불러오기 공용)
    function _wireProductCodeGen(idPrefix) {
        const upd = () => {
            const cm = (document.getElementById(`${idPrefix}CarModel`) || {}).value.trim();
            const pn = (document.getElementById(`${idPrefix}PartName`) || {}).value.trim();
            const cl = (document.getElementById(`${idPrefix}Color`) || {}).value.trim();
            const codeEl = document.getElementById(`${idPrefix}Code`);
            if (codeEl) codeEl.value = (cm && pn && cl) ? generateProductCode(cm, pn, cl) : '';
        };
        [`${idPrefix}CarModel`, `${idPrefix}PartName`, `${idPrefix}Color`].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('input', upd);
        });
        return upd;
    }

    // 템플릿 불러오기용 "품명" select의 옵션 HTML — 선택된 차종에 속한 제품만 나열
    function _templatePartNameOptionsHtml(carModel) {
        if (!carModel) return `<option value="">-- 차종 먼저 선택 --</option>`;
        const list = (Storage.getAll(PRODUCTS_STORE) || [])
            .filter(pr => (pr.carModel || '') === carModel)
            .sort((a, b) => (a.partName || '').localeCompare(b.partName || '', 'ko') || (a.color || '').localeCompare(b.color || '', 'ko'));
        if (list.length === 0) return `<option value="">-- 해당 차종의 제품 없음 --</option>`;
        return `<option value="">-- 품명 선택 --</option>` +
            list.map(pr => `<option value="${pr.id}">${pr.partName || '-'}${pr.color ? ' · ' + pr.color : ''}</option>`).join('');
    }

    // 템플릿 불러오기: 차종 select 변경 시 품명 select 옵션을 다시 채운다.
    function onTemplateCarModelChange(idPrefix) {
        const carSel = document.getElementById(`${idPrefix}TemplateCarModel`);
        const partSel = document.getElementById(`${idPrefix}TemplatePartName`);
        if (!carSel || !partSel) return;
        partSel.innerHTML = _templatePartNameOptionsHtml(carSel.value);
    }

    // prefill: { carModel, partName, color } — 선택적으로 초기값 주입
    function openAddProductModal(prefill) {
        const init = prefill || {};
        const _templateCarModels = [...new Set((Storage.getAll(PRODUCTS_STORE) || []).map(pr => pr.carModel).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'ko'));
        const _templateCarModelOptions = _templateCarModels.map(cm => `<option value="${cm}">${cm}</option>`).join('');

        const templateBarHtml = `
            <div style="background:#eff6ff;border:1px solid var(--accent-blue);border-radius:8px;padding:10px 14px;margin-bottom:14px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="color:var(--accent-blue);font-size:20px;">content_copy</span>
                <span style="font-size:0.82rem;font-weight:600;white-space:nowrap;">다른 제품 정보 불러오기</span>
                <select class="form-select" id="addProdTemplateCarModel" style="width:150px;height:32px;" onchange="SettingsModule.onTemplateCarModelChange('addProd')">
                    <option value="">-- 차종 선택 --</option>
                    ${_templateCarModelOptions}
                </select>
                <select class="form-select" id="addProdTemplatePartName" style="flex:1;min-width:200px;height:32px;">
                    <option value="">-- 차종 먼저 선택 --</option>
                </select>
                <button type="button" class="btn btn-sm btn-primary" onclick="SettingsModule.loadProductTemplate('addProd')">불러오기</button>
                <span style="font-size:0.7rem;color:var(--text-muted);width:100%;">차종·품명은 그대로 두고, 나머지 항목만 선택한 제품 값으로 채워집니다.</span>
            </div>
        `;

        UIUtils.showModal({ title: '제품 추가', body: templateBarHtml + `<div id="addProdFormBody">${_productFormHTML({}, 'addProd')}</div>`, footer: `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.saveProduct()">추가</button>
        `, size: 'xxxl', noBackdropClose: true });

        setTimeout(async () => {
            // ── 기본 정보: injPartName/injColor 경유 시 공란 유지 ──
            const fromInjMat = !!(init.injPartName || init.injColor);
            if (!fromInjMat) {
                // 일반 prefill (검증 패널 외 경로) — 기존 동작 유지
                if (init.carModel) { const el = document.getElementById('addProdCarModel'); if (el) el.value = init.carModel; }
                if (init.partName) { const el = document.getElementById('addProdPartName'); if (el) el.value = init.partName; }
                if (init.color)    { const el = document.getElementById('addProdColor');    if (el) el.value = init.color; }
            }

            const upd = _wireProductCodeGen('addProd');
            if (!fromInjMat && (init.carModel || init.partName || init.color)) upd();
            if (!fromInjMat && init.partName) SettingsModule.checkPartNameDuplicate('addProd');

            // ── 사출자재 연동 등록 섹션만 자동 활성화·입력 ────────
            if (fromInjMat) {
                const chk = document.getElementById('addProdAutoInjEnabled');
                const sec = document.getElementById('addProdAutoInjSection');
                if (chk) { chk.checked = true; }
                if (sec) { sec.style.display = 'block'; }

                const pnEl = document.getElementById('addProdAutoInjPartName');
                const clEl = document.getElementById('addProdAutoInjColor');
                if (pnEl && init.injPartName) pnEl.value = init.injPartName;
                if (clEl && init.injColor)    clEl.value = init.injColor;
            }
        }, 100);
    }

    // 다른 제품의 정보를 "제품 추가" 폼에 템플릿으로 불러온다.
    // 차종/품명은 현재 입력값을 그대로 유지하고, 나머지 항목(컬러·가격·제조공정·도료 등)만 선택한 제품 값으로 채운다.
    // id/code/생성일시는 제외해 새 제품으로 저장되게 한다.
    function loadProductTemplate(idPrefix) {
        const partSel = document.getElementById(`${idPrefix}TemplatePartName`);
        const srcId = partSel ? partSel.value : '';
        if (!srcId) { UIUtils.toast('불러올 품명을 선택하세요.', 'warning'); return; }

        const src = Storage.getById(PRODUCTS_STORE, srcId);
        if (!src) { UIUtils.toast('제품 정보를 찾을 수 없습니다.', 'error'); return; }

        // 주의: UIUtils.confirm()은 이 모달과 같은 단일 오버레이를 재사용해 accept 시 closeModal()을 호출하므로,
        // 이 모달(제품 추가) 안에서 사용하면 모달 자체가 닫혀버린다. 별도 확인 없이 바로 불러온다.
        const curCarModel = (document.getElementById(`${idPrefix}CarModel`) || {}).value || '';
        const curPartName = (document.getElementById(`${idPrefix}PartName`) || {}).value || '';

        const clone = { ...src };
        delete clone.id;
        delete clone.code;
        delete clone.createdAt;
        delete clone.updatedAt;
        clone.carModel = curCarModel;
        clone.partName = curPartName;

        const body = document.getElementById(`${idPrefix}FormBody`);
        if (body) {
            body.innerHTML = _productFormHTML(clone, idPrefix);

            const upd = _wireProductCodeGen(idPrefix);
            upd();
            if (curPartName) SettingsModule.checkPartNameDuplicate(idPrefix);

            UIUtils.toast('제품 정보를 불러왔습니다. 차종·품명을 입력한 뒤 저장하세요.', 'success');
        }
    }

    // ─── 도료 다중 선택 헬퍼 ───────────────────────────────────────

    function _normalizePaintProcessTag(value) {
        const text = String(value || '').trim().replace(/\s+/g, '');
        if (!text) return '';
        if (/도장-?B/i.test(text)) return '도장-B';
        if (/도장-?A/i.test(text)) return '도장-A';
        return '';
    }

    function _getPaintProcessTagsFromValues(values) {
        const tags = [];
        (values || []).forEach(value => {
            const tag = _normalizePaintProcessTag(value);
            if (tag && !tags.includes(tag)) tags.push(tag);
        });
        return tags;
    }

    function _resolvePaintProcessTag(value, options, rowIdx = 0, rowCount = 0) {
        const validOptions = (options && options.length) ? options : ['도장-A', '도장-B'];
        const tag = _normalizePaintProcessTag(value);
        if (tag && validOptions.includes(tag)) return tag;
        if (validOptions.length === 1) return validOptions[0];
        if (rowCount > 1 && rowIdx >= Math.ceil(rowCount / 2) && validOptions.includes('도장-B')) return '도장-B';
        return validOptions[0];
    }

    function _normalizePaintMaterialType(value) {
        const text = String(value || '').trim().replace(/\s+/g, '').toLowerCase();
        if (!text) return '';
        if (text.includes('주제') || text.includes('base') || text.includes('main')) return 'main';
        if (text.includes('경화') || text.includes('hardener') || text.includes('catalyst')) return 'hardener';
        // '신나'는 '신너'의 관용 표기(예: "DR-705 신나(지건)", "T-971 신나")로 이 프로젝트 데이터에서 흔히 쓰인다.
        // CSV 일괄 업로드나 수기 입력 시 도료종류 칸에 '신나'라고만 적으면 기존 키워드로는 신너로 분류되지 않아
        // 신너 드롭다운에서 통째로 빠지는 문제가 있었다(근본 원인).
        if (text.includes('희석') || text.includes('신너') || text.includes('신나') || text.includes('시너') || text.includes('thinner')) return 'thinner';
        return text;
    }

    function _normalizePaintSpec(value) {
        const text = String(value || '').trim().toLowerCase();
        if (!text) return '';
        if (text.includes('primer')) return 'primer';
        if (text.includes('color') || text.includes('colour')) return 'color';
        if (text.includes('clear')) return 'clear';
        if (text.includes('공용')) return 'common';
        return text;
    }

    function _isPaintType(mat, type) {
        if (!mat) return false;
        const byField = _normalizePaintMaterialType(mat.paintType);
        if (byField === type) return true;
        // paintType이 이미 주제/경화제/신너 중 하나로 명확히 분류돼 있으면 이름으로 재분류하지 않는다.
        if (byField === 'main' || byField === 'hardener' || byField === 'thinner') return false;
        // paintType이 비어있거나 목록에 없는 값(등록 실수 등)이면 이름 텍스트로 유형을 추정한다.
        // 예: "705신너(표준)"처럼 이름에 '신너'가 있는데 paintType이 잘못 저장되어 신너 드롭다운에서 빠지는 문제 방지.
        const byName = _normalizePaintMaterialType(mat.name || mat.matName || mat.paintName);
        return byName === type;
    }

    // 저장된 도료 ID가 제조사/유형 필터에서 빠져도 드롭다운·저장 시 유지
    function _ensurePaintInList(list, selectedId, allPaints) {
        if (!selectedId || _isNoNeedPaintSelection(selectedId)) return list || [];
        const items = list || [];
        if (items.some(p => p.id === selectedId)) return items;
        const saved = (allPaints || []).find(p => p.id === selectedId);
        return saved ? [saved, ...items] : items;
    }

    function _preservePaintRowIdsOnSave(newRows, oldRows) {
        const paints = Storage.getAll(PAINT_STORE) || [];
        const paintMap = {};
        paints.forEach(pm => { if (pm.id) paintMap[pm.id] = pm; });
        const usedOld = new Set();
        return (newRows || []).map(row => {
            const mainKey = row.mainId || '';
            const specKey = row.paintSpec || '';
            const tagKey  = row.processTag || '';
            const old = (oldRows || []).find((o, idx) => {
                if (usedOld.has(idx)) return false;
                const match = (o.processTag || '') === tagKey &&
                    (o.paintSpec || '') === specKey &&
                    (o.mainId || o.paintMaterialId || '') === mainKey;
                if (match) usedOld.add(idx);
                return match;
            });
            if (!old) return row;
            const merged = { ...row };
            if (!merged.hardId && old.hardId) {
                if (_isNoNeedPaintSelection(old.hardId) || paintMap[old.hardId]) merged.hardId = old.hardId;
            }
            if (!merged.thinnerId && old.thinnerId) {
                if (_isNoNeedPaintSelection(old.thinnerId) || paintMap[old.thinnerId]) merged.thinnerId = old.thinnerId;
            }
            return merged;
        });
    }

    function _isNoNeedPaintSelection(value) {
        const text = String(value || '').trim().replace(/\s+/g, '');
        return text === '사용불필요';
    }

    function _isNal100Paint(mat) {
        const text = [
            mat && mat.name,
            mat && mat.matName,
            mat && mat.paintName,
            mat && mat.feature
        ].filter(Boolean).join(' ').replace(/\s+/g, '').toLowerCase();
        return text.includes('nal#100') || text.includes('nal100');
    }

    function _isHardenerNotRequired(row, paintMap) {
        if (!row) return false;
        if (_isNoNeedPaintSelection(row.hardId)) return true;
        const mainId = row.mainId || row.paintMaterialId || '';
        const mainPaint = paintMap && mainId ? paintMap[mainId] : null;
        const spec = _normalizePaintSpec(row.paintSpec || (mainPaint && mainPaint.paintSpec));
        return spec === 'primer' && _isNal100Paint(mainPaint);
    }

    function _isPaintIdMissing(id, paintMap) {
        if (!id || _isNoNeedPaintSelection(id)) return false;
        return !(paintMap && paintMap[id]);
    }

    function _isPaintRowIncomplete(row, paintMap) {
        if (!row || !row.mainId) return false;
        const hasHardener = !!row.hardId || _isHardenerNotRequired(row, paintMap);
        const hasThinner = !!row.thinnerId || _isNoNeedPaintSelection(row.thinnerId);
        return !hasHardener || !hasThinner;
    }

    function _getInvalidPaintRefs(row, paintMap) {
        if (!row) return [];
        return [
            ['주제', row.mainId || row.paintMaterialId || ''],
            ['경화제', row.hardId || ''],
            ['신너', row.thinnerId || '']
        ].filter(([, id]) => _isPaintIdMissing(id, paintMap));
    }

    function _samePaintMaker(a, b) {
        return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    }

    // 도료 행 1개 HTML 생성
    // 도료 행 1개 → <tr> 반환
    function _paintRowHtml(idPrefix, rowIdx, rowData, allPaints, supplierFilter, paintProcessTags) {
        const paintSpec   = rowData.paintSpec   || '';
        const mainId      = rowData.mainId      || '';
        const hardId      = rowData.hardId      || '';
        const thinnerId   = rowData.thinnerId   || '';
        const legacySupplier = rowData.rowSupplier || '';
        const paintById = id => id ? allPaints.find(p => p.id === id) : null;
        const mainPm = paintById(mainId);
        const selectedManufacturer = [mainPm, paintById(hardId), paintById(thinnerId)]
            .map(p => (p && p.manufacturer) || '')
            .find(Boolean) || '';
        const manufacturerSet = new Set(allPaints.map(p => p.manufacturer).filter(Boolean));
        const rowManufacturer = rowData.rowManufacturer
            || selectedManufacturer
            || (manufacturerSet.has(legacySupplier) ? legacySupplier : '');

        // 고유 도료사 목록 (행별 필터링용)
        // 행별 도료사 필터 우선, 없으면 전역 구매처 필터 사용
        const supplierPaints = supplierFilter
            ? allPaints.filter(p => _samePaintMaker(p.supplier, supplierFilter))
            : allPaints;
        const uniqueManufacturers = [...new Set(supplierPaints.map(p => p.manufacturer).filter(Boolean))]
            .sort((a,b) => a.localeCompare(b,'ko'));
        // 제조사 공란인 항목은 이 단계에서 걸러지면 아래 하위 필터의 공란 허용 로직까지 도달하지 못하므로
        // 여기서도 함께 허용해야 한다(근본 원인: 이 1차 필터가 하위 필터보다 먼저 배제시킴).
        const basePaints = rowManufacturer
            ? supplierPaints.filter(p => _samePaintMaker(p.manufacturer, rowManufacturer) || !p.manufacturer || p.id === mainId || p.id === hardId || p.id === thinnerId)
            : supplierPaints;

        // 선택된 주제 도료의 공급처 파악 (경화제/신너 자동 매칭용)
        const mainManufacturer = mainPm ? (mainPm.manufacturer || '') : '';

        // 주제 목록: 구매처 필터 후 도료 사양(Primer/Color/Clear/공용)으로 필터링
        // 이미 저장된 mainId는 사양 필터와 무관하게 항상 목록에 포함
        const selectedSpec = _normalizePaintSpec(paintSpec);
        const mainPaints = basePaints.filter(p => {
            const spec = _normalizePaintSpec(p.paintSpec);
            return _isPaintType(p, 'main') && (!selectedSpec || spec === selectedSpec || spec === 'common' || p.id === mainId);
        });

        // 경화제: 구매처 필터 후 동일 공급처 우선 → 없으면 폴백
        const scopedHard = basePaints.filter(p => _isPaintType(p, 'hardener'));
        const allHard    = scopedHard.length ? scopedHard : supplierPaints.filter(p => _isPaintType(p, 'hardener'));
        const hardByManufacturer  = mainManufacturer ? allHard.filter(p => _samePaintMaker(p.manufacturer, mainManufacturer) || !p.manufacturer) : [];
        const hardPaints = _ensurePaintInList(
            hardByManufacturer.length ? hardByManufacturer : allHard,
            hardId,
            allPaints
        );

        // 신너(희석제): 구매처 필터 후 동일 공급처 우선 → 없으면 폴백
        const scopedThinner  = basePaints.filter(p => _isPaintType(p, 'thinner'));
        const allThinner     = scopedThinner.length ? scopedThinner : supplierPaints.filter(p => _isPaintType(p, 'thinner'));
        const thinnerByManufacturer   = mainManufacturer ? allThinner.filter(p => _samePaintMaker(p.manufacturer, mainManufacturer) || !p.manufacturer) : [];
        const thinnerPaints  = _ensurePaintInList(
            thinnerByManufacturer.length ? thinnerByManufacturer : allThinner,
            thinnerId,
            allPaints
        );

        const mkOpts = (list, selectedId) => list.map(pm =>
            `<option value="${pm.id}" ${pm.id === selectedId ? 'selected' : ''}>${pm.name || ''}${[pm.manufacturer, pm.supplier].filter(Boolean).length ? ' · ' + [pm.manufacturer, pm.supplier].filter(Boolean).join(' / ') : ''}</option>`
        ).join('');

        const tdStyle  = 'padding:5px 6px;vertical-align:middle;';
        const selStyle = 'width:100%;font-size:0.82rem;padding:5px 8px;box-sizing:border-box;border:1.5px solid var(--border-color);border-radius:var(--border-radius);background:var(--bg-secondary);color:var(--text-primary);font-family:inherit;';
        const noSel    = '-- 선택 --';

        const formProcs = [1, 2, 3, 4].map(n => (document.getElementById(`${idPrefix}Process${n}`) || {}).value || '').filter(Boolean);
        const processOptions = (paintProcessTags && paintProcessTags.length)
            ? paintProcessTags
            : (_getPaintProcessTagsFromValues(formProcs).length ? _getPaintProcessTagsFromValues(formProcs) : ['도장-A', '도장-B']);
        const processTag = _resolvePaintProcessTag(rowData.processTag, processOptions, rowIdx, 0);

        return `
        <tr data-paint-row="${rowIdx}" style="border-bottom:1px solid var(--border-color);">
            <td style="${tdStyle}width:95px;">
                <select id="${idPrefix}PaintProcess_${rowIdx}" style="${selStyle}">
                    ${processOptions.map(tag => `<option value="${tag}" ${processTag === tag ? 'selected' : ''}>${tag}</option>`).join('')}
                </select>
            </td>
            <td style="${tdStyle}width:110px;">
                <select id="${idPrefix}PaintSpec_${rowIdx}"
                    style="${selStyle}"
                    onchange="SettingsModule.onProductPaintSpecChange('${idPrefix}', ${rowIdx})">
                    <option value="">-- 선택 --</option>
                    <option value="Primer" ${paintSpec === 'Primer' ? 'selected' : ''}>Primer</option>
                    <option value="Color"  ${paintSpec === 'Color'  ? 'selected' : ''}>Color</option>
                    <option value="Clear"  ${paintSpec === 'Clear'  ? 'selected' : ''}>Clear</option>
                    <option value="공용"   ${paintSpec === '공용'   ? 'selected' : ''}>공용</option>
                </select>
            </td>
            <td style="${tdStyle}width:120px;">
                <select id="${idPrefix}PaintSupplier_${rowIdx}"
                    style="${selStyle}"
                    onchange="SettingsModule.onProductPaintSupplierChange('${idPrefix}', ${rowIdx})">
                    <option value="">-- 제조사 전체 --</option>
                    ${uniqueManufacturers.map(s => `<option value="${s}" ${rowManufacturer === s ? 'selected' : ''}>${s}</option>`).join('')}
                </select>
            </td>
            <td style="${tdStyle}">
                <select id="${idPrefix}PaintMain_${rowIdx}" style="${selStyle}"
                    onchange="SettingsModule.onProductPaintMainSelect('${idPrefix}', ${rowIdx})">
                    <option value="">-- 선택 --</option>
                    ${mkOpts(mainPaints, mainId)}
                </select>
            </td>
            <td style="${tdStyle}">
                <select id="${idPrefix}PaintHard_${rowIdx}" style="${selStyle}">
                    <option value="">${noSel}</option>
                    <option value="사용불필요" ${hardId === '사용불필요' ? 'selected' : ''} style="color:#6b7280;font-style:italic;">사용불필요</option>
                    ${mkOpts(hardPaints, hardId)}
                </select>
            </td>
            <td style="${tdStyle}">
                <select id="${idPrefix}PaintThinner_${rowIdx}" style="${selStyle}">
                    <option value="">${noSel}</option>
                    <option value="사용불필요" ${thinnerId === '사용불필요' ? 'selected' : ''} style="color:#6b7280;font-style:italic;">사용불필요</option>
                    ${mkOpts(thinnerPaints, thinnerId)}
                </select>
            </td>
            <td style="${tdStyle}width:36px;text-align:center;">
                <button type="button" onclick="SettingsModule.removeProductPaintRow('${idPrefix}', ${rowIdx})"
                    title="삭제"
                    style="padding:2px 6px;border:1px solid var(--border-color);border-radius:4px;background:transparent;color:var(--text-muted);cursor:pointer;line-height:1;"
                    onmouseenter="this.style.color='var(--accent-red)';this.style.borderColor='var(--accent-red)';"
                    onmouseleave="this.style.color='var(--text-muted)';this.style.borderColor='var(--border-color)';">
                    <span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">remove</span>
                </button>
            </td>
        </tr>`;
    }

    // DOM에서 현재 도료 행 데이터 수집
    function _getCurrentPaintRows(idPrefix) {
        const container = document.getElementById(`${idPrefix}PaintList`);
        if (!container) return [];
        return Array.from(container.querySelectorAll('[data-paint-row]')).map(row => {
            const ri = row.dataset.paintRow;
            const g = id => (document.getElementById(id) || {}).value || '';
            return {
                processTag:  g(`${idPrefix}PaintProcess_${ri}`),
                paintSpec:   g(`${idPrefix}PaintSpec_${ri}`),
                rowManufacturer: g(`${idPrefix}PaintSupplier_${ri}`),
                mainId:      g(`${idPrefix}PaintMain_${ri}`),
                hardId:      g(`${idPrefix}PaintHard_${ri}`),
                thinnerId:   g(`${idPrefix}PaintThinner_${ri}`)
            };
        });
    }

    // 헤더 포함 테이블 HTML 문자열 생성 (초기 렌더 + 재렌더 공용)
    function _paintTableHtml(idPrefix, paintRows, allPaints, supplierFilter, paintProcessTags) {
        if (!paintRows || paintRows.length === 0) paintRows = [{}];
        const thStyle = 'padding:6px 8px;font-size:0.78rem;font-weight:600;color:var(--text-secondary);background:var(--bg-primary);border-bottom:2px solid var(--border-color);white-space:nowrap;text-align:left;';
        return `
        <table style="width:100%;border-collapse:collapse;border:1px solid var(--border-color);border-radius:8px;overflow:hidden;margin-bottom:4px;">
            <thead>
                <tr>
                    <th style="${thStyle}width:95px;">연결 공정</th>
                    <th style="${thStyle}width:110px;">도료 사양</th>
                    <th style="${thStyle}width:120px;">도료사</th>
                    <th style="${thStyle}">주제</th>
                    <th style="${thStyle}">경화제</th>
                    <th style="${thStyle}">신너</th>
                    <th style="${thStyle}width:36px;"></th>
                </tr>
            </thead>
            <tbody>
                ${paintRows.map((row, i) => _paintRowHtml(idPrefix, i, row, allPaints, supplierFilter, paintProcessTags)).join('')}
            </tbody>
        </table>`;
    }

    // 도료 목록 전체 재렌더링
    function _renderPaintList(idPrefix, paintRows) {
        const container = document.getElementById(`${idPrefix}PaintList`);
        if (!container) return;
        const ap = Storage.getAll(PAINT_STORE) || [];
        // 구매처 필터 값 읽기 (도료 섹션 위의 필터 셀렉트)
        const supplierFilter = (document.getElementById(`${idPrefix}PaintSupplierFilter`) || {}).value || '';
        const processTags = _getPaintProcessTagsFromValues([1, 2, 3, 4].map(n => (document.getElementById(`${idPrefix}Process${n}`) || {}).value || ''));
        const normalizedRows = (paintRows || []).map(row => ({
            ...row,
            processTag: _resolvePaintProcessTag(row.processTag, processTags)
        }));
        container.innerHTML = _paintTableHtml(idPrefix, normalizedRows, ap, supplierFilter, processTags);
    }

    // 현재 폼의 도장 공정 감지 (추가 버튼 기본값용)
    function _detectFormPaintProcess(idPrefix) {
        const procs = [1,2,3,4].map(n => (document.getElementById(`${idPrefix}Process${n}`) || {}).value || '');
        if (procs.includes('도장-B') && !procs.includes('도장-A')) return '도장-B';
        return '도장-A';
    }

    // 도료 행 추가
    function addProductPaintRow(idPrefix) {
        const defaultTag = _detectFormPaintProcess(idPrefix);
        _renderPaintList(idPrefix, [..._getCurrentPaintRows(idPrefix), { processTag: defaultTag }]);
    }

    // 도료 행 제거
    function removeProductPaintRow(idPrefix, rowIdx) {
        const rows = _getCurrentPaintRows(idPrefix);
        rows.splice(rowIdx, 1);
        _renderPaintList(idPrefix, rows);
    }

    // 도료 사양 변경 (Primer/Color/Clear) → 재렌더링
    function onProductPaintSpecChange(idPrefix, rowIdx) {
        _renderPaintList(idPrefix, _getCurrentPaintRows(idPrefix));
    }

    // 주제 선택 변경 → 경화제/신너를 동일 도료사로 필터링 재렌더링
    function onProductPaintMainSelect(idPrefix, rowIdx) {
        const rows = _getCurrentPaintRows(idPrefix);
        if (rows[rowIdx]) {
            const mainId = rows[rowIdx].mainId || '';
            const paints = Storage.getAll(PAINT_STORE) || [];
            const paintMap = {};
            paints.forEach(pm => { if (pm.id) paintMap[pm.id] = pm; });
            const mainPaint = mainId ? paintMap[mainId] : null;
            const oldManufacturer = rows[rowIdx].rowManufacturer || '';
            const newManufacturer = mainPaint ? (mainPaint.manufacturer || '') : '';
            if (newManufacturer) rows[rowIdx].rowManufacturer = newManufacturer;
            // 제조사가 실제로 바뀐 경우에만 경화제/신너 초기화
            const manufacturerChanged = !!(newManufacturer && oldManufacturer &&
                !_samePaintMaker(oldManufacturer, newManufacturer));
            if (manufacturerChanged) {
                rows[rowIdx].hardId    = _isHardenerNotRequired(rows[rowIdx], paintMap) ? '사용불필요' : '';
                rows[rowIdx].thinnerId = '';
            } else if (!rows[rowIdx].hardId && _isHardenerNotRequired(rows[rowIdx], paintMap)) {
                rows[rowIdx].hardId = '사용불필요';
            }
        }
        _renderPaintList(idPrefix, rows);
    }

    // 구매처 필터 변경 → 도료 목록 재필터링
    function onProductPaintSupplierFilter(idPrefix) {
        _renderPaintList(idPrefix, _getCurrentPaintRows(idPrefix));
    }

    // 행별 도료사 변경 → 해당 행의 주제/경화제/신너 초기화 후 재렌더
    function onProductPaintSupplierChange(idPrefix, rowIdx) {
        const rows = _getCurrentPaintRows(idPrefix);
        if (rows[rowIdx]) {
            rows[rowIdx].mainId    = '';
            rows[rowIdx].hardId    = '';
            rows[rowIdx].thinnerId = '';
        }
        _renderPaintList(idPrefix, rows);
    }

    // ──────────────────────────────────────────────────────────────

    function updateLinkedProductOptions(idPrefix) {
        const sel = document.getElementById(`${idPrefix}LinkedProductId`);
        if (!sel || sel.type === 'hidden') return; // 읽기 전용(hidden) 상태면 갱신 안 함
        const carModel = (document.getElementById(`${idPrefix}CarModel`) || {}).value || '';
        const currentId = sel.value;
        const editId = idPrefix === 'editProd' ? (document.getElementById(`${idPrefix}Id`) || {}).value || '' : '';
        const allProds = Storage.getAll(PRODUCTS_STORE) || [];
        const targetMap = {};
        allProds.forEach(prod => { if (prod.linkedProductId) targetMap[prod.linkedProductId] = true; });
        const prods = allProds
            .filter(prod => {
                if (editId && prod.id === editId) return false;
                if (carModel && prod.carModel !== carModel) return false;
                if (targetMap[prod.id] && prod.id !== currentId) return false; // 이미 대상인 제품 제외
                return true;
            })
            .sort((a, b) => (a.partName||'').localeCompare(b.partName||'','ko'));
        sel.innerHTML = '<option value="">-- 연결 안 함 --</option>'
            + prods.map(prod => `<option value="${prod.id}" ${prod.id === currentId ? 'selected' : ''}>${prod.partName || ''} (${prod.customer || '납품처 없음'})</option>`).join('');
    }

    // 사출 자재 정보 테이블 렌더링 (자동매칭 + 필터 결합)
    function updateProductInjInfo(idPrefix) {
        const partNameEl  = document.getElementById(`${idPrefix}PartName`);
        const infoBox     = document.getElementById(`${idPrefix}InjInfo`);
        if (!infoBox) return;

        const partName    = partNameEl ? partNameEl.value.trim() : '';
        const filtCar     = (document.getElementById(`${idPrefix}InjFiltCar`)   || {}).value || '';
        const filtPart    = (document.getElementById(`${idPrefix}InjFiltPart`)  || {}).value || '';
        const filtColor   = (document.getElementById(`${idPrefix}InjFiltColor`) || {}).value || '';

        const mats = Storage.getAll(INJECT_MAT_STORE) || [];

        // 자동 매칭 집합 (제작품목1/2 ↔ 품명)
        const autoMatchIds = new Set(
            mats.filter(m => partName && (m.mfgProductName === partName || m.mfgProductName2 === partName))
                .map(m => m.id)
        );

        // 필터 적용
        const hasFilter = filtCar || filtPart || filtColor;
        const filtered = mats.filter(m => {
            const inAutoMatch = autoMatchIds.has(m.id);
            const inFilter = (!filtCar   || m.carModel   === filtCar)   &&
                             (!filtPart  || m.injPartName === filtPart)  &&
                             (!filtColor || (m.injColor || '').includes(filtColor));
            return inAutoMatch || (hasFilter && inFilter);
        });

        if (filtered.length === 0) {
            const msg = hasFilter
                ? '필터 조건에 맞는 사출 자재가 없습니다.'
                : (partName ? '매칭된 사출 자재가 없습니다.' : '품명을 입력하면 매칭된 사출 자재가 표시됩니다.');
            infoBox.innerHTML = `<div style="padding:10px 14px;color:var(--text-muted);">${msg}</div>`;
            return;
        }

        // 제품 컬러 (폼에서 읽기)
        const prodColorEl  = document.getElementById(`${idPrefix}Color`);
        const prodColor    = (prodColorEl ? prodColorEl.value.trim() : '').toLowerCase();

        const th = (label, align='left') =>
            `<th style="padding:6px 10px;text-align:${align};font-weight:600;font-size:0.78rem;background:var(--bg-secondary);border-bottom:1px solid var(--border-color);">${label}</th>`;

        infoBox.innerHTML = `
            <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;">
            <table style="width:100%;border-collapse:collapse;">
                <thead><tr>
                    ${th('생산처')}${th('사출품명')}${th('자재 컬러')}${th('단가','right')}${th('매칭','center')}${th('컬러 일치','center')}
                </tr></thead>
                <tbody>
                    ${filtered.map(m => {
                        const isAuto   = autoMatchIds.has(m.id);
                        const mColor   = (m.injColor || '').trim().toLowerCase();
                        // 컬러 일치: 제품 컬러 ↔ 자재 컬러 (포함 비교)
                        const colorMatch = prodColor && mColor &&
                            (mColor.includes(prodColor) || prodColor.includes(mColor));

                        const matchLabel = isAuto
                            ? (m.mfgProductName === partName && m.mfgProductName2 === partName ? '품목1+2' : m.mfgProductName === partName ? '품목1' : '품목2')
                            : '수동';
                        const badgeColor = isAuto ? 'var(--accent-blue)' : 'var(--accent-green)';
                        const rowBg = colorMatch
                            ? 'background:rgba(52,211,153,0.07);'
                            : (isAuto ? '' : 'background:rgba(52,211,153,0.03);');
                        const colorCellStyle = colorMatch
                            ? 'padding:6px 10px;font-weight:700;color:var(--accent-green);'
                            : 'padding:6px 10px;color:var(--text-muted);';
                        const colorMatchBadge = colorMatch
                            ? `<span style="padding:2px 7px;border-radius:10px;font-size:0.7rem;font-weight:700;background:rgba(52,211,153,0.2);color:var(--accent-green);">✓ 일치</span>`
                            : `<span style="font-size:0.7rem;color:var(--text-muted);">—</span>`;

                        return `
                        <tr style="border-top:1px solid var(--border-color);${rowBg}">
                            <td style="padding:6px 10px;">${m.supplier || '-'}</td>
                            <td style="padding:6px 10px;"><strong>${m.injPartName || '-'}</strong></td>
                            <td style="${colorCellStyle}">${m.injColor || '-'}</td>
                            <td style="padding:6px 10px;text-align:right;">${m.unitPrice ? Number(m.unitPrice).toLocaleString()+'원' : '-'}</td>
                            <td style="padding:6px 10px;text-align:center;">
                                <span style="padding:2px 8px;border-radius:12px;font-size:0.72rem;font-weight:700;background:${badgeColor}20;color:${badgeColor};">${matchLabel}</span>
                            </td>
                            <td style="padding:6px 10px;text-align:center;">${colorMatchBadge}</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table></div>
            <div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;padding-left:2px;">
                총 ${filtered.length}건 (자동매칭 ${autoMatchIds.size}건)
                ${prodColor ? ` · 제품 컬러 <strong>${prodColor.toUpperCase()}</strong> 기준 컬러 일치 표시` : ''}
            </div>`;
    }

    // 차종 필터 변경 → 사출품명 옵션 갱신 + 결과 갱신
    function onProdInjFiltCarChange(idPrefix) {
        const carVal   = (document.getElementById(`${idPrefix}InjFiltCar`)  || {}).value || '';
        const partSel  = document.getElementById(`${idPrefix}InjFiltPart`);
        const colorSel = document.getElementById(`${idPrefix}InjFiltColor`);
        if (!partSel) return;

        const mats = Storage.getAll(INJECT_MAT_STORE) || [];
        const filtMats = carVal ? mats.filter(m => m.carModel === carVal) : mats;

        const parts = [...new Set(filtMats.map(m => m.injPartName).filter(Boolean))].sort();
        partSel.innerHTML = '<option value="">전체</option>' +
            parts.map(p => `<option value="${p}">${p}</option>`).join('');
        if (colorSel) colorSel.innerHTML = '<option value="">전체</option>';

        _updateInjFiltSupplierPrice(idPrefix, filtMats, '', '');
        updateProductInjInfo(idPrefix);
    }

    // 사출품명 필터 변경 → 컬러 옵션 갱신 + 공급처/단가 자동표시 + 결과 갱신
    function onProdInjFiltPartChange(idPrefix) {
        const carVal   = (document.getElementById(`${idPrefix}InjFiltCar`)  || {}).value || '';
        const partVal  = (document.getElementById(`${idPrefix}InjFiltPart`) || {}).value || '';
        const colorSel = document.getElementById(`${idPrefix}InjFiltColor`);
        if (!colorSel) return;

        const mats = Storage.getAll(INJECT_MAT_STORE) || [];
        const filtMats = mats.filter(m =>
            (!carVal  || m.carModel    === carVal) &&
            (!partVal || m.injPartName === partVal)
        );

        // 컬러 옵션: injColor를 ','로 파싱
        const colorSet = new Set();
        filtMats.forEach(m => {
            if (m.injColor) m.injColor.split(/[,，\/]/).map(c => c.trim()).filter(Boolean).forEach(c => colorSet.add(c));
        });
        colorSel.innerHTML = '<option value="">전체</option>' +
            [...colorSet].sort().map(c => `<option value="${c}">${c}</option>`).join('');

        _updateInjFiltSupplierPrice(idPrefix, filtMats, partVal, '');
        updateProductInjInfo(idPrefix);
    }

    // 컬러 필터 변경 → 공급처/단가 자동표시 + 결과 갱신
    function onProdInjFiltChange(idPrefix) {
        const carVal   = (document.getElementById(`${idPrefix}InjFiltCar`)   || {}).value || '';
        const partVal  = (document.getElementById(`${idPrefix}InjFiltPart`)  || {}).value || '';
        const colorVal = (document.getElementById(`${idPrefix}InjFiltColor`) || {}).value || '';

        const mats = Storage.getAll(INJECT_MAT_STORE) || [];
        const filtMats = mats.filter(m =>
            (!carVal   || m.carModel    === carVal) &&
            (!partVal  || m.injPartName === partVal) &&
            (!colorVal || (m.injColor||'').includes(colorVal))
        );
        _updateInjFiltSupplierPrice(idPrefix, filtMats, partVal, colorVal);
        updateProductInjInfo(idPrefix);
    }

    // 공급처/단가 자동표시 헬퍼
    function _updateInjFiltSupplierPrice(idPrefix, filtMats, partVal, colorVal) {
        const supplierEl = document.getElementById(`${idPrefix}InjFiltSupplier`);
        const priceEl    = document.getElementById(`${idPrefix}InjFiltPrice`);
        if (!supplierEl || !priceEl) return;

        const exact = filtMats.find(m => partVal && m.injPartName === partVal);
        if (exact) {
            supplierEl.textContent = exact.supplier || '—';
            priceEl.textContent    = exact.unitPrice ? Number(exact.unitPrice).toLocaleString() + '원' : '—';
            supplierEl.style.color = 'var(--text-primary)';
            priceEl.style.color    = 'var(--text-primary)';
        } else {
            const suppliers = [...new Set(filtMats.map(m => m.supplier).filter(Boolean))];
            supplierEl.textContent = suppliers.length === 1 ? suppliers[0] : (suppliers.length > 1 ? '복수' : '—');
            priceEl.textContent    = '—';
            supplierEl.style.color = suppliers.length === 1 ? 'var(--text-primary)' : 'var(--text-muted)';
            priceEl.style.color    = 'var(--text-muted)';
        }
    }

    // 필터 초기화
    function resetProdInjFilter(idPrefix) {
        const ids = [`${idPrefix}InjFiltCar`, `${idPrefix}InjFiltPart`, `${idPrefix}InjFiltColor`];
        ids.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
        const supEl = document.getElementById(`${idPrefix}InjFiltSupplier`);
        const prcEl = document.getElementById(`${idPrefix}InjFiltPrice`);
        if (supEl) { supEl.textContent = '—'; supEl.style.color = 'var(--text-muted)'; }
        if (prcEl) { prcEl.textContent = '—'; prcEl.style.color = 'var(--text-muted)'; }
        // 사출품명/컬러 옵션도 전체로 리셋
        const mats = Storage.getAll(INJECT_MAT_STORE) || [];
        const partSel = document.getElementById(`${idPrefix}InjFiltPart`);
        if (partSel) {
            const parts = [...new Set(mats.map(m => m.injPartName).filter(Boolean))].sort();
            partSel.innerHTML = '<option value="">전체</option>' + parts.map(p => `<option value="${p}">${p}</option>`).join('');
        }
        const colorSel = document.getElementById(`${idPrefix}InjFiltColor`);
        if (colorSel) colorSel.innerHTML = '<option value="">전체</option>';
        updateProductInjInfo(idPrefix);
    }

    /* 대체 라인 — 앞 칸과 다른 도장 라인(도장-A ↔ 도장-B)일 때만 '둘 중 한 라인'으로 표시할 수 있다.
       데이터는 process1~4 그대로 두고 processAlt{n}=true 만 남긴다 (라인별 CVT 조회는 기존대로 동작). */
    function _isAltPaintPair(prevProc, proc) {
        const lines = ['도장-A', '도장-B'];
        return lines.includes(prevProc) && lines.includes(proc) && prevProc !== proc;
    }

    function _isProductAltSlot(p, n) {
        return !!(p && n >= 2 && p['processAlt' + n] && _isAltPaintPair(p['process' + (n - 1)], p['process' + n]));
    }

    function _isFormAltSlot(prefix, n) {
        if (n < 2) return false;
        const g = id => (document.getElementById(id) || {}).value || '';
        const box = document.getElementById(`${prefix}Alt${n}`);
        return !!(box && box.checked && _isAltPaintPair(g(`${prefix}Process${n - 1}`), g(`${prefix}Process${n}`)));
    }

    /* 제조공정 셀렉트 변경 시 도장-A/B 컬러 행 표시/숨김 + 단계 수 업데이트 */
    const _DEFAULT_WORKERS = { '도장-A': '6', '도장-B': '10', '레이저': '3', '레이져': '3' };

    function onProductProcessChange(prefix) {
        const g = id => (document.getElementById(id) || {}).value || '';
        const allProcs = [1,2,3,4].map(i => g(`${prefix}Process${i}`));
        // 대체 라인 체크는 앞 칸과 다른 도장 라인일 때만 보인다. 조건이 깨지면 체크도 푼다.
        [2,3,4].forEach(n => {
            const wrap = document.getElementById(`${prefix}AltWrap${n}`);
            const box = document.getElementById(`${prefix}Alt${n}`);
            const ok = _isAltPaintPair(allProcs[n - 2], allProcs[n - 1]);
            if (wrap) wrap.style.display = ok ? 'flex' : 'none';
            if (box && !ok) box.checked = false;
        });
        const procs = allProcs.filter((proc, i) => proc && !_isFormAltSlot(prefix, i + 1));
        const hasA = procs.includes('도장-A');
        const hasB = procs.includes('도장-B');
        const paintCounts = procs.reduce((counts, proc) => {
            if (proc === '도장-A' || proc === '도장-B') counts[proc] = (counts[proc] || 0) + 1;
            return counts;
        }, {});
        // 레이저 공정 행만 각인기 CT / 지그 시간 입력 줄을 보인다
        [1,2,3,4].forEach(n => {
            const splitRow = document.getElementById(`${prefix}LaserCtRow${n}`);
            if (splitRow) splitRow.style.display = _isLaserProc(allProcs[n - 1]) ? 'flex' : 'none';
            onLaserCtSplitInput(prefix, n);
        });
        // 작업 인원 자동 기입 (빈 칸만)
        [1,2,3,4].forEach(n => {
            const proc = g(`${prefix}Process${n}`);
            const workerEl = document.getElementById(`${prefix}Worker${n}`);
            if (workerEl && !workerEl.value && _DEFAULT_WORKERS[proc]) {
                workerEl.value = _DEFAULT_WORKERS[proc];
            }
        });
        const row = document.getElementById(`${prefix}PaintColorRow`);
        if (row) row.style.display = (hasA && hasB) ? '' : 'none';
        const repeatedRow = document.getElementById(`${prefix}RepeatedPaintColorRow`);
        if (repeatedRow) {
            const repeated = Object.keys(paintCounts).some(line => paintCounts[line] > 1);
            repeatedRow.style.display = repeated ? '' : 'none';
        }
        if (document.getElementById(`${prefix}PaintList`)) {
            _renderPaintList(prefix, _getCurrentPaintRows(prefix));
        }
        // 단계 수 배지 업데이트 (공정 수 + 외관검사 1단계)
        const badge = document.getElementById(`${prefix}StageCount`);
        if (badge) {
            const total = procs.length + 1; // +1 = 외관검사
            badge.textContent = `${total}단계 제품`;
            badge.style.background = total >= 4 ? '#7c3aed' : total === 3 ? 'var(--accent-blue)' : 'var(--accent-green)';
        }
    }

    // 레이저 C.TIME 구성이 없는 제품의 지그 로딩/언로딩 기본값(초)
    const LASER_DEFAULT_JIG_SEC = 15;

    /* 기존 C.TIME(총 CT) → { engraveCt, jigCt } 기본 구성. C.TIME이 없거나 지그 기본값 이하면 null */
    function _laserCtDefaults(totalCt) {
        const total = _ctNum(totalCt);
        if (!(total > LASER_DEFAULT_JIG_SEC)) return null;
        return { engraveCt: Math.round((total - LASER_DEFAULT_JIG_SEC) * 10) / 10, jigCt: LASER_DEFAULT_JIG_SEC };
    }

    /* 레이저 공정 제품 중 각인기 CT·지그 시간이 비어 있는 제품에 기본 구성(지그 15초) 일괄 저장 */
    async function applyLaserCtDefaults() {
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const targets = [];
        const exceptions = [];
        products.forEach(p => {
            const u = {};
            [1, 2, 3, 4].forEach(n => {
                if (!_isLaserProc(p[`process${n}`])) return;
                if (String(p[`engraveCt${n}`] || '').trim() || String(p[`jigCt${n}`] || '').trim()) return;
                const d = _laserCtDefaults(p[`ct${n}`]);
                if (!d) { exceptions.push(`${p.carModel || '-'} / ${p.partName || '-'} (공정-${n} C.TIME: ${p[`ct${n}`] || '없음'})`); return; }
                u[`engraveCt${n}`] = String(d.engraveCt);
                u[`jigCt${n}`] = String(d.jigCt);
            });
            if (Object.keys(u).length) targets.push({ p, u });
        });
        if (!targets.length) {
            UIUtils.toast(exceptions.length ? `적용 대상 없음 (C.TIME 확인 필요 ${exceptions.length}건)` : '적용할 레이저 제품이 없습니다.', 'info');
            if (exceptions.length) alert('C.TIME이 없거나 ' + LASER_DEFAULT_JIG_SEC + '초 이하라 직접 입력이 필요한 제품:\n' + exceptions.join('\n'));
            return;
        }
        const msg = `레이저 제품 ${targets.length}개에 지그 로딩/언로딩 ${LASER_DEFAULT_JIG_SEC}초, 각인기 CT = C.TIME − ${LASER_DEFAULT_JIG_SEC}초를 저장합니다.\n(C.TIME 총 CT는 그대로 유지)`
            + (exceptions.length ? `\n\n제외(직접 입력 필요) ${exceptions.length}건:\n${exceptions.join('\n')}` : '');
        if (!confirm(msg)) return;
        for (const t of targets) await Storage.update(PRODUCTS_STORE, t.p.id, { ...t.p, ...t.u });
        UIUtils.toast(`레이저 CT 구성 적용 완료: ${targets.length}개 제품${exceptions.length ? ` (제외 ${exceptions.length}건)` : ''}`, 'success');
        SettingsModule.switchTab('products');
    }

    function _isLaserProc(proc) {
        const s = String(proc || '');
        return s.includes('레이저') || s.includes('레이져');
    }

    function _ctNum(val) {
        const n = parseFloat(String(val == null ? '' : val).replace(/[^0-9.]/g, ''));
        return isNaN(n) ? 0 : n;
    }

    /* 레이저 C.TIME 구성 입력 시 총 CT(= 각인기 CT + 지그 시간)를 C.TIME 칸에 반영 */
    function onLaserCtSplitInput(prefix, n) {
        const ctEl = document.getElementById(`${prefix}Ct${n}`);
        const engEl = document.getElementById(`${prefix}EngraveCt${n}`);
        const jigEl = document.getElementById(`${prefix}JigCt${n}`);
        const totalEl = document.getElementById(`${prefix}LaserTotalCt${n}`);
        const hintEl = document.getElementById(`${prefix}LaserCtHint${n}`);
        if (!ctEl) return;
        const procEl = document.getElementById(`${prefix}Process${n}`);
        const isLaser = _isLaserProc(procEl && procEl.value);
        const engRaw = engEl ? engEl.value.trim() : '';
        const jigRaw = jigEl ? jigEl.value.trim() : '';
        const hasSplit = isLaser && (engRaw !== '' || jigRaw !== '');
        if (hasSplit) {
            const total = Math.round((_ctNum(engRaw) + _ctNum(jigRaw)) * 10) / 10;
            ctEl.value = total ? String(total) : '';
            ctEl.readOnly = true;
            ctEl.title = '각인기 CT + 지그 로딩/언로딩 시간으로 자동 계산';
        } else {
            ctEl.readOnly = false;
            ctEl.title = '';
        }
        if (totalEl) totalEl.textContent = ctEl.value || '-';
        if (hintEl) hintEl.textContent = hasSplit ? '' : '미입력 시 기존 C.TIME을 총 CT·각인기 CT로 사용';
    }

    /* '선택 안함' 또는 빈 공정값 정규화 — 저장 시 빈 문자열로 통일 */
    function _normalizeProcess(val) {
        return (val === '선택 안함' || val === undefined || val === null) ? '' : val;
    }

    /* 모든 제품의 빈/잘못된 공정 행 일괄 정리 */
    async function cleanupEmptyProcessRows() {
        const products = Storage.getAll(PRODUCTS_STORE);
        const validProcs = new Set(_processTypes);
        let fixedCount = 0;
        for (const p of products) {
            let changed = false;
            const updated = { ...p };
            for (const n of [1, 2, 3, 4]) {
                const raw = updated[`process${n}`];
                const normalized = _normalizeProcessAlias(raw);
                const proc = (normalized && validProcs.has(normalized)) ? normalized : '';
                if (proc !== (raw || '') || (!proc && (updated[`cvt${n}`] || updated[`ct${n}`]))) {
                    updated[`process${n}`] = proc;
                    if (!proc) { updated[`cvt${n}`] = ''; updated[`ct${n}`] = ''; updated[`engraveCt${n}`] = ''; updated[`jigCt${n}`] = ''; }
                    changed = true;
                }
            }
            if (changed) { await Storage.update(PRODUCTS_STORE, p.id, updated); fixedCount++; }
        }
        UIUtils.toast(`공정 행 정리 완료: ${fixedCount}개 제품 수정됨`, fixedCount > 0 ? 'success' : 'info');
        if (fixedCount > 0) SettingsModule.switchTab('products');
    }

    /* 모든 제품 검사 유형 일괄 적용:
       - process 슬롯에서 '외관 검사' / '외관+각인 검사' 제거 (암묵적 공정으로 분리)
       - 마지막 공정 기준 appearanceInspType 자동 결정
       - 외관 CVT/CT 미입력 시 계산값 저장                          */
    async function migrateInspectionTypes() {
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const inspSet = new Set(['외관 검사', '외관+각인 검사']);
        let fixedCount = 0;
        for (const p of products) {
            let changed = false;
            const u = { ...p };
            // process 슬롯에서 검사 공정 제거
            for (const n of [1, 2, 3, 4]) {
                if (u[`process${n}`] && inspSet.has(u[`process${n}`])) {
                    u[`process${n}`] = ''; u[`cvt${n}`] = ''; u[`ct${n}`] = ''; u[`worker${n}`] = '';
                    u[`engraveCt${n}`] = ''; u[`jigCt${n}`] = '';
                    changed = true;
                }
            }
            // 마지막 공정 파악
            let lastProc = '';
            for (let n = 4; n >= 1; n--) { if (u[`process${n}`]) { lastProc = u[`process${n}`]; break; } }
            // appearanceInspType 설정
            const newType = (lastProc.includes('레이저') || lastProc.includes('레이져'))
                ? '외관+각인 검사' : '외관 검사';
            if (u.appearanceInspType !== newType) { u.appearanceInspType = newType; changed = true; }
            // 외관 CVT/CT 미입력 시 계산
            if (!u.appearanceCvt || !u.appearanceCt) {
                for (let n = 4; n >= 1; n--) {
                    const lp = u[`process${n}`]; if (!lp) continue;
                    const lv = parseFloat(u[`cvt${n}`]) || 0;
                    const lt = parseFloat(u[`ct${n}`]) || 0;
                    if (lp.includes('레이저') || lp.includes('레이져')) {
                        if (!u.appearanceCvt && lv) { u.appearanceCvt = String(Math.round(lv/2*10)/10); changed = true; }
                        if (!u.appearanceCt && lt)  { u.appearanceCt  = String(Math.round(lt/2));       changed = true; }
                    } else if (lp === '도장-B') {
                        if (!u.appearanceCvt) { u.appearanceCvt = '1'; changed = true; }
                        if (!u.appearanceCt && lt && lv) { u.appearanceCt = String(Math.round((lt/lv)*4)); changed = true; }
                    }
                    break;
                }
            }
            if (changed) { await Storage.update(PRODUCTS_STORE, p.id, u); fixedCount++; }
        }
        UIUtils.toast(`검사 유형 일괄 적용 완료: ${fixedCount}개 제품 수정됨`, fixedCount > 0 ? 'success' : 'info');
        if (fixedCount > 0) SettingsModule.switchTab('products');
    }

    /* 제조공정 행 삭제: rowNum(2~4) 이후 행 모두 초기화·숨김, 이전 행의 + 버튼 복원 */
    function removeProcessRow(prefix, rowNum) {
        for (let i = rowNum; i <= 4; i++) {
            const sel = document.getElementById(`${prefix}Process${i}`);
            const cvt = document.getElementById(`${prefix}Cvt${i}`);
            const ct  = document.getElementById(`${prefix}Ct${i}`);
            if (sel) sel.value = '';
            if (cvt) cvt.value = '';
            if (ct)  ct.value = '';
            ['EngraveCt', 'JigCt'].forEach(k => {
                const el = document.getElementById(`${prefix}${k}${i}`);
                if (el) el.value = '';
            });
            const alt = document.getElementById(`${prefix}Alt${i}`);
            if (alt) alt.checked = false;
            const row = document.getElementById(`${prefix}Row${i}`);
            if (row) row.style.setProperty('display', 'none', 'important');
        }
        const addBtn = document.getElementById(`${prefix}AddBtn${rowNum}`);
        if (addBtn) addBtn.style.removeProperty('display');
        onProductProcessChange(prefix);
    }

    function _collectProductForm(prefix) {
        const g = id => (document.getElementById(id) || {}).value || '';
        // 레이저 행의 각인기 CT / 지그 시간 (레이저가 아닌 행은 비움). 입력이 있으면 C.TIME = 두 값의 합.
        const laserSplit = {};
        [1, 2, 3, 4].forEach(n => {
            const proc = _normalizeProcess(g(`${prefix}Process${n}`).trim());
            const eng = _isLaserProc(proc) ? g(`${prefix}EngraveCt${n}`).trim() : '';
            const jig = _isLaserProc(proc) ? g(`${prefix}JigCt${n}`).trim() : '';
            laserSplit[`engraveCt${n}`] = eng;
            laserSplit[`jigCt${n}`] = jig;
            if (eng !== '' || jig !== '') {
                const total = Math.round((_ctNum(eng) + _ctNum(jig)) * 10) / 10;
                laserSplit[`ct${n}`] = total ? String(total) : '';
            }
        });
        return {
            carModel: g(`${prefix}CarModel`).trim(),
            partName: g(`${prefix}PartName`).trim(),
            color: g(`${prefix}Color`).trim(),
            paintColorA: g(`${prefix}PaintColorA`).trim(),
            paintColorB: g(`${prefix}PaintColorB`).trim(),
            paintColorA1: g(`${prefix}PaintColorA1`).trim(),
            paintColorA2: g(`${prefix}PaintColorA2`).trim(),
            paintColorB1: g(`${prefix}PaintColorB1`).trim(),
            paintColorB2: g(`${prefix}PaintColorB2`).trim(),
            itemType: g(`${prefix}ItemType`).trim(),
            packUnit: g(`${prefix}PackUnit`).trim(),
            customer: g(`${prefix}Customer`).trim(),
            salePrice: g(`${prefix}SalePrice`).trim(),
            injectionPrice: g(`${prefix}InjectionPrice`).trim(),
            manufacturePrice: g(`${prefix}ManufacturePrice`).trim(),
            process1: g(`${prefix}Process1`).trim(),
            ct1: g(`${prefix}Ct1`).trim(),
            cvt1: g(`${prefix}Cvt1`).trim(),
            process2: _normalizeProcess(g(`${prefix}Process2`).trim()),
            ct2: _normalizeProcess(g(`${prefix}Process2`).trim()) ? g(`${prefix}Ct2`).trim() : '',
            cvt2: _normalizeProcess(g(`${prefix}Process2`).trim()) ? g(`${prefix}Cvt2`).trim() : '',
            process3: _normalizeProcess(g(`${prefix}Process3`).trim()),
            ct3: _normalizeProcess(g(`${prefix}Process3`).trim()) ? g(`${prefix}Ct3`).trim() : '',
            cvt3: _normalizeProcess(g(`${prefix}Process3`).trim()) ? g(`${prefix}Cvt3`).trim() : '',
            process4: _normalizeProcess(g(`${prefix}Process4`).trim()),
            ct4: _normalizeProcess(g(`${prefix}Process4`).trim()) ? g(`${prefix}Ct4`).trim() : '',
            cvt4: _normalizeProcess(g(`${prefix}Process4`).trim()) ? g(`${prefix}Cvt4`).trim() : '',
            worker1: _normalizeProcess(g(`${prefix}Process1`).trim()) ? g(`${prefix}Worker1`).trim() : '',
            worker2: _normalizeProcess(g(`${prefix}Process2`).trim()) ? g(`${prefix}Worker2`).trim() : '',
            worker3: _normalizeProcess(g(`${prefix}Process3`).trim()) ? g(`${prefix}Worker3`).trim() : '',
            worker4: _normalizeProcess(g(`${prefix}Process4`).trim()) ? g(`${prefix}Worker4`).trim() : '',
            processAlt2: _isFormAltSlot(prefix, 2),
            processAlt3: _isFormAltSlot(prefix, 3),
            processAlt4: _isFormAltSlot(prefix, 4),
            appearanceCvt: g(`${prefix}AppearanceCvt`).trim(),
            appearanceCt: g(`${prefix}AppearanceCt`).trim(),
            appearanceWorkers: '1', // 외관검사 CVT/C.TIME은 항상 1인 기준
            appearanceInspType: (() => { const r = document.querySelector(`input[name="${prefix}AppearanceInspType"]:checked`); return r ? r.value : '외관 검사'; })(),
            code: g(`${prefix}Code`).trim(),
            linkedProductId: g(`${prefix}LinkedProductId`).trim() || null,
            paintMaterials: _getCurrentPaintRows(prefix).filter(r => r.paintSpec || r.mainId || r.hardId || r.thinnerId),
            ...laserSplit
        };
    }

    // 한 제품의 도료 공정 태그를 제조공정에서 자동 결정해 변환
    function _resolvePaintTag(processTag, procs) {
        if (processTag && processTag !== '공용') return processTag;
        const hasA = procs.includes('도장-A'), hasB = procs.includes('도장-B');
        if (hasA && !hasB) return '도장-A';
        if (hasB && !hasA) return '도장-B';
        return '도장-A';
    }

    async function migrateOnePaintTag(productId) {
        const p = Storage.getById(PRODUCTS_STORE, productId);
        if (!p) return;
        const procs = [p.process1, p.process2, p.process3, p.process4].filter(Boolean);
        const hasA = procs.includes('도장-A'), hasB = procs.includes('도장-B');
        const rows = p.paintMaterials || [];
        let newRows;
        if (hasA && hasB) {
            newRows = [];
            rows.forEach(r => {
                if (!r.processTag || r.processTag === '공용') {
                    newRows.push({ ...r, processTag: '도장-A' });
                    newRows.push({ ...r, processTag: '도장-B' });
                } else newRows.push(r);
            });
        } else {
            newRows = rows.map(r => ({ ...r, processTag: _resolvePaintTag(r.processTag, procs) }));
        }
        await Storage.update(PRODUCTS_STORE, productId, { ...p, paintMaterials: newRows });
        UIUtils.toast('도료 공정 태그가 자동 매핑되었습니다.', 'success');
        switchTab('products');
    }

    async function migrateAllPaintTags() {
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        let count = 0;
        for (const p of products) {
            const procs = [p.process1, p.process2, p.process3, p.process4].filter(Boolean);
            const rows = p.paintMaterials || [];
            if (!rows.length) continue;
            const hasA = procs.includes('도장-A'), hasB = procs.includes('도장-B');
            let newRows;
            if (hasA && hasB) {
                newRows = [];
                rows.forEach(r => {
                    if (!r.processTag || r.processTag === '공용') {
                        newRows.push({ ...r, processTag: '도장-A' });
                        newRows.push({ ...r, processTag: '도장-B' });
                    } else newRows.push(r);
                });
            } else {
                newRows = rows.map(r => ({ ...r, processTag: _resolvePaintTag(r.processTag, procs) }));
            }
            await Storage.update(PRODUCTS_STORE, p.id, { ...p, paintMaterials: newRows });
            count++;
        }
        UIUtils.toast(`${count}개 제품의 도료 공정 태그가 변환되었습니다.`, 'success');
        switchTab('products');
    }

    // 도료 경화제/신너 일괄 적용 모달
    function openBulkPaintModal(carModelEncoded, colorEncoded) {
        const carModel = decodeURIComponent(carModelEncoded);
        const color    = decodeURIComponent(colorEncoded);
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const paintMaterials = Storage.getAll(DB.STORES.PAINT_MATERIALS) || [];
        const paintMap = {};
        paintMaterials.forEach(pm => { if (pm.id) paintMap[pm.id] = pm; });

        // 해당 차종+컬러의 미완성 제품
        const targets = products.filter(p =>
            p.carModel === carModel && p.color === color &&
            (p.paintMaterials || []).some(r => _isPaintRowIncomplete(r, paintMap))
        );
        if (!targets.length) { UIUtils.toast('해당 그룹에 미선택 항목이 없습니다.', 'info'); return; }

        // 그룹 내 사용 중인 mainId 목록 (중복 제거)
        const mainIds = [...new Set(targets.flatMap(p =>
            (p.paintMaterials||[]).filter(r => _isPaintRowIncomplete(r, paintMap)).map(r => r.mainId)
        ))];

        // 도료 마스터 전체
        const allHardeners = paintMaterials.filter(m => _isPaintType(m, 'hardener'));
        const allThinners  = paintMaterials.filter(m => _isPaintType(m, 'thinner'));

        // mainId별 도료사 기반 필터링 (개별 수정과 동일 로직)
        function getFilteredHard(mid) {
            const mat = paintMaterials.find(m => m.id === mid);
            const mfr = mat ? (mat.manufacturer || '') : '';
            const byMfr = mfr ? allHardeners.filter(m => _samePaintMaker(m.manufacturer, mfr) || !m.manufacturer) : [];
            return byMfr.length ? byMfr : allHardeners;
        }
        function getFilteredThin(mid) {
            const mat = paintMaterials.find(m => m.id === mid);
            const mfr = mat ? (mat.manufacturer || '') : '';
            const byMfr = mfr ? allThinners.filter(m => _samePaintMaker(m.manufacturer, mfr) || !m.manufacturer) : [];
            return byMfr.length ? byMfr : allThinners;
        }

        function optHtml(list, placeholder, includeNotNeeded = false) {
            const notNeeded = includeNotNeeded
                ? `<option value="사용불필요" style="color:#6b7280;font-style:italic;">사용불필요</option>` : '';
            return `<option value="">${placeholder}</option>${notNeeded}` +
                list.map(m => {
                    const sub = [m.manufacturer, m.supplier].filter(Boolean).join(' / ');
                    return `<option value="${m.id}">${m.name||m.id}${sub ? ' · ' + sub : ''}</option>`;
                }).join('');
        }

        const specRows = mainIds.map(mid => {
            const mat = paintMaterials.find(m => m.id === mid);
            const matName = mat ? (mat.name || mid) : mid;
            const matMfr  = mat ? (mat.manufacturer || '') : '';
            const hards   = getFilteredHard(mid);
            const thins   = getFilteredThin(mid);
            return `
            <div style="padding:8px 0;border-bottom:1px solid var(--border-color);">
                <div style="font-size:0.8rem;font-weight:600;color:var(--text-primary);margin-bottom:6px;">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;vertical-align:middle;color:var(--accent-blue);">format_paint</span>
                    도료: ${matName}${matMfr ? ` <span style="font-weight:400;color:var(--text-muted);font-size:0.75rem;">(${matMfr})</span>` : ''}
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <div class="form-group" style="flex:1;min-width:140px;">
                        <label class="form-label">경화제</label>
                        <select class="form-select" id="bpHard_${mid}">
                            ${optHtml(hards, '-- 경화제 선택 --', true)}
                        </select>
                    </div>
                    <div class="form-group" style="flex:1;min-width:140px;">
                        <label class="form-label">신너</label>
                        <select class="form-select" id="bpThin_${mid}">
                            ${optHtml(thins, '-- 신너 선택 --', true)}
                        </select>
                    </div>
                </div>
            </div>`;
        }).join('');

        const productList = targets.map(p => {
            const bad = (p.paintMaterials||[]).filter(r => _isPaintRowIncomplete(r, paintMap));
            const detail = bad.map(r => {
                const m = paintMaterials.find(x => x.id === r.mainId);
                return m ? m.name || m.id : r.mainId;
            }).join(', ');
            return `<div style="font-size:0.78rem;padding:2px 0;color:var(--text-secondary);">
                <span style="font-weight:600;">${p.partName||'-'}</span>
                <span style="color:var(--text-muted);margin-left:4px;">(${detail})</span>
            </div>`;
        }).join('');

        const body = `
            <div style="margin-bottom:12px;padding:10px 12px;background:rgba(59,130,246,0.06);border:1px solid rgba(59,130,246,0.18);border-radius:8px;">
                <div style="font-weight:700;font-size:0.9rem;margin-bottom:6px;">
                    <strong>${carModel}</strong> / <span style="color:var(--accent-blue);">${color}</span>
                    <span style="font-size:0.75rem;font-weight:400;color:var(--text-muted);margin-left:6px;">${targets.length}개 품목에 일괄 적용</span>
                </div>
                ${productList}
            </div>
            <p style="font-size:0.78rem;color:var(--text-muted);margin:0 0 10px;">각 도료별로 경화제·신너를 선택하면 위 ${targets.length}개 품목 전체에 적용됩니다.</p>
            ${specRows}`;

        const footer = `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.confirmBulkPaintApply('${carModelEncoded}','${colorEncoded}')">
                <span class="material-symbols-outlined" style="font-size:1rem;">done_all</span> 전체 적용
            </button>`;

        UIUtils.showModal(`도료 경화제/신너 일괄 적용 — ${carModel} / ${color}`, body, footer, 'md');
    }

    async function confirmBulkPaintApply(carModelEncoded, colorEncoded) {
        const carModel = decodeURIComponent(carModelEncoded);
        const color    = decodeURIComponent(colorEncoded);
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const paintMaterials = Storage.getAll(DB.STORES.PAINT_MATERIALS) || [];
        const paintMap = {};
        paintMaterials.forEach(pm => { if (pm.id) paintMap[pm.id] = pm; });

        const targets = products.filter(p =>
            p.carModel === carModel && p.color === color &&
            (p.paintMaterials || []).some(r => _isPaintRowIncomplete(r, paintMap))
        );

        let applied = 0;
        for (const p of targets) {
            const updated = (p.paintMaterials || []).map(r => {
                if (!r.mainId || !_isPaintRowIncomplete(r, paintMap)) return r;
                const selHard = (document.getElementById(`bpHard_${r.mainId}`) || {}).value || '';
                const selThin = (document.getElementById(`bpThin_${r.mainId}`) || {}).value || '';
                if (!selHard && !selThin) return r;
                const hardMat   = (selHard && selHard !== '사용불필요')  ? paintMaterials.find(m => m.id === selHard)  : null;
                const thinMat   = (selThin && selThin !== '사용불필요')  ? paintMaterials.find(m => m.id === selThin)  : null;
                return {
                    ...r,
                    hardId:      selHard  || r.hardId    || '',
                    thinnerId:   selThin  || r.thinnerId  || '',
                    hardName:    selHard === '사용불필요' ? '사용불필요' : (hardMat  ? (hardMat.name  || selHard)  : (r.hardName   || '')),
                    thinnerName: selThin === '사용불필요' ? '사용불필요' : (thinMat  ? (thinMat.name || selThin)  : (r.thinnerName || ''))
                };
            });
            await Storage.update(PRODUCTS_STORE, p.id, { paintMaterials: updated });
            applied++;
        }

        UIUtils.closeModal();
        UIUtils.toast(`${applied}개 품목에 경화제/신너가 적용되었습니다.`, 'success');
        switchTab('products');
    }

    // 제품의 사출매입가(injectionPrice) → 연결된 사출자재 단가(unitPrice) 일괄 적용
    async function migrateInjPriceToUnitPrice() {
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const injMats  = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        let matCount = 0;

        // 제품 ID → injectionPrice 맵
        const priceById = {};
        products.forEach(p => { if (p.injectionPrice) priceById[p.id] = Number(p.injectionPrice); });

        for (const mat of injMats) {
            // 연결된 제품 찾기: productIds 우선, 없으면 mfgProductName 텍스트 매칭
            let price = null;
            if (mat.productIds && mat.productIds.length > 0) {
                for (const pid of mat.productIds) {
                    if (priceById[pid]) { price = priceById[pid]; break; }
                }
            } else {
                const n1 = (mat.mfgProductName  || '').trim();
                const n2 = (mat.mfgProductName2 || '').trim();
                const matched = products.find(p =>
                    p.injectionPrice && (
                        (n1 && (p.partName || '').trim() === n1) ||
                        (n2 && (p.partName || '').trim() === n2)
                    )
                );
                if (matched) price = Number(matched.injectionPrice);
            }
            if (price === null || price === 0) continue;
            await Storage.update(DB.STORES.INJECTION_MATERIALS, mat.id, { ...mat, unitPrice: price });
            matCount++;
        }

        UIUtils.toast(`${matCount}개 사출 자재의 단가가 업데이트되었습니다.`, 'success');
        switchTab('products');
    }

    // 검증 패널의 "단가 맞추기" 버튼 — 단일 자재에 제품 매입가를 즉시 적용
    async function _applyProdPriceToMat(matId, price) {
        const mat = Storage.getById(DB.STORES.INJECTION_MATERIALS, matId);
        if (!mat) return;
        await Storage.update(DB.STORES.INJECTION_MATERIALS, matId, { ...mat, unitPrice: price });
        UIUtils.toast(`단가를 ${Number(price).toLocaleString()}원으로 적용했습니다.`, 'success');
        switchTab('products');
    }

    async function saveProduct() {
        const data = _collectProductForm('addProd');
        if (!data.partName) {
            UIUtils.toast('품명은 필수입니다.', 'warning');
            return;
        }
        if (!data.process1) {
            UIUtils.toast('제조공정-1을 선택하세요. ("선택 안함" 상태로는 저장할 수 없습니다)', 'warning');
            return;
        }

        // ── 중복 검사 ──────────────────────────────────────────────────
        const _existing = Storage.getAll(PRODUCTS_STORE) || [];
        const _exactDup = _existing.find(p =>
            (p.carModel || '') === (data.carModel || '') &&
            (p.partName  || '').trim() === (data.partName || '').trim() &&
            (p.color     || '').trim() === (data.color    || '').trim()
        );
        if (_exactDup) {
            UIUtils.toast(`이미 동일한 제품이 존재합니다: [${data.carModel}] ${data.partName} ${data.color}`, 'error');
            const hintEl = document.getElementById('addProdPartNameHint');
            if (hintEl) {
                hintEl.innerHTML = `<span style="color:var(--accent-red);font-weight:600;">⛔ 동일 차종·품명·컬러 제품이 이미 등록되어 있습니다. 저장 불가.</span>`;
            }
            return;
        }
        // ──────────────────────────────────────────────────────────────

        if (!data.code) data.code = generateProductCode(data.carModel, data.partName, data.color);
        data.displayName = `${data.carModel} ${data.partName} ${data.color}`.trim();
        const savedProduct = await Storage.add(PRODUCTS_STORE, data);

        // ── 사출 자재 연결/등록 (체크박스 활성화 시) ──────────────────
        const autoInjEnabled = document.getElementById('addProdAutoInjEnabled');
        if (autoInjEnabled && autoInjEnabled.checked) {
            const g = id => (document.getElementById(id) || {}).value || '';
            const linkId = g('addProdAutoInjLinkId').trim();
            if (linkId) {
                // 기존 사출자재에 연결
                const existingMat = Storage.getById(INJECT_MAT_STORE, linkId);
                if (existingMat && savedProduct) {
                    const existingIds = existingMat.productIds || [];
                    if (!existingIds.includes(savedProduct.id)) {
                        await Storage.update(INJECT_MAT_STORE, linkId, {
                            productIds: [...existingIds, savedProduct.id],
                            mfgProductName: data.partName
                        });
                    }
                }
                UIUtils.closeModal();
                UIUtils.toast('제품이 등록되었습니다. 기존 사출자재에 연결되었습니다.', 'success');
            } else {
                const injPartName = g('addProdAutoInjPartName').trim();
                if (injPartName) {
                    const injMat = {
                        carModel:        data.carModel,
                        supplier:        g('addProdAutoInjSupplier').trim(),
                        injPartName:     injPartName,
                        injColor:        g('addProdAutoInjColor').trim(),
                        unitPrice:       g('addProdAutoInjPrice').trim(),
                        itemType:        data.itemType || '',
                        mfgProductName:  data.partName,
                        mfgProductName2: '',
                        cavityCount:     g('addProdAutoInjCavity').trim(),
                        weight:          g('addProdAutoInjWeight').trim(),
                        productIds:      savedProduct ? [savedProduct.id] : []
                    };
                    await Storage.add(INJECT_MAT_STORE, injMat);
                    UIUtils.closeModal();
                    UIUtils.toast('제품 및 사출 자재가 함께 등록되었습니다.', 'success');
                } else {
                    UIUtils.closeModal();
                    UIUtils.toast('제품이 추가되었습니다. (사출 부품명 미입력 → 사출 자재 등록 생략)', 'warning');
                }
            }
        } else {
            UIUtils.closeModal();
            UIUtils.toast('제품이 추가되었습니다.', 'success');
        }

        renderTabContent();
    }

    function viewProduct(id, returnToValidation = false) {
        const p = Storage.getById(PRODUCTS_STORE, id);
        if (!p) return;

        const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        const paintMaterials = Storage.getAll(PAINT_STORE) || [];
        const paintMap = {};
        paintMaterials.forEach(pm => { if (pm.id) paintMap[pm.id] = pm; });
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const productsById = {};
        products.forEach(row => { if (row.id) productsById[row.id] = row; });
        const injMaterials = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const usedMats = injMaterials.filter(m => (m.productIds || []).includes(id));

        const field = (label, valueHtml) => `
            <div style="display:flex;gap:12px;padding:8px 0;border-bottom:1px solid var(--border-color);align-items:flex-start;">
                <div style="width:110px;flex-shrink:0;color:var(--text-muted);font-size:0.82rem;">${label}</div>
                <div style="flex:1;font-size:0.88rem;">${valueHtml || '-'}</div>
            </div>`;
        const paintName = pid => _isNoNeedPaintSelection(pid) ? '사용불필요' : (pid && paintMap[pid] ? esc(paintMap[pid].name) : (pid ? '미등록' : '-'));
        const procHtml = [1, 2, 3, 4].map(n => {
            const proc = String(p['process' + n] || '').trim();
            if (!proc) return '';
            const cvt = p['cvt' + n] || '-';
            const ct = p['ct' + n] || '-';
            const splitTxt = _isLaserProc(proc) && (String(p['engraveCt' + n] || '').trim() || String(p['jigCt' + n] || '').trim())
                ? ` <span style="opacity:0.75;">(각인 ${esc(p['engraveCt' + n] || '0')} + 지그 ${esc(p['jigCt' + n] || '0')})</span>` : '';
            const orTag = _isProductAltSlot(p, n) ? '<span style="color:#7c3aed;font-weight:700;font-size:0.75rem;margin-right:4px;">또는</span>' : '';
            return `${orTag}<span class="badge badge-info" style="margin:0 4px 4px 0;white-space:nowrap;">${esc(proc)} <span style="opacity:0.75;">${esc(cvt)}|${esc(ct)}</span>${splitTxt}</span>`;
        }).filter(Boolean).join('');
        const paintHtml = (Array.isArray(p.paintMaterials) ? p.paintMaterials : []).length
            ? (p.paintMaterials || []).map(row => {
                const spec = row.paintSpec || (row.mainId && paintMap[row.mainId] ? paintMap[row.mainId].paintSpec : '') || '-';
                const tag = row.processTag ? `[${esc(row.processTag)}] ` : '';
                return `<div style="font-size:0.82rem;line-height:1.5;margin-bottom:4px;">${tag}<strong>${esc(spec)}</strong> · ${paintName(row.mainId || row.paintMaterialId)} / ${paintName(row.hardId)} / ${paintName(row.thinnerId)}</div>`;
            }).join('')
            : '-';
        const injHtml = usedMats.length
            ? usedMats.map(m => `<div style="font-size:0.82rem;line-height:1.5;margin-bottom:4px;">${esc(m.injPartName || '-')} · ${esc(m.injColor || '-')} · ${esc(m.supplier || '-')}</div>`).join('')
            : '-';
        const linkedHtml = p.linkedProductId && productsById[p.linkedProductId]
            ? esc(`${productsById[p.linkedProductId].partName || '-'} (${productsById[p.linkedProductId].customer || '-'})`)
            : '-';
        const itemTypeBadge = p.itemType === '양산품'
            ? '<span class="badge" style="background:rgba(52,211,153,0.15);color:var(--accent-green);">양산</span>'
            : p.itemType === '개발품'
            ? '<span class="badge" style="background:rgba(59,130,246,0.15);color:var(--accent-blue);">개발</span>'
            : ItemType.isAs(p.itemType)
            ? '<span class="badge" style="background:rgba(245,158,11,0.15);color:#d97706;">A/S품</span>'
            : esc(p.itemType);

        const editJs = returnToValidation
            ? `UIUtils.closeModal();setTimeout(function(){SettingsModule.editProduct('${id}', true);},80);`
            : `UIUtils.closeModal();setTimeout(function(){SettingsModule.editProduct('${id}');},80);`;
        const closeJs = returnToValidation ? 'SettingsModule.openPaintValidationModal()' : 'UIUtils.closeModal()';

        UIUtils.showModal(`제품 정보 — ${esc(p.partName || '-')}`, `
            <div style="padding:2px 0;">
                ${field('차종', esc(p.carModel))}
                ${field('품명', `<strong>${esc(p.partName)}</strong>`)}
                ${field('도장 컬러', esc(p.color))}
                ${field('품목구분', itemTypeBadge)}
                ${field('납품처', esc(p.customer))}
                ${field('납품포장용량', p.packUnit ? esc(p.packUnit) : '-')}
                ${field('관리코드', esc(p.productCode || p.code))}
                ${field('제조 공정', procHtml || '-')}
                ${field('외관 검사', esc(p.appearanceInspType || '-'))}
                ${field('사용 사출 자재', injHtml)}
                ${field('도료 자재', paintHtml)}
                ${field('레이저 분리 연결', linkedHtml)}
            </div>
        `, `
            <button class="btn btn-secondary" onclick="${closeJs}">닫기</button>
            <button class="btn btn-outline" onclick="${editJs}">수정</button>
            <button class="btn btn-danger" onclick="SettingsModule.removeProduct('${id}')">삭제</button>
        `, 'lg');
    }

    function editProduct(id, returnToValidation = false) {
        const p = Storage.getById(PRODUCTS_STORE, id);
        if (!p) return;
        UIUtils.showModal({ title: '제품 수정', body: _productFormHTML(p, 'editProd'), footer: `
            <button class="btn btn-secondary" onclick="${returnToValidation ? 'SettingsModule.openPaintValidationModal()' : 'UIUtils.closeModal()'}">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.updateProduct('${id}', ${returnToValidation ? 'true' : 'false'})">저장</button>
        `, size: 'xxxl', noBackdropClose: true });
        setTimeout(async () => {
            // 품명/컬러 변경 시 코드 자동 갱신
            const upd = () => {
                const cm = document.getElementById('editProdCarModel').value.trim();
                const pn = document.getElementById('editProdPartName').value.trim();
                const cl = document.getElementById('editProdColor').value.trim();
                const codeEl = document.getElementById('editProdCode');
                if (codeEl && !codeEl.value) codeEl.value = (cm && pn && cl) ? generateProductCode(cm, pn, cl) : '';
            };
            ['editProdCarModel', 'editProdPartName', 'editProdColor'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('input', upd);
            });
        }, 100);
    }

    async function updateProduct(id, returnToValidation = false) {
        const data = _collectProductForm('editProd');
        if (!data.partName) {
            UIUtils.toast('품명은 필수입니다.', 'warning');
            return;
        }
        if (!data.process1) {
            UIUtils.toast('제조공정-1을 선택하세요. ("선택 안함" 상태로는 저장할 수 없습니다)', 'warning');
            return;
        }

        // ── 품명 변경 감지 (저장 전에 원본 읽기) ───────────────────
        const oldRec     = Storage.getById(PRODUCTS_STORE, id);
        const oldPartName = (oldRec && oldRec.partName) ? oldRec.partName.trim() : '';
        const newPartName = data.partName.trim();
        const partNameChanged = oldPartName && newPartName && oldPartName !== newPartName;

        data.displayName = `${data.carModel} ${data.partName} ${data.color}`.trim();
        data.paintMaterials = _preservePaintRowIdsOnSave(
            data.paintMaterials,
            oldRec && oldRec.paintMaterials
        );
        await Storage.update(PRODUCTS_STORE, id, data);

        // ── 사출 자재 수정/신규 등록 (편집 모드가 활성화된 경우) ────
        const injEditMode = document.getElementById('editProdInjEditMode');
        let injMatChanged = false;
        if (injEditMode && injEditMode.style.display !== 'none') {
            const countEl = document.getElementById('editProdInjEditCount');
            const count = countEl ? parseInt(countEl.value) || 0 : 0;
            const g = elId => (document.getElementById(elId) || {}).value || '';
            for (let i = 0; i < count; i++) {
                const matId       = g(`editProdEditInjId_${i}`);
                const linkId      = g(`editProdEditInjLinkId_${i}`).trim();
                const injPartName = g(`editProdEditInjPartName_${i}`).trim();
                const injColor    = g(`editProdEditInjColor_${i}`).trim();
                const supplier    = g(`editProdEditInjSupplier_${i}`).trim();
                const unitPrice   = g(`editProdEditInjPrice_${i}`).trim();
                const cavityCount = g(`editProdEditInjCavity_${i}`).trim();
                const weight      = g(`editProdEditInjWeight_${i}`).trim();

                if (matId) {
                    // 기존 연결 자재 수정
                    await Storage.update(INJECT_MAT_STORE, matId, {
                        injPartName, injColor, supplier, unitPrice, cavityCount, weight,
                        mfgProductName: data.partName
                    });
                    injMatChanged = true;
                } else if (linkId) {
                    // 피커에서 기존 자재 선택 → 연결만 추가
                    const existingMat = Storage.getById(INJECT_MAT_STORE, linkId);
                    if (existingMat) {
                        const existingIds = existingMat.productIds || [];
                        if (!existingIds.includes(id)) {
                            await Storage.update(INJECT_MAT_STORE, linkId, {
                                productIds: [...existingIds, id],
                                mfgProductName: data.partName
                            });
                            injMatChanged = true;
                        }
                    }
                } else if (injPartName) {
                    // 신규 자재 등록 (부품명이 입력된 경우에만)
                    const newMat = {
                        carModel:       data.carModel || '',
                        injPartName,
                        injColor,
                        supplier,
                        unitPrice,
                        cavityCount,
                        weight,
                        mfgProductName: data.partName,
                        mfgProductName2: '',
                        productIds:     [id]
                    };
                    await Storage.add(INJECT_MAT_STORE, newMat);
                    injMatChanged = true;
                }
            }
        }

        UIUtils.closeModal();
        UIUtils.toast(injMatChanged ? '제품 및 사출 자재가 저장되었습니다.' : '수정되었습니다.', 'success');

        if (returnToValidation) {
            openPaintValidationModal();
        } else {
            renderTabContent();
        }

        // ── 품명이 변경된 경우 → 전체 이력 일괄 변경 질의 ───────────
        // 제품 수정 모달을 닫은 뒤 띄워야 확인창이 가려지지 않는다.
        if (partNameChanged) {
            setTimeout(function() {
                _askCascadeRename(oldPartName, newPartName, data.color || '', 'product');
            }, 80);
        }
    }

    function removeProduct(id) {
        UIUtils.confirm('이 제품을 삭제하시겠습니까?', async () => {
            await Storage.remove(PRODUCTS_STORE, id);
            UIUtils.closeModal();
            UIUtils.toast('삭제되었습니다.', 'success');
            renderTabContent();
        });
    }

    // =====================================================
    // 제품 CSV 다운로드 / 일괄 업로드
    // =====================================================
    function downloadProductCSV() {
        const products = Storage.getAll(PRODUCTS_STORE);
        const allPaints = Storage.getAll(PAINT_STORE) || [];
        const injMats   = Storage.getAll(INJECT_MAT_STORE) || [];

        // 도료 ID → 이름 조회 맵
        const paintMap = {};
        allPaints.forEach(p => { paintMap[p.id] = p; });

        // 도료 행은 항상 4행 고정 (A~AP = 42컬럼 일치)
        const paintRowCount = 4;

        // 헤더 구성: 기본 + 도료N(사양/주제/경화제/희석제) + 사출자재
        const headers = [...PRODUCT_COLUMNS.map(c => c.label), '관리코드'];
        for (let i = 1; i <= paintRowCount; i++) {
            headers.push(`도료${i}_사양`, `도료${i}_주제`, `도료${i}_경화제`, `도료${i}_희석제`);
        }
        headers.push('사출자재_생산처', '사출자재_품명', '사출자재_컬러', '사출자재_단가');

        const rows = products.length > 0 ? products.map(p => {
            const row = [...PRODUCT_COLUMNS.map(c => p[c.key] || ''), p.code || ''];

            // 도료 정보
            const pm = p.paintMaterials || [];
            for (let i = 0; i < paintRowCount; i++) {
                const pr = pm[i];
                if (pr) {
                    const mainP    = paintMap[pr.mainId];
                    const hardP    = paintMap[pr.hardId];
                    const thinnerP = paintMap[pr.thinnerId];
                    row.push(
                        pr.paintSpec || '',
                        mainP    ? mainP.name    : (pr.mainId    || ''),
                        hardP    ? hardP.name    : (pr.hardId    || ''),
                        thinnerP ? thinnerP.name : (pr.thinnerId || '')
                    );
                } else {
                    row.push('', '', '', '');
                }
            }

            // 사출자재 정보 (품명 일치 첫 번째)
            const pName = (p.partName || '').trim();
            const mat = injMats.find(m =>
                (m.mfgProductName  || '').trim() === pName ||
                (m.mfgProductName2 || '').trim() === pName
            );
            row.push(
                mat ? (mat.supplier    || '') : '',
                mat ? (mat.injPartName || '') : '',
                mat ? (mat.injColor    || '') : '',
                mat ? (mat.unitPrice   || '') : ''
            );

            return row;
        }) : [Array(headers.length).fill('')];

        Storage.exportToCSV(headers, rows, '제품_정보');
        UIUtils.toast('CSV 다운로드 완료 (엑셀에서 편집 후 재업로드 하세요)', 'success');
    }

    function _parseProductCSVLine(line, sep) {
        const result = [];
        let cur = '',
            inQ = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"') {
                if (inQ && line[i + 1] === '"') {
                    cur += '"';
                    i++;
                } else inQ = !inQ;
            } else if (ch === sep && !inQ) {
                result.push(cur.trim());
                cur = '';
            } else cur += ch;
        }
        result.push(cur.trim());
        return result;
    }

    function _parseProductText(text) {
        const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim().split('\n');
        if (!lines.length) return [];
        const sep = lines[0].includes('\t') ? '\t' : ',';
        const parsed = lines.map(l => _parseProductCSVLine(l, sep));
        const hdrKw = ['차종', '품명', 'carmodel', 'partname'];
        const first = parsed[0].map(c => c.toLowerCase());
        const isHeader = hdrKw.some(kw => first.includes(kw));
        const dataRows = isHeader ? parsed.slice(1) : parsed;

        // 도료명 → ID 역매핑
        const allPaints = Storage.getAll(PAINT_STORE) || [];
        const nameToId = {};
        allPaints.forEach(pm => { if (pm.name) nameToId[pm.name.trim()] = pm.id; });

        // 컬럼 시작 인덱스 상수
        const CODE_IDX        = PRODUCT_COLUMNS.length;      // 21 (V열)
        const PAINT_COL_START = CODE_IDX + 1;                // 22 (W열)
        const PAINT_ROW_COUNT = 4;
        const INJ_COL_START   = PAINT_COL_START + PAINT_ROW_COUNT * 4; // 38 (AM열)

        return dataRows
            .filter(row => row.some(c => c !== ''))
            .map(row => {
                const p = {};
                PRODUCT_COLUMNS.forEach((col, idx) => {
                    p[col.key] = row[idx] || '';
                });
                p.code = row[CODE_IDX] || ''; // V열 관리코드

                // ── 도료 정보 파싱 (W~AL, 4행 × 4필드) ──
                const paintMaterials = [];
                for (let i = 0; i < PAINT_ROW_COUNT; i++) {
                    const base      = PAINT_COL_START + i * 4;
                    const spec      = (row[base]   || '').trim();
                    const mainName  = (row[base+1] || '').trim();
                    const hardName  = (row[base+2] || '').trim();
                    const thinnerNm = (row[base+3] || '').trim();
                    if (spec || mainName || hardName || thinnerNm) {
                        paintMaterials.push({
                            paintSpec: spec,
                            mainId:    nameToId[mainName]  || '',
                            hardId:    nameToId[hardName]  || '',
                            thinnerId: nameToId[thinnerNm] || ''
                        });
                    }
                }
                if (paintMaterials.length) p.paintMaterials = paintMaterials;

                // ── 사출자재 (AM~AP) ── 참조 전용, 제품 레코드에 저장 안 함 ──
                // row[INJ_COL_START] ~ row[INJ_COL_START+3] : 공급처, 품명, 컬러, 단가

                return p;
            })
            .filter(p => p.partName);
    }

    function _renderProductUploadPreview(rows) {
        const box = document.getElementById('prodUploadPreview');
        const btn = document.getElementById('prodUploadConfirmBtn');
        if (!rows.length) {
            box.innerHTML = '<p style="color:var(--accent-red);padding:8px;">유효한 데이터가 없습니다. 열 순서를 확인해주세요.</p>';
            btn.style.display = 'none';
            return;
        }
        box.innerHTML = `
            <div style="margin-bottom:8px;font-size:0.85rem;color:var(--text-secondary);">
                총 <strong>${rows.length}건</strong> 인식됨
                <span style="color:var(--text-muted);font-size:0.78rem;">(품명 없는 행 제외됨)</span>
            </div>
            <div style="overflow-x:auto;max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;">
                <table style="width:100%;border-collapse:collapse;font-size:0.78rem;white-space:nowrap;">
                    <thead>
                        <tr style="background:var(--bg-secondary);position:sticky;top:0;">
                            ${PRODUCT_COLUMNS.map(c => `<th style="padding:5px 10px;text-align:left;color:var(--text-secondary);">${c.label}</th>`).join('')}
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map(r => `
                            <tr style="border-top:1px solid var(--border);">
                                ${PRODUCT_COLUMNS.map(c => `<td style="padding:4px 10px;">${r[c.key] || '-'}</td>`).join('')}
                            </tr>`).join('')}
                    </tbody>
                </table>
            </div>`;
        btn.style.display = '';
        window._productUploadRows = rows;
    }

    function openProductUploadModal() {
        window._productUploadRows = [];

        // 열 index → Excel 열 문자 변환
        function colLetter(i) {
            return i < 26
                ? String.fromCharCode(65 + i)
                : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
        }

        // 기본 제품 컬럼 안내 (A~U)
        const prodGuide = PRODUCT_COLUMNS.map((c, i) =>
            `<span style="background:var(--bg-primary);border-radius:4px;padding:2px 6px;">${colLetter(i)}: ${c.label}</span>`
        ).join(' ');

        // 도료 컬럼 안내 (W~AL, 4행 × 4필드)
        const PAINT_START = PRODUCT_COLUMNS.length + 1; // 22
        const paintLabels = ['사양', '주제', '경화제', '희석제'];
        const paintGuide = [1,2,3,4].map(n => {
            const base = PAINT_START + (n-1) * 4;
            return paintLabels.map((lbl, j) =>
                `<span style="background:var(--bg-primary);border-radius:4px;padding:2px 6px;">${colLetter(base+j)}: 도료${n}_${lbl}</span>`
            ).join(' ');
        }).join(' ');

        // 사출자재 컬럼 안내 (AM~AP, 참조 전용)
        const INJ_START = PAINT_START + 4 * 4; // 38
        const injLabels = ['생산처', '품명', '컬러', '단가'];
        const injGuide = injLabels.map((lbl, j) =>
            `<span style="background:var(--bg-primary);border-radius:4px;padding:2px 6px;opacity:0.7;">${colLetter(INJ_START+j)}: 사출자재_${lbl}</span>`
        ).join(' ');

        UIUtils.showModal('제품 정보 일괄 업로드', `
            <div style="background:var(--bg-secondary);border-radius:8px;padding:12px 16px;margin-bottom:16px;font-size:0.825rem;line-height:2;">
                <div style="font-weight:600;margin-bottom:6px;">📋 열 순서 (엑셀 A~AP열, 총 42열)</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:4px;">${prodGuide}</div>
                <div style="color:var(--text-muted);font-size:0.78rem;margin-bottom:4px;">V열(관리코드)이 있으면 사용, 없으면 자동 생성됩니다.</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:4px;padding-top:6px;border-top:1px dashed var(--border);">${paintGuide}</div>
                <div style="color:var(--text-muted);font-size:0.78rem;margin-bottom:4px;">도료 주제·경화제·희석제는 도료명으로 조회 후 ID 연결됩니다. 비워도 됩니다.</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px;padding-top:6px;border-top:1px dashed var(--border);">${injGuide}</div>
                <div style="color:var(--text-muted);font-size:0.78rem;">사출자재 열(AM~AP)은 참조 전용 — 업로드 시 무시됩니다.</div>
            </div>

            <div style="margin-bottom:4px;">
                <label class="form-label" style="margin-bottom:4px;">① CSV 파일 선택</label>
                <input type="file" id="prodUploadFile" accept=".csv,.tsv,.txt"
                    class="form-input" style="padding:6px;"
                    onchange="SettingsModule.handleProductUploadFile(this)">
            </div>

            <div style="text-align:center;color:var(--text-muted);padding:8px 0;font-size:0.85rem;">— 또는 —</div>

            <div style="margin-bottom:14px;">
                <label class="form-label" style="margin-bottom:4px;">② 엑셀에서 복사 후 붙여넣기 <span style="color:var(--text-muted);font-weight:400;">(헤더 포함 가능)</span></label>
                <textarea id="prodUploadText" class="form-textarea" rows="7"
                    placeholder="엑셀에서 A~AP열 범위 선택 → Ctrl+C → 여기서 Ctrl+V"
                    style="font-family:monospace;font-size:0.8rem;resize:vertical;"
                    oninput="SettingsModule.handleProductUploadText()"></textarea>
            </div>

            <div id="prodUploadPreview" style="margin-bottom:12px;"></div>

            <div id="prodUploadOptions" style="display:none;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;">
                <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.875rem;">
                    <input type="checkbox" id="prodUploadReplace" style="width:16px;height:16px;">
                    <span>기존 제품 정보 전체 삭제 후 교체
                        <span style="color:var(--accent-red);font-size:0.78rem;display:block;margin-top:1px;">
                            ⚠️ 체크 안 하면 기존 데이터에 추가됩니다
                        </span>
                    </span>
                </label>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" id="prodUploadConfirmBtn" style="display:none;"
                onclick="SettingsModule.confirmProductUpload()">
                <span class="material-symbols-outlined">upload</span> 업로드 확인
            </button>
        `);
    }

    function handleProductUploadFile(input) {
        const file = input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = e => {
            document.getElementById('prodUploadText').value = '';
            const rows = _parseProductText(e.target.result);
            _renderProductUploadPreview(rows);
            document.getElementById('prodUploadOptions').style.display = rows.length ? '' : 'none';
        };
        reader.readAsText(file, 'UTF-8');
    }

    function handleProductUploadText() {
        const text = document.getElementById('prodUploadText').value;
        if (!text.trim()) {
            document.getElementById('prodUploadPreview').innerHTML = '';
            document.getElementById('prodUploadConfirmBtn').style.display = 'none';
            document.getElementById('prodUploadOptions').style.display = 'none';
            return;
        }
        const rows = _parseProductText(text);
        _renderProductUploadPreview(rows);
        document.getElementById('prodUploadOptions').style.display = rows.length ? '' : 'none';
    }

    async function confirmProductUpload() {
        const rows = window._productUploadRows || [];
        if (!rows.length) {
            UIUtils.toast('업로드할 데이터가 없습니다.', 'warning');
            return;
        }

        const doReplace = document.getElementById('prodUploadReplace').checked;

        // 데이터 정제: 품명 없는 행 제외, ID/code/displayName 부여 (순차 처리로 ID 충돌 방지)
        const ts = new Date().toISOString();
        const newItems = [];
        let seq = 0;
        for (const r of rows) {
            if (!r.partName) continue;
            const item = { ...r };
            if (!item.id) item.id = Date.now().toString(36) + (++seq).toString(36).padStart(3,'0') + Math.random().toString(36).substr(2, 5);
            if (!item.createdAt) item.createdAt = ts;
            if (!item.code) item.code = generateProductCode(item.carModel, item.partName, item.color);
            item.displayName = `${item.carModel || ''} ${item.partName || ''} ${item.color || ''}`.trim();
            newItems.push(item);
        }

        if (!newItems.length) {
            UIUtils.toast('유효한 데이터(품명 있는 행)가 없습니다.', 'warning');
            return;
        }

        try {
            if (doReplace) {
                // ── 전체 교체: bulk API (DELETE + INSERT) ──
                await Storage.saveAll(PRODUCTS_STORE, newItems);
            } else {
                // ── 개별 추가: API await 후 캐시 갱신 ──
                const cacheArr = Storage.getAll(PRODUCTS_STORE);
                for (const item of newItems) {
                    await ApiClient.save(PRODUCTS_STORE, item);
                    cacheArr.push(item);
                }
            }

            // DB 최신 상태로 캐시 재동기화
            await Storage.refresh(PRODUCTS_STORE);

            UIUtils.closeModal();
            UIUtils.toast(`${newItems.length}건 업로드 완료${doReplace ? ' (기존 데이터 교체)' : ' (기존 데이터에 추가)'}`, 'success');
            renderTabContent();
        } catch (e) {
            console.error('제품 업로드 실패:', e);
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    // =====================================================
    // 사출자재 관리 탭
    // =====================================================
    const INJECT_MAT_STORE = DB.STORES.INJECTION_MATERIALS;

    const INJECT_MAT_COLUMNS = [
        { key: 'carModel',        label: '차종'       },
        { key: 'supplier',        label: '생산처'     },
        { key: 'injPartName',     label: '사출품명'   },
        { key: 'injColor',        label: '컬러'       },
        { key: 'unitPrice',       label: '단가'       },
        { key: 'itemType',        label: '품목구분'   },
        { key: 'mfgProductName',  label: '제작품목1'  },
        { key: 'mfgProductName2', label: '제작품목2'  },
        { key: 'weight',          label: '중량(g)'    },
        { key: 'rawMatName',      label: '원재료명'   },
        { key: 'rawMatColor',     label: '원재료 컬러' }
    ];

    /** 사출자재 품목구분: 양산 / A/S / 개발 (양산품·A/S품 등 저장값 정규화) */
    function _normInjMatItemType(t) {
        const s = String(t || '').trim();
        if (!s) return '';
        const n = s.replace(/품$/u, '').replace(/용$/u, '').trim();
        if (n === '양산') return '양산';
        if (ItemType.isAs(s)) return ItemType.AS;
        if (n === '개발') return '개발';
        if (/양산/.test(s)) return '양산';
        if (/A\/?S/i.test(s)) return ItemType.AS;
        if (/개발/.test(s)) return '개발';
        return '';
    }

    function _injMatItemTypeRank(t) {
        const n = _normInjMatItemType(t);
        if (n === '양산') return 0;
        if (n === ItemType.AS) return 1;
        if (n === '개발') return 2;
        return 3;
    }

    function _injMatItemTypeBadge(t) {
        const n = _normInjMatItemType(t);
        if (n === '양산') {
            return '<span class="badge" style="background:rgba(52,211,153,0.15);color:var(--accent-green);border:1px solid var(--accent-green);font-size:.68rem;">양산</span>';
        }
        if (n === ItemType.AS) {
            return '<span class="badge" style="background:rgba(245,158,11,0.15);color:#d97706;border:1px solid #d97706;font-size:.68rem;">A/S품</span>';
        }
        if (n === '개발') {
            return '<span class="badge" style="background:rgba(59,130,246,0.15);color:var(--accent-blue);border:1px solid var(--accent-blue);font-size:.68rem;">개발</span>';
        }
        return '<span style="color:var(--text-muted);font-size:0.75rem;">-</span>';
    }

    /** 사출 자재 품목구분 칸이 연결 제품 구분과 다른지(구분확인) */
    function _injMatTypeMismatch(m) {
        return ItemType.typeMismatch(m && m.itemType, ItemType.linkedProducts(m));
    }
    /** 목록·상세의 품목구분 칸 — 제품 기준 구분 배지 + 저장값이 다르면 '구분확인' */
    function _injMatTypeCell(m, productsById) {
        const badge = _injMatItemTypeBadge(_injMatEffectiveItemType(m, productsById));
        return _injMatTypeMismatch(m)
            ? badge + ' ' + ItemType.mismatchBadge(m.itemType, ItemType.linkedProducts(m))
            : badge;
    }

    function _injMatEffectiveItemType(m, productsById) {
        // A/S 여부는 자재 칸이 아니라 그 자재로 만드는 제품으로 판정한다(ItemType.materialIsAs).
        if (ItemType.materialIsAs(m)) return ItemType.AS;
        const own = _normInjMatItemType(m && m.itemType);
        if (own && (own !== ItemType.AS || !ItemType.linkedProducts(m).length)) return own;
        const ids = (m && Array.isArray(m.productIds)) ? m.productIds : [];
        for (let i = 0; i < ids.length; i++) {
            const p = productsById && productsById[ids[i]];
            const fromProd = _normInjMatItemType(p && p.itemType);
            if (fromProd) return fromProd;
        }
        return '';
    }

    function filterInjectMatList() {
        const supplierEl  = document.getElementById('injectMatSupplierFilter');
        const carModelEl  = document.getElementById('injectMatCarModelFilter');
        const itemTypeEl  = document.getElementById('injectMatItemTypeFilter');
        if (!supplierEl) return;

        const selectedSupplier = supplierEl.value;
        const selectedCarModel = carModelEl ? carModelEl.value : '';
        const selectedItemType = itemTypeEl ? itemTypeEl.value : '';

        const tbody = document.querySelector('#settingsContent .data-table tbody');
        if (!tbody) return;

        const rows = tbody.querySelectorAll('tr');
        let visibleCount = 0;

        // 데이터가 없는 경우의 메시지 행 처리
        if (rows.length === 1 && rows[0].cells.length === 1) return;

        rows.forEach(row => {
            const rowSupplier  = (row.dataset.supplier  || '');
            const rowCarModel  = (row.dataset.carModel  || '');
            const rowItemType  = (row.dataset.itemType  || '');
            const matchSupplier = selectedSupplier === '' || rowSupplier === selectedSupplier;
            const matchCarModel = selectedCarModel === '' || rowCarModel === selectedCarModel;
            const matchItemType = selectedItemType === ''
                || (selectedItemType === '__check__' ? row.dataset.typeCheck === '1'
                    : selectedItemType === '__unset__' ? !rowItemType : rowItemType === selectedItemType);

            if (matchSupplier && matchCarModel && matchItemType) {
                row.style.display = '';
                visibleCount++;
            } else {
                row.style.display = 'none';
            }
        });

        const countSpan = document.getElementById('injectMatCount');
        if (countSpan) countSpan.textContent = visibleCount;
    }

    // 사출자재 중복 데이터 자동 정리
    // 중복 기준: carModel + supplier + injPartName + injColor 동일
    // 정리한 경우 true 반환, 이미 깨끗하면 false 반환
    async function _deduplicateInjectMats() {
        const items = Storage.getAll(INJECT_MAT_STORE) || [];
        const seen = new Map(); // key → 첫 번째 항목 id
        const deduped = [];

        for (const item of items) {
            const key = [
                (item.carModel    || '').trim(),
                (item.supplier    || '').trim(),
                (item.injPartName || '').trim(),
                (item.injColor    || '').trim()
            ].join('||');

            if (!seen.has(key)) {
                seen.set(key, item.id);
                deduped.push(item);
            }
            // 중복이면 deduped에 추가하지 않음 (제거)
        }

        const removedCount = items.length - deduped.length;
        if (removedCount === 0) return false;

        await Storage.saveAll(INJECT_MAT_STORE, deduped);
        await Storage.refresh(INJECT_MAT_STORE);
        UIUtils.toast(`사출자재 중복 ${removedCount}건 정리 완료 (${deduped.length}건 유지)`, 'success');
        return true;
    }

    function renderInjectMatTab(el) {
        // 중복 데이터 감지 시 자동 정리 후 재렌더
        _deduplicateInjectMats().then(cleaned => {
            if (cleaned) renderInjectMatTab(el);
        }).catch(() => {});

        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const productsById = {};
        products.forEach(p => { if (p && p.id) productsById[p.id] = p; });

        const items = Storage.getAll(INJECT_MAT_STORE).sort((a, b) =>
            _injMatItemTypeRank(_injMatEffectiveItemType(a, productsById)) - _injMatItemTypeRank(_injMatEffectiveItemType(b, productsById)) ||
            (a.carModel || '').localeCompare(b.carModel || '', 'ko') ||
            (a.injPartName || '').localeCompare(b.injPartName || '', 'ko')
        );
        const uniqueSuppliers  = [...new Set(items.map(m => m.supplier).filter(Boolean))].sort();
        const uniqueCarModels  = UIUtils.sortCarModels(items.map(m => m.carModel), items);

        // 원재료 실시간 매칭 헬퍼 (injPartName → usedFor + injColor → color 동시 매칭)
        const rawMats = Storage.getAll(DB.STORES.RAW_MATERIALS) || [];
        function _colorMatch(rawColor, injColor) {
            if (!rawColor || !injColor) return false;
            const rc = rawColor.toLowerCase();
            const ic = injColor.toLowerCase();
            return rc.split(/[,，\/]/).map(s => s.trim()).some(c => c && (ic.includes(c) || c.includes(ic)));
        }
        function _findMatchedRawMats(injPartName, injColor) {
            if (!injPartName) return [];
            const byPart = rawMats.filter(r =>
                r.usedFor && r.usedFor.split(/[,，]/).map(s => s.trim()).includes(injPartName.trim())
            );
            // 컬러까지 매칭되는 것 우선, 없으면 품명 매칭만
            const byBoth = injColor ? byPart.filter(r => _colorMatch(r.color, injColor)) : [];
            return byBoth.length > 0 ? byBoth : byPart;
        }

        el.innerHTML = `
            <div class="card">
                <div class="card-header" style="flex-wrap: wrap; gap: 10px;">
                    <div style="display:flex; align-items:center; gap: 12px; flex-wrap:wrap;">
                        <h4 style="margin:0;"><span class="material-symbols-outlined">inventory_2</span> 사출품 목록 (<span id="injectMatCount">${items.length}</span>건)</h4>
                        <select id="injectMatCarModelFilter" class="form-input" style="width: 130px; padding: 4px 8px;" onchange="SettingsModule.filterInjectMatList()">
                            <option value="">전체 차종</option>
                            ${uniqueCarModels.map(c => `<option value="${c}">${c}</option>`).join('')}
                        </select>
                        <select id="injectMatSupplierFilter" class="form-input" style="width: 140px; padding: 4px 8px;" onchange="SettingsModule.filterInjectMatList()">
                            <option value="">전체 생산처</option>
                            ${uniqueSuppliers.map(s => `<option value="${s}">${s}</option>`).join('')}
                        </select>
                        <select id="injectMatItemTypeFilter" class="form-input" style="width: 110px; padding: 4px 8px;" onchange="SettingsModule.filterInjectMatList()">
                            <option value="">전체 구분</option>
                            <option value="양산">양산</option>
                            <option value="A/S품">A/S품</option>
                            <option value="개발">개발</option>
                            <option value="__unset__">미지정</option>
                            <option value="__check__">구분확인</option>
                        </select>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button class="btn btn-outline" onclick="SettingsModule.downloadInjectMatCSV()">
                            <span class="material-symbols-outlined">download</span> CSV 다운로드
                        </button>
                        <button class="btn btn-outline" style="border-color:#6366f1;color:#4f46e5;"
                                onclick="SettingsModule.openMfgMatchingReview()"
                                title="사출자재 제작품목(productIds) ↔ 제품 정보 연결 상태를 검증합니다">
                            <span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;">verified</span>
                            사출자재 검증
                        </button>
                        <button class="btn btn-primary" onclick="SettingsModule.openAddInjectMatModal()">
                            <span class="material-symbols-outlined">add</span> 자재 추가
                        </button>
                    </div>
                </div>
                <div class="card-body" style="padding:0;">
                    <div class="data-table-wrapper">
                        <table class="data-table">
                            <thead>
                                <tr>
                                    <th>No</th>
                                    <th>차종</th>
                                    <th style="white-space:nowrap;">품목구분</th>
                                    <th>생산처</th>
                                    <th>사출품명</th>
                                    <th>컬러</th>
                                    <th>단가</th>
                                    <th>제작품목1</th>
                                    <th>제작품목2</th>
                                    <th style="text-align:right;">중량(g)</th>
                                    <th>원재료명</th>
                                    <th>원재료 컬러</th>
                                    <th>작업</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${items.length === 0 ?
                `<tr><td colspan="13" style="text-align:center;padding:40px;color:var(--text-muted);">등록된 사출품이 없습니다.</td></tr>` :
                items.map((m, i) => {
                    // rawMatId가 직접 지정된 경우 그것을 우선 표시; 없으면 usedFor 자동매칭
                    let rawMatName, rawMatColor, matchedCount = 0;
                    if (m.rawMatId) {
                        const manualMat = rawMats.find(r => r.id === m.rawMatId);
                        rawMatName  = manualMat ? (manualMat.matName || '-') : (m.rawMatName || '-');
                        rawMatColor = manualMat ? (manualMat.color  || '-') : (m.rawMatColor || '-');
                    } else {
                        const matched = _findMatchedRawMats(m.injPartName, m.injColor);
                        matchedCount = matched.length;
                        rawMatName  = matched.length > 0 ? matched.map(r => r.matName).filter(Boolean).join(', ') : (m.rawMatName || '-');
                        rawMatColor = matched.length > 0 ? matched.map(r => r.color).filter(Boolean).join(', ') : (m.rawMatColor || '-');
                    }
                    const itemType = _injMatEffectiveItemType(m, productsById);
                    return `
                                        <tr data-supplier="${m.supplier || ''}" data-car-model="${m.carModel || ''}" data-item-type="${itemType}" data-type-check="${_injMatTypeMismatch(m) ? '1' : ''}">
                                            <td>${i + 1}</td>
                                            <td style="white-space:nowrap;">${m.carModel || '-'}</td>
                                            <td style="text-align:center;white-space:nowrap;">${_injMatTypeCell(m, productsById)}</td>
                                            <td style="white-space:nowrap;">${m.supplier || '-'}</td>
                                            <td style="white-space:nowrap;"><strong>${m.injPartName || '-'}</strong></td>
                                            <td style="white-space:nowrap;">${m.injColor || '-'}</td>
                                            <td style="text-align:right;">${m.unitPrice ? Number(m.unitPrice).toLocaleString() : '-'}</td>
                                            <td>${m.mfgProductName || '-'}</td>
                                            <td>${m.mfgProductName2 || '-'}</td>
                                            <td style="text-align:right;">${m.weight ? Number(m.weight).toLocaleString() + ' g' : '-'}</td>
                                            <td>${rawMatName}${matchedCount > 1 ? `<span style="font-size:0.72rem;color:var(--text-muted);margin-left:4px;">(${matchedCount}건)</span>` : ''}</td>
                                            <td>${rawMatColor}</td>
                                            <td>
                                                <button class="btn btn-sm btn-outline" onclick="SettingsModule.viewInjectMat('${m.id}')">보기</button>
                                            </td>
                                        </tr>
                                    `;
                }).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    function _injectMatFormHTML(m = {}) {
        const v = k => m[k] !== undefined ? m[k] : '';
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const rawMats = Storage.getAll(DB.STORES.RAW_MATERIALS) || [];
        const uniqueCarModels = UIUtils.sortCarModels(products.map(p => p.carModel), products);
        const carModelOptions = uniqueCarModels.map(c =>
            `<option value="${c}" ${v('carModel') === c ? 'selected' : ''}>${c}</option>`
        ).join('');

        // 제작품목 드롭다운 옵션 생성 (차종 기준 필터)
        const _selCarModel = v('carModel');
        const _productIds  = v('productIds') || [];
        const _filteredProds = _selCarModel
            ? products.filter(p => p.carModel === _selCarModel)
            : products;
        // ID 우선; 없으면 mfgProductName 텍스트로 역매칭하여 선택값 결정
        const _resolveProductId = (slot) => {
            if (_productIds[slot]) return _productIds[slot];
            const fallbackName = slot === 0 ? v('mfgProductName') : v('mfgProductName2');
            if (!fallbackName) return '';
            const found = products.find(p => p.partName && p.partName.trim() === fallbackName.trim()
                && (!_selCarModel || p.carModel === _selCarModel));
            return found ? found.id : '';
        };
        const _prodId1 = _resolveProductId(0);
        const _prodId2 = _resolveProductId(1);
        const _makeProductOptions = (selectedId) => {
            const opts = _filteredProds.map(p =>
                `<option value="${p.id}" ${p.id === selectedId ? 'selected' : ''}>`
                + `${p.partName || ''}${p.color ? ' / ' + p.color : ' / (-)'}`
                + `</option>`
            ).join('');
            return opts;
        };

        // injPartName + injColor 기준으로 원재료 자동 매칭
        const injPartName = v('injPartName');
        const injColor    = v('injColor');
        function _fColorMatch(rawColor, ic) {
            if (!rawColor || !ic) return false;
            const rc = rawColor.toLowerCase(), icc = ic.toLowerCase();
            return rawColor.split(/[,，\/]/).map(s => s.trim()).some(c => c && (icc.includes(c.toLowerCase()) || c.toLowerCase().includes(icc)));
        }
        const byPart = injPartName
            ? rawMats.filter(r => r.usedFor && r.usedFor.split(/[,，]/).map(s => s.trim()).includes(injPartName))
            : [];
        const byBoth = injColor ? byPart.filter(r => _fColorMatch(r.color, injColor)) : [];
        const matchedRawMat = (byBoth.length > 0 ? byBoth : byPart)[0] || null;
        const selectedRawMatId = v('rawMatId') || (matchedRawMat ? matchedRawMat.id : '');

        const rawMatOptions = rawMats.map(r =>
            `<option value="${r.id}" ${selectedRawMatId === r.id ? 'selected' : ''}>` +
            `${r.matName}${r.color ? ' / ' + r.color : ''}${r.supplier ? ' (' + r.supplier + ')' : ''}</option>`
        ).join('');

        // 연결된 제품의 사출매입가 초기 힌트 계산
        const _linkedPids = (_productIds && _productIds.length > 0)
            ? _productIds
            : [_prodId1, _prodId2].filter(Boolean);
        const _priceHintRows = _linkedPids
            .map(pid => products.find(p => p.id === pid))
            .filter(p => p && p.injectionPrice)
            .map(p => {
                const label = (p.partName || '?') + (p.color ? ' (' + p.color + ')' : '');
                const price = Number(p.injectionPrice).toLocaleString();
                const match = v('unitPrice') && Number(v('unitPrice')) === Number(p.injectionPrice);
                return `<span style="background:${match ? 'var(--accent-green)' : 'var(--accent-orange,#ea580c)'};` +
                    `color:#fff;padding:1px 6px;border-radius:3px;font-size:0.72rem;">${label}: ${price}원` +
                    `${match ? ' ✓' : ''}</span>`;
            });

        return `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">차종</label>
                    <select class="form-select" id="imCarModel"
                        onchange="SettingsModule._onInjectMatCarModelChange()">
                        <option value="">-- 선택 --</option>
                        ${carModelOptions}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">생산처</label>
                    <input type="text" class="form-input" id="imSupplier" placeholder="예: 현대모비스" value="${v('supplier')}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">사출품명 <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="imInjPartName" placeholder="예: 프론트 범퍼" value="${v('injPartName')}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">사출 컬러</label>
                    <input type="text" class="form-input" id="imInjColor" placeholder="예: 화이트, 블랙" value="${v('injColor')}">
                </div>
                <div class="form-group">
                    <label class="form-label">단가 (원)</label>
                    <div style="display:flex;align-items:center;gap:6px;">
                        <input type="number" class="form-input" id="imUnitPrice" placeholder="0" min="0" value="${v('unitPrice')}" style="flex:1;">
                        <button type="button" onclick="SettingsModule._syncInjMatPriceFromProduct()"
                            style="white-space:nowrap;flex-shrink:0;padding:0 10px;height:34px;font-size:0.75rem;
                                   background:var(--accent-blue);color:#fff;border:none;border-radius:5px;cursor:pointer;">
                            제품가로 설정
                        </button>
                    </div>
                    <div id="imPriceHint" style="margin-top:5px;display:flex;flex-wrap:wrap;gap:5px;min-height:14px;">
                        ${_priceHintRows.join('')}
                    </div>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">품목구분</label>
                    <select class="form-select" id="imItemType">
                        <option value="" ${!_normInjMatItemType(v('itemType')) ? 'selected' : ''}>-- 선택 --</option>
                        <option value="양산" ${_normInjMatItemType(v('itemType')) === '양산' ? 'selected' : ''}>양산</option>
                        <option value="A/S품" ${_normInjMatItemType(v('itemType')) === ItemType.AS ? 'selected' : ''}>A/S품</option>
                        <option value="개발" ${_normInjMatItemType(v('itemType')) === '개발' ? 'selected' : ''}>개발</option>
                    </select>
                </div>
                <div class="form-group" style="visibility:hidden;"></div>
            </div>
            <!-- 제작품목 동적 리스트 -->
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                <label class="form-label" style="margin:0;">
                    제작품목
                    <span style="font-size:0.72rem;color:var(--accent-orange,#ea580c);font-weight:600;margin-left:4px;">★ 예약 연동 필수</span>
                </label>
                <button type="button" onclick="SettingsModule.addInjMatProductSlot()"
                    style="display:flex;align-items:center;gap:3px;padding:3px 10px;
                           border:1px solid var(--accent-blue);border-radius:5px;background:transparent;
                           color:var(--accent-blue);cursor:pointer;font-size:0.78rem;font-weight:600;">
                    <span class="material-symbols-outlined" style="font-size:14px;">add</span> 제품 추가
                </button>
            </div>
            <div id="imProductList" style="display:flex;flex-direction:column;gap:6px;margin-bottom:4px;">
                ${(() => {
                    // 기존 productIds 배열 기반으로 초기 슬롯 생성 (최소 1개)
                    const initIds = (_productIds && _productIds.length > 0)
                        ? _productIds
                        : (_prodId1 ? [_prodId1, _prodId2].filter(Boolean) : ['']);
                    return initIds.map((pid, idx) => {
                        const isFirst = idx === 0;
                        return `<div id="imProductRow_${idx}" style="display:flex;align-items:center;gap:6px;">
                            <select class="form-select" id="imProductId_${idx}" style="flex:1;"
                                onchange="SettingsModule._onInjectMatPriceHint()">
                                <option value="">-- 제품 선택 (차종 먼저 선택) --</option>
                                ${_makeProductOptions(pid)}
                            </select>
                            ${!isFirst ? `<button type="button" onclick="SettingsModule.removeInjMatProductSlot(${idx})"
                                title="제거"
                                style="flex-shrink:0;width:28px;height:28px;border:1px solid var(--accent-red);
                                       border-radius:5px;background:transparent;color:var(--accent-red);
                                       cursor:pointer;font-size:1rem;line-height:1;display:flex;align-items:center;justify-content:center;">
                                <span class="material-symbols-outlined" style="font-size:16px;">close</span>
                            </button>` : '<div style="width:28px;flex-shrink:0;"></div>'}
                        </div>`;
                    }).join('');
                })()}
            </div>
            <div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:8px;">
                제품 정보에서 선택 — 생산계획과 <strong>ID로 정확히 연결</strong>됩니다. 같은 금형으로 여러 제품 생산 시 추가하세요.
            </div>
            <!-- 하위 호환: 텍스트 기반 매칭용 hidden (기존값 보존) -->
            <input type="hidden" id="imMfgProductName" value="${v('mfgProductName')}">
            <input type="hidden" id="imMfgProductName2" value="${v('mfgProductName2')}">
            <div style="font-size:0.78rem;font-weight:700;color:var(--text-secondary);letter-spacing:0.05em;text-transform:uppercase;margin:12px 0 6px;padding-bottom:4px;border-bottom:1px solid var(--border-color);">
                금형 / 중량 정보
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">취수 / CVT <span style="font-size:0.75rem;color:var(--text-muted);">(1 Shot 생산 수량)</span></label>
                    <input type="number" class="form-input" id="imCavityCount" placeholder="예: 2, 4, 8" min="1" value="${v('cavityCount')}" style="text-align:right;">
                </div>
                <div class="form-group">
                    <label class="form-label">사출 중량 (g) <span style="font-size:0.75rem;color:var(--text-muted);">개당</span></label>
                    <input type="number" class="form-input" id="imWeight" placeholder="예: 125.5" min="0" step="0.1" value="${v('weight')}" style="text-align:right;">
                </div>
            </div>
            <div style="font-size:0.78rem;font-weight:700;color:var(--text-secondary);letter-spacing:0.05em;text-transform:uppercase;margin:12px 0 6px;padding-bottom:4px;border-bottom:1px solid var(--border-color);">
                원재료 정보
            </div>
            <div class="form-row">
                <div class="form-group" style="grid-column:1/-1;">
                    <label class="form-label">원재료 선택
                        ${matchedRawMat ? `<span style="font-size:0.74rem;color:var(--accent-green);margin-left:6px;">✓ 사용품목 자동 매칭</span>` : ''}
                    </label>
                    <select class="form-select" id="imRawMatId" onchange="SettingsModule._onRawMatSelect(this)">
                        <option value="">-- 원재료 선택 (선택 안함) --</option>
                        ${rawMatOptions}
                    </select>
                </div>
            </div>
            <div id="imRawMatInfo" style="display:${selectedRawMatId ? 'grid' : 'none'};grid-template-columns:1fr 1fr 1fr;gap:10px;padding:10px 12px;background:var(--bg-tertiary);border-radius:6px;font-size:0.84rem;">
                ${(() => {
                    const sel = rawMats.find(r => r.id === selectedRawMatId);
                    if (!sel) return '';
                    return `<div><span style="color:var(--text-muted);">원재료명</span><br><strong>${sel.matName || '-'}</strong></div>
                            <div><span style="color:var(--text-muted);">컬러</span><br><strong>${sel.color || '-'}</strong></div>
                            <div><span style="color:var(--text-muted);">공급처</span><br><strong>${sel.supplier || '-'}</strong></div>`;
                })()}
            </div>
            <input type="hidden" id="imRawMatName" value="${v('rawMatName')}">
            <input type="hidden" id="imRawMatColor" value="${v('rawMatColor')}">
        `;
    }

    // 원재료 선택 시 정보 패널 갱신
    function _onRawMatSelect(sel) {
        const rawMats = Storage.getAll(DB.STORES.RAW_MATERIALS) || [];
        const mat = rawMats.find(r => r.id === sel.value);
        const infoEl = document.getElementById('imRawMatInfo');
        const nameEl = document.getElementById('imRawMatName');
        const colorEl = document.getElementById('imRawMatColor');
        if (!infoEl) return;
        if (mat) {
            infoEl.style.display = 'grid';
            infoEl.innerHTML =
                `<div><span style="color:var(--text-muted);">원재료명</span><br><strong>${mat.matName || '-'}</strong></div>` +
                `<div><span style="color:var(--text-muted);">컬러</span><br><strong>${mat.color || '-'}</strong></div>` +
                `<div><span style="color:var(--text-muted);">공급처</span><br><strong>${mat.supplier || '-'}</strong></div>`;
            if (nameEl) nameEl.value = mat.matName || '';
            if (colorEl) colorEl.value = mat.color || '';
        } else {
            infoEl.style.display = 'none';
            infoEl.innerHTML = '';
            if (nameEl) nameEl.value = '';
            if (colorEl) colorEl.value = '';
        }
    }

    function _collectInjectMatForm() {
        const g = id => (document.getElementById(id) || {}).value || '';
        const cavityRaw = g('imCavityCount').trim();

        // ── 동적 제작품목 슬롯 수집 ────────────────────────────────
        const productIds = [];
        let _slotIdx = 0;
        while (document.getElementById(`imProductId_${_slotIdx}`)) {
            const val = (document.getElementById(`imProductId_${_slotIdx}`) || {}).value || '';
            if (val) productIds.push(val);
            _slotIdx++;
        }
        // 구버전 폼 호환 (imProductId1/2)
        if (_slotIdx === 0) {
            const v1 = g('imProductId1').trim();
            const v2 = g('imProductId2').trim();
            if (v1) productIds.push(v1);
            if (v2) productIds.push(v2);
        }

        // 하위 호환: 첫 두 ID에서 partName 역참조
        const _allProds = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const _p1 = productIds[0] ? _allProds.find(p => p.id === productIds[0]) : null;
        const _p2 = productIds[1] ? _allProds.find(p => p.id === productIds[1]) : null;
        const mfgProductName  = _p1 ? _p1.partName : g('imMfgProductName').trim();
        const mfgProductName2 = _p2 ? _p2.partName : g('imMfgProductName2').trim();

        const cavityRawTrimmed = g('imCavityCount').trim();
        return {
            carModel:        g('imCarModel').trim(),
            supplier:        g('imSupplier').trim(),
            injPartName:     g('imInjPartName').trim(),
            injColor:        g('imInjColor').trim(),
            unitPrice:       g('imUnitPrice').trim(),
            itemType:        _normInjMatItemType(g('imItemType').trim()),
            productIds,          // v19: ID 배열
            mfgProductName,      // 하위 호환 텍스트
            mfgProductName2,     // 하위 호환 텍스트
            cavityCount:     cavityRaw ? Number(cavityRaw) : '',
            weight:          g('imWeight').trim() ? Number(g('imWeight').trim()) : '',
            rawMatId:        g('imRawMatId').trim(),
            rawMatName:      g('imRawMatName').trim(),
            rawMatColor:     g('imRawMatColor').trim()
        };
    }

    // 차종 변경 시 제작품목 드롭다운 전체 갱신
    function _onInjectMatCarModelChange() {
        const carModel = (document.getElementById('imCarModel') || {}).value || '';
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const filtered = carModel ? products.filter(p => p.carModel === carModel) : products;
        const makeOpts = (selectedId, isFirst) =>
            `<option value="">${isFirst ? '-- 제품 선택 --' : '-- 선택 없음 --'}</option>` +
            filtered.map(p =>
                `<option value="${p.id}" ${p.id === selectedId ? 'selected' : ''}>`
                + `${p.partName || ''}${p.color ? ' / ' + p.color : ' / (-)'}`
                + `</option>`
            ).join('');
        // 동적 슬롯 전체 갱신
        let idx = 0;
        while (document.getElementById(`imProductId_${idx}`)) {
            const sel = document.getElementById(`imProductId_${idx}`);
            sel.innerHTML = makeOpts(sel.value, idx === 0);
            idx++;
        }
        // 구버전 폼 호환
        const sel1 = document.getElementById('imProductId1');
        const sel2 = document.getElementById('imProductId2');
        if (sel1) sel1.innerHTML = makeOpts(sel1.value, true);
        if (sel2) sel2.innerHTML = makeOpts(sel2.value, false);
        _onInjectMatPriceHint();
    }

    // 연결 제품 매입가 힌트 갱신
    function _onInjectMatPriceHint() {
        const hint = document.getElementById('imPriceHint');
        if (!hint) return;
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const unitPriceEl = document.getElementById('imUnitPrice');
        const currentUnitPrice = unitPriceEl ? Number(unitPriceEl.value) : 0;

        const pids = [];
        let idx = 0;
        while (document.getElementById(`imProductId_${idx}`)) {
            const v = (document.getElementById(`imProductId_${idx}`) || {}).value || '';
            if (v) pids.push(v);
            idx++;
        }

        const badges = pids
            .map(pid => products.find(p => p.id === pid))
            .filter(p => p && p.injectionPrice)
            .map(p => {
                const label = (p.partName || '?') + (p.color ? ' (' + p.color + ')' : '');
                const price = Number(p.injectionPrice);
                const match = currentUnitPrice > 0 && currentUnitPrice === price;
                return `<span style="background:${match ? 'var(--accent-green)' : 'var(--accent-orange,#ea580c)'};` +
                    `color:#fff;padding:1px 6px;border-radius:3px;font-size:0.72rem;">${label}: ${price.toLocaleString()}원` +
                    `${match ? ' ✓' : ''}</span>`;
            });

        hint.innerHTML = badges.join('');
    }

    // 연결 제품 사출매입가 → 단가 자동 설정 (첫 번째 제품 기준)
    function _syncInjMatPriceFromProduct() {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const pids = [];
        let idx = 0;
        while (document.getElementById(`imProductId_${idx}`)) {
            const v = (document.getElementById(`imProductId_${idx}`) || {}).value || '';
            if (v) pids.push(v);
            idx++;
        }
        const priceList = pids
            .map(pid => products.find(p => p.id === pid))
            .filter(p => p && p.injectionPrice)
            .map(p => Number(p.injectionPrice));

        if (priceList.length === 0) {
            UIUtils.toast('연결된 제품의 사출매입가가 없습니다.', 'warning');
            return;
        }
        // 연결된 제품이 여러 개이고 가격이 다를 때 경고
        const uniquePrices = [...new Set(priceList)];
        const el = document.getElementById('imUnitPrice');
        if (el) {
            el.value = uniquePrices[0];
            el.dispatchEvent(new Event('input'));
        }
        if (uniquePrices.length > 1) {
            UIUtils.toast(`주의: 연결 제품의 사출매입가가 상이합니다. 첫 번째 값(${uniquePrices[0].toLocaleString()}원)을 입력했습니다.`, 'warning');
        } else {
            UIUtils.toast(`단가를 ${uniquePrices[0].toLocaleString()}원으로 설정했습니다.`, 'success');
        }
        _onInjectMatPriceHint();
    }

    // 제작품목 슬롯 추가
    function addInjMatProductSlot() {
        const list = document.getElementById('imProductList');
        if (!list) return;
        const idx = list.querySelectorAll('[id^="imProductRow_"]').length;
        const carModel = (document.getElementById('imCarModel') || {}).value || '';
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const filtered = carModel ? products.filter(p => p.carModel === carModel) : products;
        const opts = '<option value="">-- 선택 없음 --</option>' +
            filtered.map(p =>
                `<option value="${p.id}">${p.partName || ''}${p.color ? ' / '+p.color : ' / (-)'}</option>`
            ).join('');
        const row = document.createElement('div');
        row.id = `imProductRow_${idx}`;
        row.style.cssText = 'display:flex;align-items:center;gap:6px;';
        row.innerHTML = `
            <select class="form-select" id="imProductId_${idx}" style="flex:1;"
                onchange="SettingsModule._onInjectMatPriceHint()">
                ${opts}
            </select>
            <button type="button" onclick="SettingsModule.removeInjMatProductSlot(${idx})"
                title="제거"
                style="flex-shrink:0;width:28px;height:28px;border:1px solid var(--accent-red);
                       border-radius:5px;background:transparent;color:var(--accent-red);
                       cursor:pointer;display:flex;align-items:center;justify-content:center;">
                <span class="material-symbols-outlined" style="font-size:16px;">close</span>
            </button>`;
        list.appendChild(row);
    }

    // 제작품목 슬롯 제거
    function removeInjMatProductSlot(idx) {
        const row = document.getElementById(`imProductRow_${idx}`);
        if (row) row.remove();
    }

    function openAddInjectMatModal() {
        UIUtils.showModal('사출자재 추가', _injectMatFormHTML(), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.saveInjectMat()">추가</button>
        `);
    }

    async function saveInjectMat() {
        const data = _collectInjectMatForm();
        if (!data.injPartName) {
            UIUtils.toast('사출명은 필수입니다.', 'warning');
            return;
        }
        await Storage.add(INJECT_MAT_STORE, data);
        UIUtils.closeModal();
        UIUtils.toast('사출자재가 추가되었습니다.', 'success');
        renderTabContent();
    }

    function viewInjectMat(id) {
        const m = Storage.getById(INJECT_MAT_STORE, id);
        if (!m) return;

        const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const productsById = {};
        products.forEach(p => { if (p && p.id) productsById[p.id] = p; });
        const rawMats = Storage.getAll(DB.STORES.RAW_MATERIALS) || [];
        const field = (label, valueHtml) => `
            <div style="display:flex;gap:12px;padding:8px 0;border-bottom:1px solid var(--border-color);align-items:flex-start;">
                <div style="width:110px;flex-shrink:0;color:var(--text-muted);font-size:0.82rem;">${label}</div>
                <div style="flex:1;font-size:0.88rem;">${valueHtml || '-'}</div>
            </div>`;

        const linkedProducts = (Array.isArray(m.productIds) ? m.productIds : [])
            .map(pid => products.find(p => p.id === pid))
            .filter(Boolean)
            .map(p => `${esc(p.partName || '-')}${p.color ? ' / ' + esc(p.color) : ''}`)
            .join('<br>') || '-';

        let rawMatName = m.rawMatName || '-';
        let rawMatColor = m.rawMatColor || '-';
        if (m.rawMatId) {
            const raw = rawMats.find(r => r.id === m.rawMatId);
            if (raw) {
                rawMatName = esc(raw.matName || '-');
                rawMatColor = esc(raw.color || '-');
            }
        }

        UIUtils.showModal(`사출자재 — ${esc(m.injPartName || '-')}`, `
            <div style="padding:2px 0;">
                ${field('차종', esc(m.carModel))}
                ${field('생산처', esc(m.supplier))}
                ${field('사출품명', `<strong>${esc(m.injPartName)}</strong>`)}
                ${field('컬러', esc(m.injColor))}
                ${field('단가', m.unitPrice ? Number(m.unitPrice).toLocaleString() + ' 원' : '-')}
                ${field('품목구분', _injMatTypeCell(m, productsById))}
                ${field('제작품목1', esc(m.mfgProductName))}
                ${field('제작품목2', esc(m.mfgProductName2))}
                ${field('연결 제품', linkedProducts)}
                ${field('캐비티', m.cavityCount != null && m.cavityCount !== '' ? esc(m.cavityCount) : '-')}
                ${field('중량', m.weight ? Number(m.weight).toLocaleString() + ' g' : '-')}
                ${field('원재료명', rawMatName)}
                ${field('원재료 컬러', rawMatColor)}
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
            <button class="btn btn-outline" onclick="UIUtils.closeModal();setTimeout(function(){SettingsModule.editInjectMat('${id}');},80);">수정</button>
            <button class="btn btn-danger" onclick="SettingsModule.removeInjectMat('${id}')">삭제</button>
        `, 'lg');
    }

    function editInjectMat(id) {
        const m = Storage.getById(INJECT_MAT_STORE, id);
        if (!m) return;
        UIUtils.showModal('사출자재 수정', _injectMatFormHTML(m), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.updateInjectMat('${id}')">저장</button>
        `);
    }

    async function updateInjectMat(id) {
        const data = _collectInjectMatForm();
        if (!data.injPartName) {
            UIUtils.toast('사출명은 필수입니다.', 'warning');
            return;
        }

        // ── 품명 변경 감지 (저장 전에 원본 읽기) ───────────────────
        const oldRec = Storage.getById(INJECT_MAT_STORE, id);
        const oldInjPartName  = (oldRec && oldRec.injPartName)     ? oldRec.injPartName.trim()     : '';
        const oldMfgName      = (oldRec && oldRec.mfgProductName)  ? oldRec.mfgProductName.trim()  : '';
        const oldMfgName2     = (oldRec && oldRec.mfgProductName2) ? oldRec.mfgProductName2.trim() : '';
        const newInjPartName  = data.injPartName.trim();
        const newMfgName      = (data.mfgProductName  || '').trim();
        const newMfgName2     = (data.mfgProductName2 || '').trim();

        const injPartChanged = oldInjPartName && newInjPartName && oldInjPartName !== newInjPartName;
        const mfgChanged     = (oldMfgName  && newMfgName  && oldMfgName  !== newMfgName)  ||
                               (oldMfgName2 && newMfgName2 && oldMfgName2 !== newMfgName2);

        await Storage.update(INJECT_MAT_STORE, id, data);
        UIUtils.closeModal();
        UIUtils.toast('수정되었습니다.', 'success');
        renderTabContent();

        // ── 사출부품명(injPartName) 변경 → 전체 이력 일괄 변경 질의 ─
        if (injPartChanged) {
            setTimeout(function() {
                _askCascadeRename(oldInjPartName, newInjPartName, data.injColor || '', 'inj');
            }, 80);
        }
        // ── 제작품목(mfgProductName) 변경 → 전체 이력 일괄 변경 질의 ─
        if (!injPartChanged && mfgChanged) {
            const pairs = [];
            if (oldMfgName  && newMfgName  && oldMfgName  !== newMfgName)  pairs.push([oldMfgName,  newMfgName]);
            if (oldMfgName2 && newMfgName2 && oldMfgName2 !== newMfgName2) pairs.push([oldMfgName2, newMfgName2]);
            setTimeout(function() {
                for (const [on, nn] of pairs) {
                    _askCascadeRename(on, nn, data.injColor || '', 'mfg');
                }
            }, 80);
        }
    }

    function removeInjectMat(id) {
        UIUtils.confirm('이 사출자재를 삭제하시겠습니까?', async () => {
            await Storage.remove(INJECT_MAT_STORE, id);
            UIUtils.closeModal();
            UIUtils.toast('삭제되었습니다.', 'success');
            renderTabContent();
        });
    }

    /**
     * 제품 편집 폼에서 "연결 해제" 버튼 클릭 시
     * — 사출자재의 productIds에서 해당 제품 ID를 제거
     * — 다른 연결 제품이 없는 경우 모달로 "연결만 해제 / 삭제" 선택
     */
    function _unlinkInjMat(matId, productId) {
        const mat = Storage.getById(INJECT_MAT_STORE, matId);
        if (!mat) { UIUtils.toast('사출자재를 찾을 수 없습니다.', 'error'); return; }

        const remainIds = (mat.productIds || []).filter(id => id !== productId);
        const matLabel  = mat.injPartName ? `"${mat.injPartName}"` : '이 사출자재';

        if (remainIds.length === 0) {
            // 다른 연결 제품 없음 → 연결 해제 or 삭제 선택
            UIUtils.showModal(
                '사출자재 연결 해제',
                `<p style="margin:8px 0;font-size:0.9rem;">${matLabel}에서 이 제품 연결을 해제하면 연결된 제품이 없어집니다.</p>
                 <p style="font-size:0.82rem;color:var(--text-muted);">어떻게 처리할까요?</p>`,
                `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
                 <button class="btn btn-outline" style="border-color:var(--accent-orange);color:var(--accent-orange);"
                     onclick="SettingsModule._doUnlink('${matId}','${productId}',false)">
                     연결만 해제 (자재 유지)
                 </button>
                 <button class="btn btn-danger"
                     onclick="SettingsModule._doUnlink('${matId}','${productId}',true)">
                     연결 해제 + 자재 삭제
                 </button>`
            );
        } else {
            UIUtils.confirm(`${matLabel}에서 이 제품 연결을 해제하시겠습니까?`, async () => {
                await Storage.update(INJECT_MAT_STORE, matId, { ...mat, productIds: remainIds });
                UIUtils.toast('연결이 해제되었습니다.', 'success');
                UIUtils.closeModal();
                renderTabContent();
            });
        }
    }

    async function _doUnlink(matId, productId, deletemat) {
        const mat = Storage.getById(INJECT_MAT_STORE, matId);
        if (!mat) return;
        if (deletemat) {
            await Storage.remove(INJECT_MAT_STORE, matId);
            UIUtils.toast('사출자재가 삭제되었습니다.', 'success');
        } else {
            const remainIds = (mat.productIds || []).filter(id => id !== productId);
            await Storage.update(INJECT_MAT_STORE, matId, { ...mat, productIds: remainIds });
            UIUtils.toast('연결이 해제되었습니다.', 'success');
        }
        UIUtils.closeModal();
        renderTabContent();
    }

    // ---- 사출자재 CSV 다운로드 / 일괄 업로드 ----
    function downloadInjectMatCSV() {
        const items = Storage.getAll(INJECT_MAT_STORE);
        const headers = INJECT_MAT_COLUMNS.map(c => c.label);
        const rows = items.length > 0 ?
            items.map(m => INJECT_MAT_COLUMNS.map(c => m[c.key] !== undefined ? m[c.key] : '')) : [Array(headers.length).fill('')];
        Storage.exportToCSV(headers, rows, '사출자재_정보');
        UIUtils.toast('CSV 다운로드 완료 (엑셀에서 편집 후 재업로드 하세요)', 'success');
    }

    function _parseInjectMatCSVLine(line, sep) {
        const result = [];
        let cur = '',
            inQ = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"') {
                if (inQ && line[i + 1] === '"') {
                    cur += '"';
                    i++;
                } else inQ = !inQ;
            } else if (ch === sep && !inQ) {
                result.push(cur.trim());
                cur = '';
            } else cur += ch;
        }
        result.push(cur.trim());
        return result;
    }

    function _parseInjectMatText(text) {
        const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim().split('\n');
        if (!lines.length) return [];
        const sep = lines[0].includes('\t') ? '\t' : ',';
        const parsed = lines.map(l => _parseInjectMatCSVLine(l, sep));
        const hdrKw = ['차종', '생산처', '공급처', '사출품명', '컬러', '단가', '제작품목1', '제작품목2'];
        const first = parsed[0].map(c => c.toLowerCase());
        const isHeader = hdrKw.some(kw => first.includes(kw.toLowerCase()));
        const dataRows = isHeader ? parsed.slice(1) : parsed;
        return dataRows
            .filter(row => row.some(c => c !== ''))
            .map(row => ({
                carModel:        row[0] || '',
                supplier:        row[1] || '',
                injPartName:     row[2] || '',
                injColor:        row[3] || '',
                unitPrice:       row[4] || '',
                itemType:        _normInjMatItemType(row[5] || ''),
                mfgProductName:  row[6] || '',
                mfgProductName2: row[7] || '',
                weight:          row[8] || '',
                rawMatName:      row[9] || '',
                rawMatColor:     row[10] || ''
            }))
            .filter(m => m.injPartName);
    }

    function _renderInjectMatUploadPreview(rows) {
        const box = document.getElementById('imUploadPreview');
        const btn = document.getElementById('imUploadConfirmBtn');
        if (!rows.length) {
            box.innerHTML = '<p style="color:var(--accent-red);padding:8px;">유효한 데이터가 없습니다. 열 순서를 확인해주세요.</p>';
            btn.style.display = 'none';
            return;
        }
        box.innerHTML = `
            <div style="margin-bottom:8px;font-size:0.85rem;color:var(--text-secondary);">
                총 <strong>${rows.length}건</strong> 인식됨
                <span style="color:var(--text-muted);font-size:0.78rem;">(사출품명 없는 행 제외됨)</span>
            </div>
            <div style="overflow-x:auto;max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;">
                <table style="width:100%;border-collapse:collapse;font-size:0.78rem;white-space:nowrap;">
                    <thead>
                        <tr style="background:var(--bg-secondary);position:sticky;top:0;">
                            ${INJECT_MAT_COLUMNS.map(c => `<th style="padding:5px 10px;text-align:left;color:var(--text-secondary);">${c.label}</th>`).join('')}
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map(r => `
                            <tr style="border-top:1px solid var(--border);">
                                <td style="padding:4px 10px;">${r.carModel || '-'}</td>
                                <td style="padding:4px 10px;">${r.supplier || '-'}</td>
                                <td style="padding:4px 10px;font-weight:600;">${r.injPartName || '-'}</td>
                                <td style="padding:4px 10px;">${r.injColor || '-'}</td>
                                <td style="padding:4px 10px;text-align:right;">${r.unitPrice || '-'}</td>
                                <td style="padding:4px 10px;">${r.itemType || '-'}</td>
                                <td style="padding:4px 10px;">${r.mfgProductName || '-'}</td>
                                <td style="padding:4px 10px;">${r.mfgProductName2 || '-'}</td>
                                <td style="padding:4px 10px;text-align:right;">${r.weight || '-'}</td>
                                <td style="padding:4px 10px;">${r.rawMatName || '-'}</td>
                                <td style="padding:4px 10px;">${r.rawMatColor || '-'}</td>
                            </tr>`).join('')}
                    </tbody>
                </table>
            </div>`;
        btn.style.display = '';
        window._imUploadRows = rows;
    }

    function openInjectMatUploadModal() {
        window._imUploadRows = [];
        const colGuide = INJECT_MAT_COLUMNS.map((c, i) =>
            `<span style="background:var(--bg-primary);border-radius:4px;padding:2px 6px;">${String.fromCharCode(65 + i)}: ${c.label}</span>`
        ).join(' ');

        UIUtils.showModal('사출 원재료 일괄 업로드', `
            <div style="background:var(--bg-secondary);border-radius:8px;padding:12px 16px;margin-bottom:16px;font-size:0.825rem;line-height:1.8;">
                <div style="font-weight:600;margin-bottom:6px;">📋 열 순서 (엑셀 A~K열, 총 11열)</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px;">${colGuide}</div>
            </div>

            <div style="margin-bottom:4px;">
                <label class="form-label" style="margin-bottom:4px;">① CSV 파일 선택</label>
                <input type="file" id="imUploadFile" accept=".csv,.tsv,.txt"
                    class="form-input" style="padding:6px;"
                    onchange="SettingsModule.handleInjectMatUploadFile(this)">
            </div>

            <div style="text-align:center;color:var(--text-muted);padding:8px 0;font-size:0.85rem;">— 또는 —</div>

            <div style="margin-bottom:14px;">
                <label class="form-label" style="margin-bottom:4px;">② 엑셀에서 복사 후 붙여넣기 <span style="color:var(--text-muted);font-weight:400;">(헤더 포함 가능)</span></label>
                <textarea id="imUploadText" class="form-textarea" rows="7"
                    placeholder="엑셀에서 A~K열 범위 선택 → Ctrl+C → 여기서 Ctrl+V"
                    style="font-family:monospace;font-size:0.8rem;resize:vertical;"
                    oninput="SettingsModule.handleInjectMatUploadText()"></textarea>
            </div>

            <div id="imUploadPreview" style="margin-bottom:12px;"></div>

            <div id="imUploadOptions" style="display:none;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;">
                <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.875rem;">
                    <input type="checkbox" id="imUploadReplace" style="width:16px;height:16px;">
                    <span>기존 사출자재 정보 전체 삭제 후 교체
                        <span style="color:var(--accent-red);font-size:0.78rem;display:block;margin-top:1px;">
                            ⚠️ 체크 안 하면 기존 데이터에 추가됩니다
                        </span>
                    </span>
                </label>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" id="imUploadConfirmBtn" style="display:none;"
                onclick="SettingsModule.confirmInjectMatUpload()">
                <span class="material-symbols-outlined">upload</span> 업로드 확인
            </button>
        `);
    }

    function handleInjectMatUploadFile(input) {
        const file = input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = e => {
            document.getElementById('imUploadText').value = '';
            const rows = _parseInjectMatText(e.target.result);
            _renderInjectMatUploadPreview(rows);
            document.getElementById('imUploadOptions').style.display = rows.length ? '' : 'none';
        };
        reader.readAsText(file, 'UTF-8');
    }

    function handleInjectMatUploadText() {
        const text = document.getElementById('imUploadText').value;
        if (!text.trim()) {
            document.getElementById('imUploadPreview').innerHTML = '';
            document.getElementById('imUploadConfirmBtn').style.display = 'none';
            document.getElementById('imUploadOptions').style.display = 'none';
            return;
        }
        const rows = _parseInjectMatText(text);
        _renderInjectMatUploadPreview(rows);
        document.getElementById('imUploadOptions').style.display = rows.length ? '' : 'none';
    }

    async function confirmInjectMatUpload() {
        const rows = window._imUploadRows || [];
        if (!rows.length) {
            UIUtils.toast('업로드할 데이터가 없습니다.', 'warning');
            return;
        }

        const doReplace = document.getElementById('imUploadReplace').checked;

        // 데이터 정제 및 ID 부여 (루프로 순차 처리 → ID 충돌 방지)
        const ts = new Date().toISOString();
        const newItems = [];
        let seq = 0;
        for (const r of rows) {
            if (!r.injPartName) continue;
            const item = { ...r };
            if (!item.id) item.id = Date.now().toString(36) + (++seq).toString(36).padStart(3,'0') + Math.random().toString(36).substr(2, 5);
            if (!item.createdAt) item.createdAt = ts;
            newItems.push(item);
        }

        if (!newItems.length) {
            UIUtils.toast('유효한 데이터(사출품명 있는 행)가 없습니다.', 'warning');
            return;
        }

        try {
            if (doReplace) {
                // 전체 교체: bulk API (DELETE + INSERT)
                await Storage.saveAll(INJECT_MAT_STORE, newItems);
            } else {
                // 개별 추가: API await 후 캐시 갱신
                const cacheArr = Storage.getAll(INJECT_MAT_STORE);
                for (const item of newItems) {
                    await ApiClient.save(INJECT_MAT_STORE, item);
                    cacheArr.push(item);
                }
            }

            // DB 최신 상태로 캐시 재동기화
            await Storage.refresh(INJECT_MAT_STORE);

            UIUtils.closeModal();
            UIUtils.toast(`${newItems.length}건 업로드 완료${doReplace ? ' (기존 데이터 교체)' : ' (기존 데이터에 추가)'}`, 'success');
            renderTabContent();
        } catch (e) {
            console.error('사출자재 업로드 실패:', e);
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    // =====================================================
    // 불량 유형 탭 (사출 / 도장 / 레이져 / 인쇄 모두 한 화면에 표시)
    // =====================================================

    // ── 사출 불량 기본 데이터 (일반적인 사출 성형 불량 유형 10종)
    const DEFAULT_INJECTION_DEFECTS = [{
            name: '수축',
            description: '냉각 수축에 의한 표면 함몰 (Sink Mark)'
        },
        {
            name: '웰드라인',
            description: '두 수지 흐름 합류 지점의 선상 불량'
        },
        {
            name: '플래시(버)',
            description: '파팅라인·게이트 부위 수지 넘침'
        },
        {
            name: '변형(휨)',
            description: '성형 후 제품 뒤틀림·변형 (Warpage)'
        },
        {
            name: '미성형',
            description: '수지 미충전으로 성형 불완전 (Short Shot)'
        },
        {
            name: '크랙',
            description: '성형품 표면 또는 내부 균열'
        },
        {
            name: '에어마크',
            description: '공기 혼입에 의한 표면 은백색 불량'
        },
        {
            name: '플로우마크',
            description: '수지 흐름 방향의 표면 줄무늬 자국'
        },
        {
            name: '이물질혼입',
            description: '성형 중 이물질 혼입에 의한 불량'
        },
        {
            name: '색상불량',
            description: '컬러 배합 불균일 또는 변색'
        }
    ];

    // 샘플 데이터(loadSampleData)로 무단 추가되던 도장 불량 템플릿
    const SAMPLE_PAINTING_DEFECT_TEMPLATES = new Map([
        ['이물', '도막 위 이물질 부착'],
        ['기포', '도막 내부 기포 발생'],
        ['흘러내림', '도료 흘러내림(Sag/Run)'],
        ['핀홀', '도막 표면 미세 구멍 발생'],
        ['긁힘', '도막 표면 스크래치'],
        ['Peel Off', '도막 벗겨짐·박리'],
        ['색차', '기준 대비 색상 불균일'],
        ['오렌지 필', '오렌지 껍질 모양의 표면 요철'],
        ['미도장', '도장 누락 부위 발생'],
        ['찍힘', '외부 충격에 의한 도막 함몰'],
        ['광택불량', '도막 광택 불균일 또는 저하'],
        ['백화', '도막 하얗게 변색(Blushing)']
    ]);

    const DEFECT_TYPE_LABELS = {
        injection: '사출',
        plating: '도금',
        painting: '도장',
        laser: '레이져',
        printing: '인쇄'
    };

    function _defectEffectiveType(d) {
        return (d && d.type) ? d.type : 'injection';
    }

    function _defectRichnessScore(d) {
        if (!d) return 0;
        let score = 0;
        const causes = d.causes || {};
        if (Object.values(causes).some(v => v && String(v).trim())) score += 100;
        if ((Array.isArray(d.exampleImages) && d.exampleImages.length > 0) || d.exampleImage) score += 50;
        if (d.countermeasure && String(d.countermeasure).trim()) score += 20;
        if (d.description && String(d.description).trim()) score += 5;
        if (d.sortOrder != null) score += 3;
        return score;
    }

    function _normDefectDesc(text) {
        return String(text || '').replace(/\s+/g, ' ').trim();
    }

    function _isSamplePaintingDefect(d) {
        if (!d || _defectEffectiveType(d) !== 'painting') return false;
        const name = (d.name || '').trim();
        const expected = SAMPLE_PAINTING_DEFECT_TEMPLATES.get(name);
        if (!expected) return false;
        if (_defectRichnessScore(d) > 0) return false;
        const desc = _normDefectDesc(d.description);
        return !desc || desc === expected;
    }

    function _isDefaultInjectionTemplate(d) {
        if (!d || (_defectEffectiveType(d) !== 'injection')) return false;
        if (_defectRichnessScore(d) > 0) return false;
        const name = (d.name || '').trim();
        const tmpl = DEFAULT_INJECTION_DEFECTS.find(x => x.name === name);
        if (!tmpl) return false;
        const desc = _normDefectDesc(d.description);
        const tmplDesc = _normDefectDesc(tmpl.description);
        return !desc || desc === tmplDesc || tmplDesc.includes(desc) || desc.includes(tmplDesc.slice(0, 12));
    }

    function _planDefectDuplicateCleanup(allDefects) {
        const list = (allDefects || []).filter(d => d && d.id);
        const toRemove = [];
        const removeIds = new Set();

        const pushRemove = (d, reason) => {
            if (!d || !d.id || removeIds.has(d.id)) return;
            removeIds.add(d.id);
            toRemove.push({
                id: d.id,
                name: d.name || '(이름 없음)',
                type: _defectEffectiveType(d),
                typeLabel: DEFECT_TYPE_LABELS[_defectEffectiveType(d)] || '기타',
                reason
            });
        };

        // 1) 동일 구분 + 동일 이름 → 4M·사진 등 상세 항목 유지
        const byKey = {};
        list.forEach(d => {
            const name = (d.name || '').trim();
            if (!name) return;
            const key = `${_defectEffectiveType(d)}::${name}`;
            if (!byKey[key]) byKey[key] = [];
            byKey[key].push(d);
        });

        Object.values(byKey).forEach(group => {
            if (group.length <= 1) return;
            group.sort((a, b) => {
                const scoreDiff = _defectRichnessScore(b) - _defectRichnessScore(a);
                if (scoreDiff !== 0) return scoreDiff;
                return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
            });
            for (let i = 1; i < group.length; i++) {
                pushRemove(group[i], '동일 이름 중복 (상세 정보 없는 항목)');
            }
        });

        // 2) 샘플 데이터로 추가된 도장 불량 (4M·사진 없음)
        list.forEach(d => {
            if (_isSamplePaintingDefect(d)) {
                pushRemove(d, '샘플 데이터로 추가된 도장 불량');
            }
        });

        // 3) 샘플 loadSampleData로 한꺼번에 추가된 사출 불량 (동시간대 5건 이상)
        const injTemplates = list.filter(d => _isDefaultInjectionTemplate(d) && !removeIds.has(d.id));
        const injBySec = {};
        injTemplates.forEach(d => {
            const sec = String(d.createdAt || '').slice(0, 19);
            if (!injBySec[sec]) injBySec[sec] = [];
            injBySec[sec].push(d);
        });
        Object.values(injBySec).forEach(group => {
            if (group.length < 5) return;
            group.forEach(d => pushRemove(d, '샘플 데이터로 일괄 추가된 사출 불량'));
        });

        return { toRemove, keepCount: list.length - toRemove.length };
    }

    async function cleanupDuplicateDefects() {
        const allDefects = Storage.getAll(DEFECTS_STORE) || [];
        const plan = _planDefectDuplicateCleanup(allDefects);

        if (plan.toRemove.length === 0) {
            UIUtils.toast('정리할 중복·샘플 불량 유형이 없습니다.', 'info');
            return;
        }

        const preview = plan.toRemove.slice(0, 20).map(r =>
            `• [${r.typeLabel}] ${r.name} (${r.reason})`
        ).join('\n');
        const more = plan.toRemove.length > 20 ? `\n… 외 ${plan.toRemove.length - 20}건` : '';

        UIUtils.confirm(
            `중복·샘플 불량 유형 ${plan.toRemove.length}건을 삭제합니다.\n` +
            `4M·사진 등 상세 정보가 있는 항목은 유지됩니다.\n\n` +
            preview + more +
            `\n\n계속하시겠습니까?`,
            async () => {
                try {
                    await _mutateDefectTypes(async () => {
                        for (const item of plan.toRemove) {
                            await Storage.remove(DEFECTS_STORE, item.id);
                        }
                    });
                    await Storage.refresh(DEFECTS_STORE);
                    UIUtils.toast(`중복·샘플 불량 ${plan.toRemove.length}건을 정리했습니다.`, 'success');
                    renderTabContent();
                } catch (err) {
                    console.error('[불량 중복 정리] 오류:', err);
                    UIUtils.toast('정리 중 오류가 발생했습니다.', 'error');
                }
            }
        );
    }

    // 기본 사출 불량 데이터 추가 (중복 이름 제외하고 누락된 항목만 추가)
    async function loadDefaultInjectionDefects() {
        const existing = Storage.getAll(DEFECTS_STORE) || [];
        const existingInjNames = new Set(
            existing.filter(d => d && (d.type === 'injection' || !d.type)).map(d => d.name)
        );

        const toAdd = DEFAULT_INJECTION_DEFECTS.filter(d => !existingInjNames.has(d.name));

        if (toAdd.length === 0) {
            UIUtils.toast('이미 모든 기본 사출 불량 유형이 등록되어 있습니다.', 'info');
            return;
        }

        try {
            await _mutateDefectTypes(async () => {
                for (const d of toAdd) {
                    await Storage.add(DEFECTS_STORE, {
                        name: d.name,
                        description: d.description,
                        type: 'injection'
                    });
                }
            });
            UIUtils.toast(`기본 사출 불량 ${toAdd.length}건이 추가되었습니다.`, 'success');
            defectSubTab = 'injection';
            renderTabContent();
        } catch (err) {
            console.error('[기본 사출 불량 추가] 오류:', err);
            UIUtils.toast('추가 중 오류가 발생했습니다.', 'error');
        }
    }

    function switchDefectSubTab(subTab) {
        // 단일 화면 개편으로 인해 더 이상 사용되지 않음 (하위 호환성을 위해 빈 함수로 유지)
    }

    function renderDefectsTab(el) {
        if (!el) return;

        const defects = (Storage.getAll(DEFECTS_STORE) || []).slice().sort((a, b) => {
            const ao = (a && a.sortOrder != null) ? a.sortOrder : 9999;
            const bo = (b && b.sortOrder != null) ? b.sortOrder : 9999;
            return ao - bo;
        });

        const dupPlan = _planDefectDuplicateCleanup(defects);
        const dupCount = dupPlan.toRemove.length;

        // 공정별 데이터 분류
        const categories = [{
                id: 'injection',
                title: '사출 불량',
                icon: 'precision_manufacturing',
                color: '#ea580c',
                bg: 'rgba(234,88,12,0.05)',
                desc: '사출 수입검사 사용'
            },
            {
                id: 'plating',
                title: '도금 불량',
                icon: 'diamond',
                color: '#d97706',
                bg: 'rgba(217,119,6,0.05)',
                desc: '도금 공정 불량'
            },
            {
                id: 'painting',
                title: '도장 불량',
                icon: 'format_paint',
                color: '#16a34a',
                bg: 'rgba(22,163,74,0.05)',
                desc: '도장 검사/집계 사용'
            },
            {
                id: 'laser',
                title: '레이져 불량',
                icon: 'flare',
                color: '#7c3aed',
                bg: 'rgba(124,58,237,0.05)',
                desc: '레이져 공정 불량'
            },
            {
                id: 'printing',
                title: '인쇄 불량',
                icon: 'print',
                color: '#0891b2',
                bg: 'rgba(8,145,178,0.05)',
                desc: '인쇄 공정 불량'
            }
        ];

        el.innerHTML = `
            <div style="display: flex; flex-direction: column; gap: 20px;">
                ${dupCount > 0 ? `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;background:rgba(220,38,38,0.06);border:1px solid rgba(220,38,38,0.25);border-radius:10px;">
                    <div style="display:flex;align-items:flex-start;gap:10px;min-width:0;">
                        <span class="material-symbols-outlined" style="color:#dc2626;font-size:22px;flex-shrink:0;">warning</span>
                        <div style="min-width:0;">
                            <div style="font-weight:700;color:#dc2626;font-size:0.92rem;">중복·샘플 불량 ${dupCount}건 발견</div>
                            <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:4px;line-height:1.45;">
                                샘플 데이터로 추가된 항목 또는 동일 이름 중복입니다. 4M·사진이 있는 운영 항목은 유지하고 나머지를 정리할 수 있습니다.
                            </div>
                        </div>
                    </div>
                    <button class="btn btn-sm btn-danger" style="flex-shrink:0;white-space:nowrap;" onclick="SettingsModule.cleanupDuplicateDefects()">
                        <span class="material-symbols-outlined" style="font-size:16px;">cleaning_services</span> 중복 정리
                    </button>
                </div>
                ` : ''}
                
                <!-- ▌ 상단 요약 카드 -->
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px;">
                    ${categories.map(cat => {
            const count = defects.filter(d => d.type === cat.id).length;
            return `
                            <div style="padding:16px; background:#fff; border-radius:12px; border:1px solid var(--border-color); display:flex; align-items:center; gap:12px; box-shadow:0 2px 4px rgba(0,0,0,0.02);">
                                <div style="width:40px; height:40px; border-radius:10px; background:${cat.bg}; display:flex; align-items:center; justify-content:center;">
                                    <span class="material-symbols-outlined" style="color:${cat.color}; font-size:22px;">${cat.icon}</span>
                                </div>
                                <div>
                                    <div style="font-size:0.8rem; color:var(--text-muted); font-weight:500;">${cat.title}</div>
                                    <div style="font-size:1.4rem; font-weight:800; color:${cat.color}; line-height:1.2;">${count} <span style="font-size:0.8rem; font-weight:400; color:var(--text-muted);">건</span></div>
                                </div>
                            </div>
                        `;
        }).join('')}
                </div>

                <!-- ▌ 공정별 목록 섹션 (2열 그리드) -->
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(400px, 1fr)); gap: 20px;">
                    ${categories.map(cat => {
            const list = defects.filter(d => d.type === cat.id);
            return `
                            <div class="card" style="margin:0; display:flex; flex-direction:column; border-top: 4px solid ${cat.color};">
                                <div class="card-header" style="padding:12px 16px; background:var(--bg-secondary);">
                                    <div>
                                        <h5 style="margin:0; font-size:1rem; display:flex; align-items:center; gap:8px;">
                                            <span class="material-symbols-outlined" style="font-size:18px; color:${cat.color};">${cat.icon}</span>
                                            ${cat.title}
                                            <span style="font-size:0.8rem; font-weight:400; color:var(--text-muted);">(${list.length}건)</span>
                                        </h5>
                                        <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">${cat.desc}</div>
                                    </div>
                                    <div style="display:flex; gap:6px;">
                                        ${cat.id === 'injection' ? `
                                            <button class="btn btn-sm btn-outline" style="font-size:0.75rem; padding:2px 8px; color:${cat.color}; border-color:${cat.color};" onclick="SettingsModule.loadDefaultInjectionDefects()">
                                                <span class="material-symbols-outlined" style="font-size:14px;">auto_fix_high</span> 기본값
                                            </button>
                                        ` : ''}
                                        <button class="btn btn-sm" style="background:${cat.color}; color:#fff; border:none; padding:2px 10px; font-size:0.75rem;" onclick="SettingsModule.openAddDefectModal('${cat.id}')">
                                            추가
                                        </button>
                                    </div>
                                </div>
                                <div class="card-body" style="padding:12px; background:var(--bg-primary);">
                                    ${list.length === 0 ? `
                                        <div style="text-align:center; padding:30px; border:1px dashed var(--border-color); border-radius:8px; color:var(--text-muted); font-size:0.85rem;">
                                            등록된 데이터가 없습니다.
                                        </div>
                                    ` : `
                                        <div style="display:grid; gap:8px;" id="defect-list-${cat.id}">
                                            ${list.map((d, i) => {
                                                const hasCauses = d.causes && Object.values(d.causes).some(v => v);
                                                const hasImages = (d.exampleImages && d.exampleImages.length > 0) || d.exampleImage;
                                                return `
                                                <div draggable="true" data-defect-id="${d.id}"
                                                    ondragstart="SettingsModule._defectDragStart(event,'${d.id}')"
                                                    ondragover="SettingsModule._defectDragOver(event)"
                                                    ondragleave="SettingsModule._defectDragLeave(event)"
                                                    ondragend="SettingsModule._defectDragEnd(event)"
                                                    ondrop="SettingsModule._defectDrop(event,'${d.id}')"
                                                    style="display:flex; align-items:center; justify-content:space-between; padding:8px 12px; background:#fff; border:1px solid var(--border-color); border-radius:8px; transition:border-color 0.1s, opacity 0.1s;">
                                                    <div style="display:flex; align-items:center; gap:10px; min-width:0;">
                                                        <span class="material-symbols-outlined" style="font-size:18px; color:var(--text-muted); cursor:grab; flex-shrink:0;">drag_indicator</span>
                                                        <span style="font-size:0.75rem; font-weight:700; color:var(--text-muted); width:18px;">${i + 1}</span>
                                                        <div style="min-width:0;">
                                                            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                                                                <span style="font-weight:600; font-size:0.85rem; color:var(--text-primary);">${(d.name || '').replace(/</g, '&lt;')}</span>
                                                                ${hasCauses ? `<span style="font-size:0.68rem;font-weight:700;color:#2563eb;background:rgba(37,99,235,0.08);padding:1px 5px;border-radius:4px;">4M</span>` : ''}
                                                                ${hasImages ? `<span style="font-size:0.68rem;font-weight:700;color:#16a34a;background:rgba(22,163,74,0.08);padding:1px 5px;border-radius:4px;">사진</span>` : ''}
                                                            </div>
                                                            ${d.description ? `<div style="font-size:0.75rem; color:var(--text-muted); display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">${(d.description || '').replace(/</g, '&lt;')}</div>` : ''}
                                                        </div>
                                                    </div>
                                                    <div style="display:flex; gap:4px; flex-shrink:0;">
                                                        <button class="btn btn-sm btn-outline" style="padding:2px 6px; font-size:0.7rem;" onclick="SettingsModule.viewDefect('${d.id}')">보기</button>
                                                    </div>
                                                </div>`;
                                            }).join('')}
                                        </div>
                                    `}
                                </div>
                            </div>
                        `;
        }).join('')}
                </div>
            </div>
        `;
    }

    function openAddDefectModal(initialType) {
        const defaultType = initialType || 'injection';

        UIUtils.showModal('불량 유형 추가', `
            <div class="form-group">
                <label class="form-label">구분 <span style="color:var(--accent-red)">*</span></label>
                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px; margin-top:8px;">
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:6px 10px;border-radius:6px;border:2px solid ${defaultType === 'injection' ? '#ea580c' : 'var(--border-color)'};background:${defaultType === 'injection' ? 'rgba(234,88,12,0.06)' : 'transparent'}" id="defectTypeLabel_injection">
                        <input type="radio" name="defectType" value="injection" ${defaultType === 'injection' ? 'checked' : ''}
                            onchange="updateDefectModalStyles('injection')">
                        <span class="material-symbols-outlined" style="font-size:16px;color:#ea580c;">precision_manufacturing</span>
                        <span style="font-weight:600; font-size:0.85rem; color:#ea580c;">사출</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:6px 10px;border-radius:6px;border:2px solid ${defaultType === 'plating' ? '#d97706' : 'var(--border-color)'};background:${defaultType === 'plating' ? 'rgba(217,119,6,0.06)' : 'transparent'}" id="defectTypeLabel_plating">
                        <input type="radio" name="defectType" value="plating" ${defaultType === 'plating' ? 'checked' : ''}
                            onchange="updateDefectModalStyles('plating')">
                        <span class="material-symbols-outlined" style="font-size:16px;color:#d97706;">diamond</span>
                        <span style="font-weight:600; font-size:0.85rem; color:#d97706;">도금</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:6px 10px;border-radius:6px;border:2px solid ${defaultType === 'painting' ? '#16a34a' : 'var(--border-color)'};background:${defaultType === 'painting' ? 'rgba(22,163,74,0.06)' : 'transparent'}" id="defectTypeLabel_painting">
                        <input type="radio" name="defectType" value="painting" ${defaultType === 'painting' ? 'checked' : ''}
                            onchange="updateDefectModalStyles('painting')">
                        <span class="material-symbols-outlined" style="font-size:16px;color:#16a34a;">format_paint</span>
                        <span style="font-weight:600; font-size:0.85rem; color:#16a34a;">도장</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:6px 10px;border-radius:6px;border:2px solid ${defaultType === 'laser' ? '#7c3aed' : 'var(--border-color)'};background:${defaultType === 'laser' ? 'rgba(124,58,237,0.06)' : 'transparent'}" id="defectTypeLabel_laser">
                        <input type="radio" name="defectType" value="laser" ${defaultType === 'laser' ? 'checked' : ''}
                            onchange="updateDefectModalStyles('laser')">
                        <span class="material-symbols-outlined" style="font-size:16px;color:#7c3aed;">flare</span>
                        <span style="font-weight:600; font-size:0.85rem; color:#7c3aed;">레이져</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:6px 10px;border-radius:6px;border:2px solid ${defaultType === 'printing' ? '#0891b2' : 'var(--border-color)'};background:${defaultType === 'printing' ? 'rgba(8,145,178,0.06)' : 'transparent'}" id="defectTypeLabel_printing">
                        <input type="radio" name="defectType" value="printing" ${defaultType === 'printing' ? 'checked' : ''}
                            onchange="updateDefectModalStyles('printing')">
                        <span class="material-symbols-outlined" style="font-size:16px;color:#0891b2;">print</span>
                        <span style="font-weight:600; font-size:0.85rem; color:#0891b2;">인쇄</span>
                    </label>
                </div>
                <script>
                    function updateDefectModalStyles(type) {
                        const types = {
                            injection: { color: '#ea580c', bg: 'rgba(234,88,12,0.06)' },
                            plating:   { color: '#d97706', bg: 'rgba(217,119,6,0.06)' },
                            painting:  { color: '#16a34a', bg: 'rgba(22,163,74,0.06)' },
                            laser:     { color: '#7c3aed', bg: 'rgba(124,58,237,0.06)' },
                            printing:  { color: '#0891b2', bg: 'rgba(8,145,178,0.06)' }
                        };
                        Object.keys(types).forEach(k => {
                            const el = document.getElementById('defectTypeLabel_' + k) || document.getElementById('editDefectTypeLabel_' + k);
                            if (el) {
                                if (k === type) {
                                    el.style.borderColor = types[k].color;
                                    el.style.background = types[k].bg;
                                } else {
                                    el.style.borderColor = 'var(--border-color)';
                                    el.style.background = 'transparent';
                                }
                            }
                        });
                    }
                </script>
            </div>
            <div class="form-group">
                <label class="form-label">불량 유형명 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="addDefectName" placeholder="예: 레이져 미가공, 인쇄 번짐" autofocus>
            </div>
            <div class="form-group">
                <label class="form-label">설명 <span style="color:var(--text-muted);font-weight:400;">(선택)</span></label>
                <input type="text" class="form-input" id="addDefectDesc" placeholder="간단한 설명">
            </div>
            <div class="form-group">
                <label class="form-label">4M 불량 원인 <span style="color:var(--text-muted);font-weight:400;">(선택)</span></label>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                    <div>
                        <label style="font-size:0.72rem;font-weight:700;color:#2563eb;margin-bottom:3px;display:block;">Machine (기계/설비)</label>
                        <textarea class="form-input" id="addCauseMachine" rows="2" placeholder="예: 사출 압력 부족, 금형 온도 낮음" style="resize:vertical;font-size:0.82rem;"></textarea>
                    </div>
                    <div>
                        <label style="font-size:0.72rem;font-weight:700;color:#d97706;margin-bottom:3px;display:block;">Material (재료)</label>
                        <textarea class="form-input" id="addCauseMaterial" rows="2" placeholder="예: MFI 낮음, 건조 부족" style="resize:vertical;font-size:0.82rem;"></textarea>
                    </div>
                    <div>
                        <label style="font-size:0.72rem;font-weight:700;color:#7c3aed;margin-bottom:3px;display:block;">Method (방법)</label>
                        <textarea class="form-input" id="addCauseMethod" rows="2" placeholder="예: 에어 벤트 막힘, 게이트 작음" style="resize:vertical;font-size:0.82rem;"></textarea>
                    </div>
                    <div>
                        <label style="font-size:0.72rem;font-weight:700;color:#16a34a;margin-bottom:3px;display:block;">Man (작업자)</label>
                        <textarea class="form-input" id="addCauseMan" rows="2" placeholder="예: 조건 설정 미숙, 이물 혼입" style="resize:vertical;font-size:0.82rem;"></textarea>
                    </div>
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">조치 방법 <span style="color:var(--text-muted);font-weight:400;">(선택)</span></label>
                <textarea class="form-input" id="addCountermeasure" rows="3" placeholder="예: 사출 압력 10% 상향, 금형 온도 5°C 상승, 에어 벤트 청소" style="resize:vertical;font-size:0.85rem;"></textarea>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.saveDefect()">추가</button>
        `);
    }

    async function saveDefect() {
        const nameEl = document.getElementById('addDefectName');
        const descEl = document.getElementById('addDefectDesc');
        const name = nameEl ? nameEl.value.trim() : '';
        const description = descEl ? descEl.value.trim() : '';
        const typeRadios = document.querySelectorAll('input[name="defectType"]:checked');
        const type = typeRadios.length > 0 ? typeRadios[0].value : 'injection';
        const typeNames = {
            injection: '사출',
            plating:   '도금',
            painting:  '도장',
            laser:     '레이져',
            printing:  '인쇄'
        };
        const typeName = typeNames[type] || '기타';

        if (!name) {
            UIUtils.toast('불량 유형명을 입력하세요.', 'warning');
            if (nameEl) nameEl.focus();
            return;
        }

        // ── 동일 구분 내 중복 이름 검사
        const existing = Storage.getAll(DEFECTS_STORE) || [];
        const isDuplicate = existing.some(d => d && d.type === type && (d.name || '').trim() === name);
        if (isDuplicate) {
            UIUtils.toast(`"${name}"은 이미 등록된 ${typeName} 불량 유형입니다.`, 'warning');
            if (nameEl) nameEl.focus();
            return;
        }

        const causes = {
            machine:  (document.getElementById('addCauseMachine')  || {}).value?.trim() || '',
            material: (document.getElementById('addCauseMaterial')  || {}).value?.trim() || '',
            method:   (document.getElementById('addCauseMethod')    || {}).value?.trim() || '',
            man:      (document.getElementById('addCauseMan')       || {}).value?.trim() || ''
        };
        const countermeasure = (document.getElementById('addCountermeasure') || {}).value?.trim() || '';

        try {
            await _mutateDefectTypes(async () => {
                await Storage.add(DEFECTS_STORE, {
                    name,
                    description,
                    type,
                    causes,
                    countermeasure
                });
            });
            UIUtils.closeModal();
            UIUtils.toast(`${typeName} 불량 유형 "${name}"이 추가되었습니다.`, 'success');
            renderTabContent();
        } catch (err) {
            console.error('[불량유형 추가] 오류:', err);
            UIUtils.toast('추가에 실패했습니다. 다시 시도해주세요.', 'error');
        }
    }

    function viewDefect(id) {
        const d = Storage.getById(DEFECTS_STORE, id);
        if (!d) {
            UIUtils.toast('해당 불량 유형을 찾을 수 없습니다.', 'error');
            return;
        }

        const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        const typeKey = ['painting', 'plating', 'laser', 'printing'].includes(d.type) ? d.type : 'injection';
        const typeName = DEFECT_TYPE_LABELS[typeKey] || '기타';
        const field = (label, valueHtml) => `
            <div style="display:flex;gap:12px;padding:8px 0;border-bottom:1px solid var(--border-color);align-items:flex-start;">
                <div style="width:110px;flex-shrink:0;color:var(--text-muted);font-size:0.82rem;">${label}</div>
                <div style="flex:1;font-size:0.88rem;">${valueHtml || '-'}</div>
            </div>`;

        const c = d.causes || {};
        const causeField = (label, color, value) => {
            const text = String(value || '').trim();
            if (!text) return '';
            return `
                <div style="margin-bottom:8px;">
                    <div style="font-size:0.72rem;font-weight:700;color:${color};margin-bottom:3px;">${label}</div>
                    <div style="font-size:0.84rem;white-space:pre-wrap;line-height:1.45;">${esc(text)}</div>
                </div>`;
        };
        const causesHtml = [
            causeField('Machine (기계/설비)', '#2563eb', c.machine),
            causeField('Material (재료)', '#d97706', c.material),
            causeField('Method (방법)', '#7c3aed', c.method),
            causeField('Man (작업자)', '#16a34a', c.man)
        ].filter(Boolean).join('') || '-';

        const images = Array.isArray(d.exampleImages) && d.exampleImages.length
            ? d.exampleImages
            : (d.exampleImage ? [d.exampleImage] : []);
        const imagesHtml = images.length
            ? `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">${images.map((src, i) => `
                <div style="border-radius:6px;overflow:hidden;border:1px solid var(--border-color);aspect-ratio:4/3;background:#f0f0f0;">
                    <img src="${src.replace(/"/g, '&quot;')}" alt="예시 ${i + 1}" style="width:100%;height:100%;object-fit:cover;display:block;">
                </div>`).join('')}</div>`
            : '-';

        UIUtils.showModal(`불량 유형 — ${esc(d.name || '-')}`, `
            <div style="padding:2px 0;">
                ${field('구분', `<span style="font-weight:600;">${esc(typeName)}</span>`)}
                ${field('불량 유형명', `<strong>${esc(d.name)}</strong>`)}
                ${field('설명', esc(d.description))}
                ${field('4M 불량 원인', causesHtml)}
                ${field('조치 방법', d.countermeasure ? `<span style="white-space:pre-wrap;">${esc(d.countermeasure)}</span>` : '-')}
                ${field('예시 사진', imagesHtml)}
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
            <button class="btn btn-outline" onclick="UIUtils.closeModal();setTimeout(function(){SettingsModule.editDefect('${id}');},80);">수정</button>
            <button class="btn btn-danger" onclick="SettingsModule.removeDefect('${id}')">삭제</button>
        `, 'lg');
    }

    function editDefect(id) {
        const d = Storage.getById(DEFECTS_STORE, id);
        if (!d) {
            UIUtils.toast('해당 불량 유형을 찾을 수 없습니다.', 'error');
            return;
        }
        const safeType = ['painting','plating','laser','printing'].includes(d.type) ? d.type : 'injection';
        const safeName = (d.name || '').replace(/"/g, '&quot;');
        const safeDesc = (d.description || '').replace(/"/g, '&quot;');
        const safeImage = d.exampleImage || '';
        const c = d.causes || {};
        const safeCountermeasure = (d.countermeasure || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const esc = v => (v || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        UIUtils.showModal('불량 유형 수정', `
            <div class="form-group">
                <label class="form-label">불량 유형명 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="editDefectName" value="${safeName}">
            </div>
            <div class="form-group">
                <label class="form-label">설명 <span style="color:var(--text-muted);font-weight:400;">(선택)</span></label>
                <input type="text" class="form-input" id="editDefectDesc" value="${safeDesc}">
            </div>
            <div class="form-group">
                <label class="form-label">4M 불량 원인 <span style="color:var(--text-muted);font-weight:400;">(선택)</span></label>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                    <div>
                        <label style="font-size:0.72rem;font-weight:700;color:#2563eb;margin-bottom:3px;display:block;">Machine (기계/설비)</label>
                        <textarea class="form-input" id="editCauseMachine" rows="2" style="resize:vertical;font-size:0.82rem;">${esc(c.machine)}</textarea>
                    </div>
                    <div>
                        <label style="font-size:0.72rem;font-weight:700;color:#d97706;margin-bottom:3px;display:block;">Material (재료)</label>
                        <textarea class="form-input" id="editCauseMaterial" rows="2" style="resize:vertical;font-size:0.82rem;">${esc(c.material)}</textarea>
                    </div>
                    <div>
                        <label style="font-size:0.72rem;font-weight:700;color:#7c3aed;margin-bottom:3px;display:block;">Method (방법)</label>
                        <textarea class="form-input" id="editCauseMethod" rows="2" style="resize:vertical;font-size:0.82rem;">${esc(c.method)}</textarea>
                    </div>
                    <div>
                        <label style="font-size:0.72rem;font-weight:700;color:#16a34a;margin-bottom:3px;display:block;">Man (작업자)</label>
                        <textarea class="form-input" id="editCauseMan" rows="2" style="resize:vertical;font-size:0.82rem;">${esc(c.man)}</textarea>
                    </div>
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">조치 방법 <span style="color:var(--text-muted);font-weight:400;">(선택)</span></label>
                <textarea class="form-input" id="editCountermeasure" rows="3" placeholder="예: 사출 압력 10% 상향, 금형 온도 5°C 상승, 에어 벤트 청소" style="resize:vertical;font-size:0.85rem;">${safeCountermeasure}</textarea>
            </div>
            <div class="form-group">
                <label class="form-label">예시 사진 <span style="color:var(--text-muted);font-weight:400;">(선택 · 여러 장)</span></label>
                <div id="defectImageGrid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:8px;"></div>
                <!-- 예시 사진은 클립보드 붙여넣기(Ctrl+V)로만 등록한다 — 파일 선택·드래그 드롭 없음 -->
                <div id="defectImageZone"
                     tabindex="0"
                     style="border:2px dashed var(--border-color);border-radius:8px;padding:14px;text-align:center;cursor:default;transition:border-color .2s;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:4px;outline:none;">
                    <span class="material-symbols-outlined" style="font-size:26px;color:var(--text-muted);">content_paste</span>
                    <span style="font-size:0.8rem;color:var(--text-muted);">이미지를 복사한 뒤 <b>Ctrl+V</b>로 붙여넣기</span>
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.updateDefect('${id}')">저장</button>
        `);
        const initialImages = d.exampleImages || (d.exampleImage ? [d.exampleImage] : []);
        setTimeout(() => SettingsModule._initDefectImagePaste(initialImages), 80);
    }

    async function updateDefect(id) {
        const nameEl = document.getElementById('editDefectName');
        const descEl = document.getElementById('editDefectDesc');
        const name = nameEl ? nameEl.value.trim() : '';
        const description = descEl ? descEl.value.trim() : '';
        const existing = Storage.getById(DEFECTS_STORE, id);
        const type = (existing && existing.type) || 'injection';
        const typeNames = {
            injection: '사출',
            plating:   '도금',
            painting:  '도장',
            laser:     '레이져',
            printing:  '인쇄'
        };
        const typeName = typeNames[type] || '기타';

        if (!name) {
            UIUtils.toast('불량 유형명을 입력하세요.', 'warning');
            if (nameEl) nameEl.focus();
            return;
        }

        // ── 동일 구분 내 중복 이름 검사 (자신 제외)
        const allDefects = Storage.getAll(DEFECTS_STORE) || [];
        const isDuplicate = allDefects.some(d => d && d.id !== id && d.type === type && (d.name || '').trim() === name);
        if (isDuplicate) {
            UIUtils.toast(`"${name}"은 이미 등록된 ${typeName} 불량 유형입니다.`, 'warning');
            if (nameEl) nameEl.focus();
            return;
        }

        const exampleImages = Array.isArray(_defectImages) ? [..._defectImages] : [];
        const causes = {
            machine:  (document.getElementById('editCauseMachine')  || {}).value?.trim() || '',
            material: (document.getElementById('editCauseMaterial')  || {}).value?.trim() || '',
            method:   (document.getElementById('editCauseMethod')    || {}).value?.trim() || '',
            man:      (document.getElementById('editCauseMan')       || {}).value?.trim() || ''
        };
        const countermeasure = (document.getElementById('editCountermeasure') || {}).value?.trim() || '';

        try {
            await _mutateDefectTypes(async () => {
                await Storage.update(DEFECTS_STORE, id, {
                    name,
                    description,
                    type,
                    causes,
                    countermeasure,
                    exampleImages,
                    exampleImage: exampleImages[0] || ''
                });
            });
            UIUtils.closeModal();
            UIUtils.toast(`"${name}" 불량 유형이 수정되었습니다.`, 'success');
            renderTabContent();
        } catch (err) {
            console.error('[불량유형 수정] 오류:', err);
            UIUtils.toast('수정에 실패했습니다. 다시 시도해주세요.', 'error');
        }
    }

    var _dragSrcDefectId = null;

    function _defectDragStart(e, id) {
        _dragSrcDefectId = id;
        e.dataTransfer.effectAllowed = 'move';
        setTimeout(() => { if (e.currentTarget) e.currentTarget.style.opacity = '0.4'; }, 0);
    }

    function _defectDragOver(e) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const el = e.currentTarget;
        if (el && el.dataset.defectId !== _dragSrcDefectId) {
            el.style.borderColor = '#2563eb';
            el.style.background = 'rgba(37,99,235,0.05)';
        }
    }

    function _defectDragLeave(e) {
        const el = e.currentTarget;
        if (el) {
            el.style.borderColor = 'var(--border-color)';
            el.style.background = '#fff';
        }
    }

    function _defectDragEnd(e) {
        if (e.currentTarget) {
            e.currentTarget.style.opacity = '1';
            e.currentTarget.style.borderColor = 'var(--border-color)';
            e.currentTarget.style.background = '#fff';
        }
        _dragSrcDefectId = null;
    }

    async function _defectDrop(e, targetId) {
        e.preventDefault();
        const el = e.currentTarget;
        if (el) { el.style.borderColor = 'var(--border-color)'; el.style.background = '#fff'; }
        if (!_dragSrcDefectId || _dragSrcDefectId === targetId) return;

        const allDefects = Storage.getAll(DEFECTS_STORE) || [];
        const source = allDefects.find(d => d && d.id === _dragSrcDefectId);
        const target = allDefects.find(d => d && d.id === targetId);
        if (!source || !target || source.type !== target.type) return;

        const list = allDefects
            .filter(d => d && d.type === source.type)
            .sort((a, b) => (a.sortOrder != null ? a.sortOrder : 9999) - (b.sortOrder != null ? b.sortOrder : 9999));

        list.forEach((d, i) => { if (d.sortOrder == null) d.sortOrder = i; });

        const srcIdx = list.findIndex(d => d.id === _dragSrcDefectId);
        const tgtIdx = list.findIndex(d => d.id === targetId);
        const [moved] = list.splice(srcIdx, 1);
        list.splice(tgtIdx, 0, moved);

        await _mutateDefectTypes(async () => {
            await Promise.all(list.map((d, i) => Storage.update(DEFECTS_STORE, d.id, { sortOrder: i })));
        });
        renderTabContent();
    }

    // ── 도료 미등록 ID 차종 일괄수정 ─────────────────────────────────
    var _bulkFixPaintRefData = null;

    function _bulkFixPaintOptionsHtml(list) {
        return (list || [])
            .slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'))
            .map(pm => `<option value="${pm.id}">${(pm.name || pm.id)}${pm.paintSpec ? ' [' + pm.paintSpec + ']' : ''}</option>`)
            .join('');
    }

    // 교체 도료 목록을 도료사(구매처)로 좁힌다 — 마스터가 많으면 원하는 도료를 찾기 어려워서 추가.
    function _onBulkFixSupplierChange(i) {
        if (!_bulkFixPaintRefData) return;
        const supplierSel = document.getElementById('bulkFixSupplier_' + i);
        const targetSel = document.getElementById('bulkFixSel_' + i);
        if (!supplierSel || !targetSel) return;
        const supplier = supplierSel.value;
        const prevValue = targetSel.value;
        const filtered = (_bulkFixPaintRefData.paintMaterials || [])
            .filter(pm => !supplier || pm.supplier === supplier);
        targetSel.innerHTML = '<option value="">-- 선택 안 함 (변경 없음) --</option>' + _bulkFixPaintOptionsHtml(filtered);
        // 필터링된 목록에도 이전 선택값이 있으면 유지
        if (filtered.some(pm => pm.id === prevValue)) targetSel.value = prevValue;
    }

    function openBulkFixPaintRefModal(carModel) {
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const paintMaterials = Storage.getAll(DB.STORES.PAINT_MATERIALS) || [];
        const paintMap = {};
        paintMaterials.forEach(pm => { if (pm.id) paintMap[pm.id] = pm; });

        const affected = [];
        products.filter(p => p && (p.carModel || '-') === carModel).forEach(p => {
            (p.paintMaterials || []).forEach((r, rowIdx) => {
                const refs = _getInvalidPaintRefs(r, paintMap);
                if (refs.length) affected.push({ product: p, rowIdx, row: r, refs });
            });
        });

        if (affected.length === 0) { UIUtils.toast('해당 차종의 미등록 ID가 없습니다.', 'info'); return; }

        // 고유 (slot, invalidId) 집계 + 연관 주제 도료명·도료 사양(Primer/Color/Clear) 수집
        // 슬롯(주제/경화제/신너)만으로는 "어느 공정의 어떤 도료"인지 알 수 없어 교체 대상을
        // 특정하기 어려웠다 — 같은 행의 사양을 같이 보여준다.
        const uniqueMap = {};
        affected.forEach(item => {
            const mainId = item.row.mainId || item.row.paintMaterialId || '';
            const mainName = mainId && paintMap[mainId] ? (paintMap[mainId].name || mainId) : (mainId || '');
            const spec = item.row.paintSpec || '';
            item.refs.forEach(([slot, invalidId]) => {
                const key = slot + '::' + invalidId;
                if (!uniqueMap[key]) uniqueMap[key] = { slot, invalidId, count: 0, mainNames: new Set(), specs: new Set() };
                uniqueMap[key].count++;
                // 경화제/신너는 같은 행의 주제 도료명을 수집
                if (slot !== '주제' && mainName) uniqueMap[key].mainNames.add(mainName);
                if (spec) uniqueMap[key].specs.add(spec);
            });
        });
        const uniqueInvalids = Object.values(uniqueMap).map(v => ({
            ...v, mainNames: Array.from(v.mainNames), specs: Array.from(v.specs)
        }));

        _bulkFixPaintRefData = { carModel, uniqueInvalids, paintMaterials };

        const slotColors = { '주제': '#1e40af', '경화제': '#92400e', '신너': '#0369a1' };
        const uniqueSuppliers = [...new Set(paintMaterials.map(pm => pm.supplier).filter(Boolean))]
            .sort((a, b) => String(a).localeCompare(String(b), 'ko'));

        const body = `
            <div style="margin-bottom:12px;font-size:0.85rem;color:var(--text-muted);">
                <strong style="color:var(--text-primary);">${carModel}</strong> 차종 내 미등록 도료 ID를 참조하는 제품을 일괄 수정합니다.
            </div>
            <div style="display:grid;gap:10px;margin-bottom:14px;">
                ${uniqueInvalids.map((inv, i) => `
                <div style="padding:10px 12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-primary);">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                        ${inv.specs.map(s => UIUtils.badge(s, paintSpecBadge(s))).join('')}
                        <span style="font-size:0.75rem;font-weight:700;color:${slotColors[inv.slot]||'#555'};background:rgba(0,0,0,0.06);padding:1px 7px;border-radius:4px;">${inv.slot}</span>
                        <span style="font-size:0.78rem;color:#dc2626;font-family:monospace;">${inv.invalidId}</span>
                        <span style="font-size:0.72rem;color:var(--text-muted);">(${inv.count}개 제품)</span>
                    </div>
                    ${inv.mainNames.length > 0 ? `
                    <div style="font-size:0.76rem;color:var(--text-muted);margin-bottom:8px;padding:4px 8px;background:rgba(0,0,0,0.03);border-radius:4px;">
                        주제 도료: ${inv.mainNames.map(n => `<strong style="color:var(--text-primary);">${n}</strong>`).join(', ')}
                    </div>` : ''}
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span style="font-size:0.78rem;white-space:nowrap;color:var(--text-muted);">도료사:</span>
                        <select id="bulkFixSupplier_${i}" style="padding:4px 8px;border:1px solid var(--border-color);border-radius:4px;font-size:0.8rem;"
                            onchange="SettingsModule._onBulkFixSupplierChange(${i})">
                            <option value="">-- 전체 --</option>
                            ${uniqueSuppliers.map(s => `<option value="${s}">${s}</option>`).join('')}
                        </select>
                        <span style="font-size:0.78rem;white-space:nowrap;color:var(--text-muted);">→ 교체:</span>
                        <select id="bulkFixSel_${i}" style="flex:1;min-width:160px;padding:4px 8px;border:1px solid var(--border-color);border-radius:4px;font-size:0.8rem;">
                            <option value="">-- 선택 안 함 (변경 없음) --</option>
                            ${_bulkFixPaintOptionsHtml(paintMaterials)}
                        </select>
                    </div>
                </div>`).join('')}
            </div>
            <div style="padding:8px 12px;background:rgba(234,88,12,0.05);border:1px solid rgba(234,88,12,0.2);border-radius:8px;font-size:0.78rem;color:var(--text-muted);">
                교체 도료를 선택한 슬롯만 변경됩니다. 비워두면 해당 슬롯은 건드리지 않습니다.
            </div>`;

        const footer = `
            <button class="btn btn-outline" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule._confirmBulkFixPaintRef()">일괄 저장</button>`;

        UIUtils.showModal(`${carModel} 도료 일괄수정`, body, footer, 'md');
    }

    async function _confirmBulkFixPaintRef() {
        if (!_bulkFixPaintRefData) return;
        const { carModel, uniqueInvalids } = _bulkFixPaintRefData;

        // 선택된 교체 ID 수집
        const replacements = {}; // slot::invalidId → newId
        uniqueInvalids.forEach((inv, i) => {
            const sel = document.getElementById('bulkFixSel_' + i);
            const newId = sel ? sel.value.trim() : '';
            if (newId) replacements[inv.slot + '::' + inv.invalidId] = newId;
        });

        if (Object.keys(replacements).length === 0) {
            UIUtils.toast('교체할 도료를 하나 이상 선택하세요.', 'warning');
            return;
        }

        const slotToField = { '주제': ['mainId', 'paintMaterialId'], '경화제': ['hardId'], '신너': ['thinnerId'] };
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const paintMap = {};
        (Storage.getAll(DB.STORES.PAINT_MATERIALS) || []).forEach(pm => { if (pm.id) paintMap[pm.id] = pm; });

        const toUpdate = [];
        products.filter(p => p && (p.carModel || '-') === carModel).forEach(p => {
            let changed = false;
            const newRows = (p.paintMaterials || []).map(r => {
                const row = Object.assign({}, r);
                [['주제', row.mainId || row.paintMaterialId || ''],
                 ['경화제', row.hardId || ''],
                 ['신너', row.thinnerId || '']].forEach(([slot, curId]) => {
                    if (!curId) return;
                    const key = slot + '::' + curId;
                    if (replacements[key]) {
                        const newId = replacements[key];
                        (slotToField[slot] || []).forEach(f => { if (row[f] === curId || (f === 'paintMaterialId' && row.mainId === curId)) { row[f] = newId; changed = true; } });
                        if (slot === '주제' && row.mainId === curId) { row.mainId = newId; changed = true; }
                    }
                });
                return row;
            });
            if (changed) toUpdate.push({ id: p.id, paintMaterials: newRows });
        });

        if (toUpdate.length === 0) { UIUtils.toast('변경된 항목이 없습니다.', 'info'); return; }

        try {
            await Promise.all(toUpdate.map(u => Storage.update(PRODUCTS_STORE, u.id, { paintMaterials: u.paintMaterials })));
            UIUtils.closeModal();
            UIUtils.toast(`${carModel} · ${toUpdate.length}개 제품 일괄 수정 완료`, 'success');
            renderTabContent();
        } catch (err) {
            console.error('[일괄수정] 오류:', err);
            UIUtils.toast('저장 중 오류가 발생했습니다.', 'error');
        }
    }

    // ── 예시 사진 (다중) 헬퍼 ─────────────────────────────────────────
    var _defectImages = [];
    var _defectPasteSession = 0;      // 세션 ID: 오래된 리스너 즉시 무효화
    var _defectPasteListener = null;

    function _renderDefectImageGrid() {
        const grid = document.getElementById('defectImageGrid');
        if (!grid) return;
        if (_defectImages.length === 0) { grid.innerHTML = ''; return; }
        grid.innerHTML = _defectImages.map((src, i) => `
            <div style="position:relative;border-radius:6px;overflow:hidden;border:1px solid var(--border-color);aspect-ratio:4/3;background:#f0f0f0;">
                <img src="${src}" style="width:100%;height:100%;object-fit:cover;display:block;">
                <button onclick="SettingsModule._removeDefectImage(${i})" title="삭제"
                        style="position:absolute;top:4px;right:4px;background:rgba(0,0,0,0.55);color:#fff;border:none;border-radius:50%;width:22px;height:22px;cursor:pointer;font-size:13px;line-height:1;display:flex;align-items:center;justify-content:center;">✕</button>
                <span style="position:absolute;bottom:4px;left:5px;font-size:0.7rem;color:#fff;background:rgba(0,0,0,0.45);padding:1px 5px;border-radius:4px;">${i + 1}</span>
            </div>
        `).join('');
    }

    function _addDefectImages(dataUrls) {
        for (const url of dataUrls) _defectImages.push(url);
        _renderDefectImageGrid();
    }

    function _removeDefectImage(index) {
        _defectImages.splice(index, 1);
        _renderDefectImageGrid();
    }

    function _readFilesAsDataUrl(files, callback) {
        const urls = [];
        let done = 0;
        if (!files || files.length === 0) return;
        Array.from(files).forEach((file, i) => {
            if (!file.type.startsWith('image/')) { done++; if (done === files.length) callback(urls); return; }
            const reader = new FileReader();
            reader.onload = ev => { urls[i] = ev.target.result; done++; if (done === files.length) callback(urls.filter(Boolean)); };
            reader.readAsDataURL(file);
        });
    }

    function _initDefectImagePaste(initialImages) {
        // 세션 번호 증가 → 이전 리스너들은 paste 시 자동 자기 해제
        _defectPasteSession++;
        const mySession = _defectPasteSession;

        // 직전 리스너도 즉시 제거
        if (_defectPasteListener) {
            document.removeEventListener('paste', _defectPasteListener);
            _defectPasteListener = null;
        }

        _defectImages = Array.isArray(initialImages) ? [...initialImages] : (initialImages ? [initialImages] : []);
        _renderDefectImageGrid();

        function onPaste(e) {
            // 세션이 바뀌었거나 모달이 닫혔으면 즉시 해제
            if (mySession !== _defectPasteSession || !document.getElementById('defectImageZone')) {
                document.removeEventListener('paste', onPaste);
                if (_defectPasteListener === onPaste) _defectPasteListener = null;
                return;
            }
            const items = e.clipboardData && e.clipboardData.items;
            if (!items) return;
            const imageItems = Array.from(items).filter(it => it.type.startsWith('image/'));
            if (imageItems.length === 0) return;
            e.preventDefault();
            _readFilesAsDataUrl(imageItems.map(it => it.getAsFile()), urls => _addDefectImages(urls));
        }
        _defectPasteListener = onPaste;
        document.addEventListener('paste', onPaste);
    }
    // ────────────────────────────────────────────────────────────────

    function removeDefect(id) {
        const d = Storage.getById(DEFECTS_STORE, id);
        if (!d) {
            UIUtils.toast('해당 불량 유형을 찾을 수 없습니다.', 'error');
            return;
        }
        const safeName = d.name || '(이름 없음)';
        const typeNames = {
            injection: '사출',
            plating:   '도금',
            painting:  '도장',
            laser:     '레이져',
            printing:  '인쇄'
        };
        const typeName = typeNames[d.type] || '기타';

        UIUtils.confirm(
            `"${safeName}" (${typeName} 불량) 유형을 삭제하시겠습니까?\n\n※ 이미 기록된 검사 데이터의 유형명은 유지됩니다.`,
            async () => {
                try {
                    await _mutateDefectTypes(async () => {
                        await Storage.remove(DEFECTS_STORE, id);
                    });
                    UIUtils.closeModal();
                    UIUtils.toast(`"${safeName}" 불량 유형이 삭제되었습니다.`, 'success');
                    renderTabContent();
                } catch (err) {
                    console.error('[불량유형 삭제] 오류:', err);
                    UIUtils.toast('삭제에 실패했습니다. 다시 시도해주세요.', 'error');
                }
            }
        );
    }
    // =====================================================
    // 원재료 관리 탭 (사내 생산용)
    // =====================================================
    const RAW_MAT_STORE = DB.STORES.RAW_MATERIALS;

    const RAW_MAT_COLUMNS = [
        { key: 'supplier',    label: '공급처'   },
        { key: 'matName',     label: '원재료명' },
        { key: 'color',       label: '컬러'     },
        { key: 'unitPrice',   label: '단가'     },
        { key: 'usedFor',     label: '사용품목' }
    ];

    // 원재료 데이터 따옴표 자동 정리 (CSV 잘못 파싱된 데이터 복구)
    // 정리한 경우 true 반환, 이미 깨끗하면 false 반환
    async function _cleanRawMatQuotes() {
        const stripQ = v => typeof v === 'string' ? v.replace(/^"+|"+$/g, '').trim() : v;
        const items = Storage.getAll(RAW_MAT_STORE) || [];
        const hasDirty = items.some(m =>
            ['supplier','matName','color','packLabel','usedFor'].some(k =>
                typeof m[k] === 'string' && /^"|"$/.test(m[k])
            )
        );
        if (!hasDirty) return false;

        const cleaned = items.map(m => ({
            ...m,
            supplier:  stripQ(m.supplier),
            matName:   stripQ(m.matName),
            color:     stripQ(m.color),
            packLabel: stripQ(m.packLabel),
            usedFor:   stripQ(m.usedFor)
        }));
        await Storage.saveAll(RAW_MAT_STORE, cleaned);
        await Storage.refresh(RAW_MAT_STORE);
        UIUtils.toast(`원재료 데이터 따옴표 정리 완료 (${cleaned.length}건)`, 'success');
        return true;
    }

    function renderRawMatTab(el) {
        // 따옴표 잔존 데이터 감지 시 자동 정리 후 재렌더
        _cleanRawMatQuotes().then(cleaned => {
            if (cleaned) renderRawMatTab(el);
        }).catch(() => {});

        const items = Storage.getAll(RAW_MAT_STORE) || [];
        const uniqueSuppliers = [...new Set(items.map(m => m.supplier).filter(Boolean))].sort();

        el.innerHTML = `
            <div class="card">
                <div class="card-header" style="flex-wrap:wrap;gap:10px;">
                    <div style="display:flex;align-items:center;gap:12px;">
                        <h4 style="margin:0;">
                            <span class="material-symbols-outlined">science</span>
                            원재료 목록 (<span id="rawMatCount">${items.length}</span>건)
                        </h4>
                        <select id="rawMatSupplierFilter" class="form-input" style="width:150px;padding:4px 8px;"
                                onchange="SettingsModule.filterRawMatList()">
                            <option value="">전체 공급처</option>
                            ${uniqueSuppliers.map(s => `<option value="${s}">${s}</option>`).join('')}
                        </select>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button class="btn btn-outline" onclick="SettingsModule.downloadRawMatCSV()">
                            <span class="material-symbols-outlined">download</span> CSV 다운로드
                        </button>
                        <button class="btn btn-outline" onclick="SettingsModule.openUploadRawMatModal()">
                            <span class="material-symbols-outlined">upload</span> CSV 업로드
                        </button>
                        <button class="btn btn-primary" onclick="SettingsModule.openAddRawMatModal()">
                            <span class="material-symbols-outlined">add</span> 원재료 추가
                        </button>
                    </div>
                </div>
                <div class="card-body" style="padding:0;">
                    <div class="data-table-wrapper">
                        <table class="data-table">
                            <thead>
                                <tr>
                                    <th>No</th>
                                    <th>공급처</th>
                                    <th>원재료명</th>
                                    <th>컬러</th>
                                    <th style="text-align:center">포장 단위</th>
                                    <th style="text-align:right">단가 (원)</th>
                                    <th>사용품목</th>
                                    <th>작업</th>
                                </tr>
                            </thead>
                            <tbody id="rawMatTbody">
                                ${_renderRawMatRows(items)}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    function _renderRawMatRows(items) {
        if (!items.length) {
            return `<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--text-muted);">등록된 원재료가 없습니다.</td></tr>`;
        }
        return items.map((m, i) => `
            <tr data-supplier="${m.supplier || ''}">
                <td>${i + 1}</td>
                <td>${m.supplier || '-'}</td>
                <td><strong>${m.matName || '-'}</strong></td>
                <td>${m.color || '-'}</td>
                <td style="text-align:center;">
                    <span style="font-weight:600;">${m.packLabel || (m.packKg ? m.packKg + 'KG/포' : '25KG/포')}</span>
                </td>
                <td style="text-align:right;">${m.unitPrice ? Number(m.unitPrice).toLocaleString() : '-'}</td>
                <td>
                    <div style="display:flex;flex-wrap:wrap;gap:3px;">
                        ${(m.usedFor || '')
                            .split(/[,，、]/)
                            .map(s => s.trim())
                            .filter(Boolean)
                            .map(s => `<span class="badge badge-info" style="font-size:0.72rem;">${s}</span>`)
                            .join('') || '<span style="color:var(--text-muted);">-</span>'}
                    </div>
                </td>
                <td>
                    <button class="btn btn-sm btn-outline" onclick="SettingsModule.viewRawMat('${m.id}')">보기</button>
                </td>
            </tr>
        `).join('');
    }

    function filterRawMatList() {
        const sel = document.getElementById('rawMatSupplierFilter');
        if (!sel) return;
        const selected = sel.value;
        const tbody = document.getElementById('rawMatTbody');
        if (!tbody) return;
        let count = 0;
        tbody.querySelectorAll('tr').forEach(row => {
            const show = !selected || (row.dataset.supplier || '') === selected;
            row.style.display = show ? '' : 'none';
            if (show) count++;
        });
        const countEl = document.getElementById('rawMatCount');
        if (countEl) countEl.textContent = count;
    }

    function _rawMatFormHTML(m = {}) {
        const v = k => m[k] !== undefined ? m[k] : '';

        // 사출자재(injPartName) 기준으로 사용품목 후보 추출 — 차종+사출품명 그룹
        const injMats = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        // { label: '사출품명', carModel, injPartName } 리스트 (중복 제거)
        const usedForOptions = [...new Map(
            injMats
                .filter(im => im.injPartName)
                .map(im => [`${im.carModel || ''}||${im.injPartName}`, {
                    key:      im.injPartName,
                    carModel: im.carModel || '',
                    label:    im.carModel ? `[${im.carModel}] ${im.injPartName}` : im.injPartName
                }])
        ).values()].sort((a, b) => a.label.localeCompare(b.label));

        // 기존 선택값 파싱
        const selected = (v('usedFor') || '').split(/[,，、]/).map(s => s.trim()).filter(Boolean);

        return `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">공급처</label>
                    <input type="text" class="form-input" id="rmSupplier" placeholder="예: 삼양사" value="${v('supplier')}">
                </div>
                <div class="form-group">
                    <label class="form-label">원재료명 <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="rmMatName" placeholder="예: 30**U-***AXP" value="${v('matName')}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">컬러</label>
                    <input type="text" class="form-input" id="rmColor" placeholder="예: GRAY, WHITE" value="${v('color')}">
                </div>
                <div class="form-group">
                    <label class="form-label">단가 (원)</label>
                    <input type="number" class="form-input" id="rmUnitPrice" placeholder="0" min="0" value="${v('unitPrice')}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">포장 단위 (KG/포)
                        <span style="font-size:0.75rem;color:var(--text-muted);font-weight:400;margin-left:6px;">기본: 25 KG = 1포</span>
                    </label>
                    <input type="number" class="form-input" id="rmPackKg" placeholder="25" min="0.1" step="0.1"
                        value="${v('packKg') !== '' ? v('packKg') : '25'}"
                        style="text-align:right;">
                </div>
                <div class="form-group">
                    <label class="form-label">포장 단위 표기</label>
                    <input type="text" class="form-input" id="rmPackLabel" placeholder="예: 25KG/포, 20KG/BOX"
                        value="${v('packLabel') || '25KG/포'}">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">사용품목
                    <span style="font-size:0.78rem;color:var(--text-muted);font-weight:400;margin-left:6px;">사출자재에서 검색 후 선택 (복수 가능)</span>
                </label>
                ${usedForOptions.length > 0 ? (() => {
                    const carModels = UIUtils.sortCarModels(usedForOptions.map(o => o.carModel));
                    return `
                <div style="display:flex;gap:8px;margin-bottom:6px;align-items:center;">
                    <select id="rmCarModelFilter" class="form-select" style="width:130px;padding:5px 8px;font-size:0.82rem;flex-shrink:0;"
                        onchange="SettingsModule._filterRawMatOptions()">
                        <option value="">전체 차종</option>
                        ${carModels.map(c => `<option value="${c}">${c}</option>`).join('')}
                    </select>
                    <div style="position:relative;flex:1;">
                        <span class="material-symbols-outlined"
                            style="position:absolute;left:8px;top:50%;transform:translateY(-50%);font-size:16px;color:var(--text-muted);pointer-events:none;">
                            search
                        </span>
                        <input type="text" class="form-input" id="rmUsedForSearch"
                            placeholder="사출품명 검색..."
                            style="padding-left:30px;"
                            oninput="SettingsModule._filterRawMatOptions()">
                    </div>
                </div>
                <div id="rmUsedForList"
                    style="max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;padding:8px;margin-bottom:6px;background:var(--bg-secondary);
                           display:grid;grid-template-columns:repeat(3,1fr);gap:2px 8px;align-items:start;">
                    ${usedForOptions.map(opt => `
                        <label class="rm-opt-row"
                            style="display:flex;align-items:center;gap:5px;padding:4px 6px;cursor:pointer;font-size:0.8rem;border-radius:4px;
                                   white-space:nowrap;overflow:hidden;min-width:0;"
                            title="${opt.label}"
                            data-label="${opt.label.toLowerCase()}"
                            data-carmodel="${(opt.carModel || '').toLowerCase()}">
                            <input type="checkbox" value="${opt.key}"
                                style="flex-shrink:0;"
                                ${selected.includes(opt.key) ? 'checked' : ''}
                                onchange="SettingsModule._syncRawMatUsedFor()">
                            <span style="color:var(--accent-blue);font-size:0.7rem;flex-shrink:0;font-weight:600;">${opt.carModel ? opt.carModel : ''}</span>
                            <span style="overflow:hidden;text-overflow:ellipsis;">${opt.key}</span>
                        </label>
                    `).join('')}
                </div>`;
                })() : `
                <div style="padding:8px;color:var(--text-muted);font-size:0.85rem;border:1px solid var(--border);border-radius:6px;margin-bottom:6px;">
                    사출자재 목록이 없습니다. 먼저 사출자재를 등록하세요.
                </div>`}
                <div style="display:flex;align-items:center;gap:6px;margin-top:4px;">
                    <span class="material-symbols-outlined" style="font-size:15px;color:var(--accent-blue);">check_circle</span>
                    <span id="rmUsedForCount" style="font-size:0.8rem;color:var(--accent-blue);font-weight:600;">
                        ${selected.length > 0 ? selected.length + '개 선택됨' : '선택 없음'}
                    </span>
                </div>
                <input type="hidden" id="rmUsedFor" value="${v('usedFor')}">
            </div>
        `;
    }

    function _filterRawMatOptions() {
        const kw  = ((document.getElementById('rmUsedForSearch') || {}).value || '').toLowerCase().trim();
        const car = ((document.getElementById('rmCarModelFilter') || {}).value || '').toLowerCase().trim();
        const list = document.getElementById('rmUsedForList');
        if (!list) return;
        list.querySelectorAll('.rm-opt-row').forEach(row => {
            const label    = row.dataset.label    || '';
            const rowCar   = row.dataset.carmodel || '';
            const kwMatch  = !kw  || label.includes(kw);
            const carMatch = !car || rowCar === car;
            row.style.display = (kwMatch && carMatch) ? '' : 'none';
        });
    }

    function _syncRawMatUsedFor() {
        const list = document.getElementById('rmUsedForList');
        if (!list) return;
        const vals = Array.from(list.querySelectorAll('input[type=checkbox]:checked'))
            .map(c => c.value).filter(Boolean);
        const hidden = document.getElementById('rmUsedFor');
        if (hidden) hidden.value = vals.join(', ');
        const countEl = document.getElementById('rmUsedForCount');
        if (countEl) countEl.textContent = vals.length > 0 ? vals.length + '개 선택됨' : '선택 없음';
    }

    function _collectRawMatForm() {
        const g = id => (document.getElementById(id) || {}).value || '';
        const packKgRaw = g('rmPackKg').trim();
        return {
            supplier:   g('rmSupplier').trim(),
            matName:    g('rmMatName').trim(),
            color:      g('rmColor').trim(),
            unitPrice:  g('rmUnitPrice').trim(),
            usedFor:    g('rmUsedFor').trim(),
            packKg:     packKgRaw !== '' ? Number(packKgRaw) : 25,
            packLabel:  g('rmPackLabel').trim() || '25KG/포'
        };
    }

    function openAddRawMatModal() {
        UIUtils.showModal('원재료 추가', _rawMatFormHTML(), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.saveRawMat()">추가</button>
        `);
    }

    async function saveRawMat() {
        const data = _collectRawMatForm();
        if (!data.matName) {
            UIUtils.toast('원재료명은 필수입니다.', 'warning');
            return;
        }
        await Storage.add(RAW_MAT_STORE, data);
        UIUtils.closeModal();
        UIUtils.toast('원재료가 추가되었습니다.', 'success');
        renderTabContent();
    }

    function viewRawMat(id) {
        const m = Storage.getById(RAW_MAT_STORE, id);
        if (!m) return;

        const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        const field = (label, valueHtml) => `
            <div style="display:flex;gap:12px;padding:8px 0;border-bottom:1px solid var(--border-color);align-items:flex-start;">
                <div style="width:110px;flex-shrink:0;color:var(--text-muted);font-size:0.82rem;">${label}</div>
                <div style="flex:1;font-size:0.88rem;">${valueHtml || '-'}</div>
            </div>`;

        const usedForHtml = (m.usedFor || '')
            .split(/[,，、]/)
            .map(s => s.trim())
            .filter(Boolean)
            .map(s => `<span class="badge badge-info" style="margin:0 4px 4px 0;font-size:0.78rem;">${esc(s)}</span>`)
            .join('') || '-';

        const packLabel = m.packLabel || (m.packKg ? m.packKg + 'KG/포' : '25KG/포');

        UIUtils.showModal(`원재료 — ${esc(m.matName || '-')}`, `
            <div style="padding:2px 0;">
                ${field('공급처', esc(m.supplier))}
                ${field('원재료명', `<strong>${esc(m.matName)}</strong>`)}
                ${field('컬러', esc(m.color))}
                ${field('단가', m.unitPrice ? Number(m.unitPrice).toLocaleString() + ' 원' : '-')}
                ${field('포장 단위', esc(m.packKg != null && m.packKg !== '' ? m.packKg + ' KG/포' : '25 KG/포'))}
                ${field('포장 표기', esc(packLabel))}
                ${field('사용품목', usedForHtml)}
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
            <button class="btn btn-outline" onclick="UIUtils.closeModal();setTimeout(function(){SettingsModule.editRawMat('${id}');},80);">수정</button>
            <button class="btn btn-danger" onclick="SettingsModule.removeRawMat('${id}')">삭제</button>
        `, 'lg');
    }

    function editRawMat(id) {
        const m = Storage.getById(RAW_MAT_STORE, id);
        if (!m) return;
        UIUtils.showModal('원재료 수정', _rawMatFormHTML(m), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.updateRawMat('${id}')">저장</button>
        `);
    }

    async function updateRawMat(id) {
        const data = _collectRawMatForm();
        if (!data.matName) {
            UIUtils.toast('원재료명은 필수입니다.', 'warning');
            return;
        }
        await Storage.update(RAW_MAT_STORE, id, data);
        UIUtils.closeModal();
        UIUtils.toast('수정되었습니다.', 'success');
        renderTabContent();
    }

    function removeRawMat(id) {
        UIUtils.confirm('이 원재료를 삭제하시겠습니까?', async () => {
            await Storage.remove(RAW_MAT_STORE, id);
            UIUtils.closeModal();
            UIUtils.toast('삭제되었습니다.', 'success');
            renderTabContent();
        });
    }

    function downloadRawMatCSV() {
        const items = Storage.getAll(RAW_MAT_STORE);
        if (!items.length) { UIUtils.toast('데이터가 없습니다.', 'warning'); return; }
        const headers = RAW_MAT_COLUMNS.map(c => c.label);
        const rows = items.map(m => RAW_MAT_COLUMNS.map(c => m[c.key] !== undefined ? m[c.key] : ''));
        Storage.exportToCSV(headers, rows, '원재료_정보');
        UIUtils.toast('CSV 다운로드 완료', 'success');
    }

    function openUploadRawMatModal() {
        const footer = `
            <button class="btn btn-outline" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.uploadRawMatCSV()">업로드</button>
        `;

        const body = `
            <p style="margin-bottom:15px; color: var(--text-muted);">
                CSV 파일을 선택하여 원재료를 일괄 업로드합니다.<br>
                <strong>헤더:</strong> 공급처, 원재료명, 컬러, 포장 단위, 단가 (원), 사용품목
            </p>
            <div style="border: 2px dashed var(--border-color); padding: 20px; border-radius: 8px; text-align: center;">
                <input type="file" id="rawMatCSVFile" accept=".csv" style="cursor: pointer;">
            </div>
            <div style="margin-top:12px;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;">
                <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.875rem;">
                    <input type="checkbox" id="rawMatUploadReplace" style="width:16px;height:16px;">
                    <span>기존 원재료 정보 전체 삭제 후 교체
                        <span style="color:var(--accent-red);font-size:0.78rem;display:block;margin-top:1px;">
                            ⚠️ 체크 안 하면 기존 데이터에 추가됩니다
                        </span>
                    </span>
                </label>
            </div>
            <div id="uploadPreview" style="margin-top: 15px; display: none;">
                <p style="font-weight: 600; margin-bottom: 10px;">업로드 예정: <span id="previewCount">0</span>개</p>
                <div style="max-height: 200px; overflow-y: auto; border: 1px solid var(--border-color); border-radius: 4px;">
                    <table class="data-table" style="width: 100%; margin: 0;">
                        <thead>
                            <tr>
                                <th>공급처</th>
                                <th>원재료명</th>
                                <th>컬러</th>
                            </tr>
                        </thead>
                        <tbody id="previewTbody"></tbody>
                    </table>
                </div>
            </div>
        `;

        UIUtils.showModal('원재료 CSV 업로드', body, footer);

        // 파일 선택 이벤트
        document.getElementById('rawMatCSVFile').addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = (event) => {
                try {
                    const csv = event.target.result;
                    const lines = csv.split('\n').map(l => l.trim()).filter(Boolean);

                    if (lines.length < 2) {
                        UIUtils.toast('파일이 비어있습니다.', 'error');
                        return;
                    }

                    // 따옴표 제거 헬퍼
                    const unq = v => (v || '').trim().replace(/^"+|"+$/g, '').trim();
                    const headerLine = lines[0].split(',');
                    const data = lines.slice(1).map(line => {
                        const cells = line.split(',');
                        return {
                            supplier: unq(cells[0]),
                            matName: unq(cells[1]),
                            color: unq(cells[2]),
                            packKg: unq(cells[3]) || '25',
                            unitPrice: unq(cells[4]) || '0',
                            usedFor: unq(cells[5])
                        };
                    });

                    // 미리보기 표시
                    const preview = document.getElementById('uploadPreview');
                    const tbody = document.getElementById('previewTbody');
                    const count = document.getElementById('previewCount');

                    tbody.innerHTML = data.slice(0, 10).map(d => `
                        <tr>
                            <td>${d.supplier || '-'}</td>
                            <td>${d.matName || '-'}</td>
                            <td>${d.color || '-'}</td>
                        </tr>
                    `).join('');

                    count.textContent = data.length;
                    preview.style.display = 'block';

                    // 데이터를 전역 변수로 저장 (업로드 버튼에서 사용)
                    window._rawMatUploadData = data;

                } catch (err) {
                    UIUtils.toast('CSV 파일 오류: ' + err.message, 'error');
                }
            };
            reader.readAsText(file);
        });
    }

    async function uploadRawMatCSV() {
        if (!window._rawMatUploadData || window._rawMatUploadData.length === 0) {
            UIUtils.toast('파일을 선택해주세요.', 'warning');
            return;
        }

        const data = window._rawMatUploadData;
        const doReplace = (document.getElementById('rawMatUploadReplace') || {}).checked || false;
        const ts = new Date().toISOString();

        // 데이터 정제 및 ID 부여
        const newItems = [];
        let errorCount = 0;
        data.forEach((item, idx) => {
            if (!item.matName) {
                console.error(`CSV 행 ${idx + 1}: 원재료명 없음 — 건너뜀`);
                errorCount++;
                return;
            }
            newItems.push({
                id: Date.now().toString(36) + Math.random().toString(36).substr(2, 8),
                createdAt: ts,
                supplier:  item.supplier  || '',
                matName:   item.matName,
                color:     item.color     || '',
                packKg:    parseFloat(item.packKg) || 25,
                packLabel: `${item.packKg || 25}KG/포`,
                unitPrice: parseInt(item.unitPrice) || 0,
                usedFor:   item.usedFor   || ''
            });
        });

        if (!newItems.length) {
            UIUtils.toast('업로드 실패: 유효한 데이터가 없습니다.', 'error');
            return;
        }

        try {
            if (doReplace) {
                // 전체 교체: bulk API (DELETE + INSERT)
                await Storage.saveAll(RAW_MAT_STORE, newItems);
            } else {
                // 개별 추가: API await 후 캐시 갱신
                const cacheArr = Storage.getAll(RAW_MAT_STORE);
                for (const item of newItems) {
                    await ApiClient.save(RAW_MAT_STORE, item);
                    cacheArr.push(item);
                }
            }

            // DB 최신 상태로 캐시 재동기화
            await Storage.refresh(RAW_MAT_STORE);

            delete window._rawMatUploadData;
            UIUtils.closeModal();
            UIUtils.toast(
                `${newItems.length}개 원재료 업로드 완료${doReplace ? ' (기존 데이터 교체)' : ' (기존 데이터에 추가)'}` +
                (errorCount > 0 ? ` / ${errorCount}개 오류(원재료명 없음)` : ''),
                'success'
            );
            renderTabContent();
        } catch (e) {
            console.error('원재료 업로드 실패:', e);
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    // =====================================================
    // 검사자 관리 탭
    // =====================================================

    // ── 인물 사진 공용 헬퍼 ──────────────────────────────────────────────────
    function _compressPersonPhoto(file, cb) {
        const reader = new FileReader();
        reader.onload = e => {
            const img = new Image();
            img.onload = () => {
                const maxPx = 400;
                let w = img.width, h = img.height;
                if (Math.max(w, h) > maxPx) {
                    const s = maxPx / Math.max(w, h);
                    w = Math.round(w * s); h = Math.round(h * s);
                }
                const cvs = document.createElement('canvas');
                cvs.width = w; cvs.height = h;
                cvs.getContext('2d').drawImage(img, 0, 0, w, h);
                cb(cvs.toDataURL('image/jpeg', 0.85));
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }

    function previewPersonPhoto(input) {
        const file = input.files[0];
        if (!file) return;
        _compressPersonPhoto(file, b64 => {
            _pendingPhoto = b64;
            _renderPersonPhotoPreview(b64);
        });
    }

    function _renderPersonPhotoPreview(photo) {
        const preview = document.getElementById('personPhotoPreview');
        if (!preview) return;
        if (photo) {
            preview.innerHTML = `<img src="${photo}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`;
            preview.style.border = 'none';
        } else {
            preview.innerHTML = `<span class="material-symbols-outlined" style="color:var(--text-muted);font-size:32px;">person</span>`;
            preview.style.border = '2px dashed var(--border-color)';
        }
    }

    function _handlePersonPhotoBlob(fileOrBlob) {
        if (!fileOrBlob) return;
        _compressPersonPhoto(fileOrBlob, b64 => {
            _pendingPhoto = b64;
            _renderPersonPhotoPreview(b64);
            UIUtils.toast('클립보드 사진이 반영되었습니다.', 'success');
        });
    }

    function _bindPersonPhotoPaste() {
        const modal = document.getElementById('modal');
        if (!modal) return;
        modal.onpaste = function (e) {
            const items = (e.clipboardData || window.clipboardData || {}).items || [];
            for (const item of items) {
                if (item && item.type && item.type.startsWith('image/')) {
                    const blob = item.getAsFile ? item.getAsFile() : null;
                    if (blob) {
                        e.preventDefault();
                        _handlePersonPhotoBlob(blob);
                        break;
                    }
                }
            }
        };
    }

    function _photoUploadHtml(existingPhoto) {
        const inner = existingPhoto
            ? `<img src="${existingPhoto}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`
            : `<span class="material-symbols-outlined" style="color:var(--text-muted);font-size:32px;">person</span>`;
        return `
            <div class="form-group">
                <label class="form-label">사진</label>
                <div style="display:flex;align-items:center;gap:16px;margin-top:8px;">
                    <div id="personPhotoPreview"
                        style="width:80px;height:80px;border-radius:50%;background:var(--bg-secondary);border:2px dashed var(--border-color);display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;cursor:pointer;"
                        onclick="document.getElementById('personPhotoInput').click()">
                        ${inner}
                    </div>
                    <div>
                        <button type="button" class="btn btn-outline btn-sm" onclick="document.getElementById('personPhotoInput').click()">
                            <span class="material-symbols-outlined">upload</span> 사진 선택
                        </button>
                        <input type="file" id="personPhotoInput" accept="image/*" style="display:none"
                            onchange="SettingsModule.previewPersonPhoto(this)">
                        <p style="font-size:0.75rem;color:var(--text-muted);margin-top:6px;">클릭하여 업로드 · 자동 압축 (400px) · 클립보드 붙여넣기 가능</p>
                        ${existingPhoto ? `<button type="button" class="btn btn-sm" style="margin-top:4px;color:var(--accent-red);font-size:0.75rem;padding:2px 8px;border:1px solid var(--accent-red);border-radius:4px;background:none;cursor:pointer;" onclick="SettingsModule.clearPersonPhoto()">사진 삭제</button>` : ''}
                    </div>
                </div>
            </div>`;
    }

    function clearPersonPhoto() {
        _pendingPhoto = '';  // empty string = delete
        _renderPersonPhotoPreview('');
    }

    function _avatarHtml(person, size = 48) {
        if (person.photo) {
            return `<img src="${person.photo}" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex-shrink:0;">`;
        }
        return `<div style="width:${size}px;height:${size}px;border-radius:50%;background:var(--accent-blue);color:white;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:${Math.round(size*0.4)}px;flex-shrink:0;">${(person.name || '?').charAt(0)}</div>`;
    }

    const USER_SEAL_FONTS = [
        { key: 'gothic', label: '굵은 고딕', family: "'Malgun Gothic', 'Arial Black', sans-serif", weight: 900 },
        { key: 'serif', label: '명조체', family: "'Batang', 'Gungsuh', serif", weight: 900 },
        { key: 'gungseo', label: '궁서체', family: "'Gungsuh', 'Batang', serif", weight: 900 },
        { key: 'brush', label: '필기 느낌', family: "'Brush Script MT', 'Gungsuh', cursive", weight: 900 },
        { key: 'square', label: '각인체', family: "'Consolas', 'Malgun Gothic', monospace", weight: 900 }
    ];

    function _sealFontOptionHtml(selectedKey = 'gothic') {
        return USER_SEAL_FONTS.map(font =>
            `<option value="${font.key}" ${font.key === selectedKey ? 'selected' : ''}>${font.label}</option>`
        ).join('');
    }

    function _sealPreviewHtml(existingSeal, selectedFont = 'gothic') {
        const inner = existingSeal
            ? `<img src="${existingSeal}" style="width:100%;height:100%;object-fit:contain;">`
            : `<span style="color:#b91c1c;font-weight:800;font-size:0.78rem;">날인</span>`;
        return `
            <div class="form-group">
                <label class="form-label">서명/날인</label>
                <div style="display:flex;align-items:center;gap:16px;margin-top:8px;">
                    <div id="userSealPreview"
                        style="width:92px;height:92px;background:#fff;border:1px dashed #ef4444;display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;">
                        ${inner}
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                        <select class="form-select" id="umSealFont" style="height:32px;min-width:120px;padding:3px 8px;">
                            ${_sealFontOptionHtml(selectedFont)}
                        </select>
                        <button type="button" class="btn btn-outline btn-sm" onclick="SettingsModule.generateUserSeal()">
                            이름으로 도장 생성
                        </button>
                        <button type="button" class="btn btn-sm" style="color:var(--accent-red);border:1px solid var(--accent-red);background:none;" onclick="SettingsModule.clearUserSeal()">
                            삭제
                        </button>
                        <p style="width:100%;font-size:0.75rem;color:var(--text-muted);margin:2px 0 0;">이름 2~4자를 붉은 도장 이미지로 생성합니다.</p>
                    </div>
                </div>
            </div>`;
    }

    function generateUserSeal() {
        const name = ((document.getElementById('umDisplayName') || {}).value || '').trim();
        if (!name) {
            UIUtils.toast('이름을 먼저 입력하세요.', 'warning');
            return;
        }
        const fontKey = ((document.getElementById('umSealFont') || {}).value || 'gothic');
        const font = USER_SEAL_FONTS.find(f => f.key === fontKey) || USER_SEAL_FONTS[0];
        const chars = Array.from(name.replace(/\s+/g, '')).slice(0, 4);
        const cvs = document.createElement('canvas');
        const size = 220;
        cvs.width = size;
        cvs.height = size;
        const ctx = cvs.getContext('2d');
        ctx.clearRect(0, 0, size, size);
        ctx.strokeStyle = '#dc2626';
        ctx.fillStyle = '#dc2626';
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.arc(size / 2, size / 2, 92, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(size / 2, size / 2, 76, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = `${font.weight} ${chars.length <= 2 ? 58 : 48}px ${font.family}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (chars.length <= 2) {
            chars.forEach((ch, i) => ctx.fillText(ch, size / 2, size / 2 - 30 + i * 60));
        } else {
            const pos = [
                [size / 2 - 34, size / 2 - 34],
                [size / 2 + 34, size / 2 - 34],
                [size / 2 - 34, size / 2 + 34],
                [size / 2 + 34, size / 2 + 34]
            ];
            chars.forEach((ch, i) => ctx.fillText(ch, pos[i][0], pos[i][1]));
        }
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = '#dc2626';
        ctx.beginPath();
        ctx.arc(58, 60, 4, 0, Math.PI * 2);
        ctx.arc(158, 165, 3, 0, Math.PI * 2);
        ctx.arc(148, 48, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        _pendingSeal = cvs.toDataURL('image/png');
        const preview = document.getElementById('userSealPreview');
        if (preview) {
            preview.innerHTML = `<img src="${_pendingSeal}" style="width:100%;height:100%;object-fit:contain;">`;
            preview.style.border = '1px solid #ef4444';
        }
    }

    function clearUserSeal() {
        _pendingSeal = '';
        const preview = document.getElementById('userSealPreview');
        if (preview) {
            preview.innerHTML = `<span style="color:#b91c1c;font-weight:800;font-size:0.78rem;">날인</span>`;
            preview.style.border = '1px dashed #ef4444';
        }
    }

    function renderInspectorsTab(el) {
        const inspectors = Storage.getAll(INSPECTORS_STORE);

        const processLabels = {
            'incoming': '수입검사',
            'shipping': '출하검사',
            'self': '자주검사'
        };

        el.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">verified_user</span> 자격인증 검사자 (${inspectors.length}명)</h4>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button class="btn btn-primary" onclick="SettingsModule.openAddInspectorModal()">
                            <span class="material-symbols-outlined">add</span> 검사자 추가
                        </button>
                    </div>
                </div>
                <div class="card-body">
                    ${inspectors.length === 0 ?
                `<p style="color:var(--text-muted);text-align:center;padding:30px;">등록된 검사자가 없습니다.</p>` :
                `<div class="inspector-list">
                        ${inspectors.map((insp, i) => `
                            <div class="inspector-item" style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:var(--bg-primary);border-radius:8px;margin-bottom:8px;border:1px solid var(--border-color);">
                                <div style="display:flex;align-items:center;gap:12px;">
                                    ${_avatarHtml(insp, 48)}
                                    <div>
                                        <div style="font-weight:600;">${insp.name || '-'}</div>
                                        <div style="font-size:0.8rem;color:var(--text-muted);">${insp.qualification || '-'}</div>
                                    </div>
                                </div>
                                <div style="display:flex;align-items:center;gap:12px;">
                                    <div style="display:flex;gap:4px;">
                                        ${(insp.processes || []).map(p => `
                                            <span class="badge" style="background:var(--accent-blue);color:white;padding:2px 8px;border-radius:12px;font-size:0.7rem;">${processLabels[p] || p}</span>
                                        `).join('')}
                                    </div>
                                    <div style="display:flex;gap:4px;">
                                        <button class="btn btn-sm btn-outline" onclick="SettingsModule.editInspector('${insp.id}')">수정</button>
                                        <button class="btn btn-sm btn-danger" onclick="SettingsModule.removeInspector('${insp.id}')">삭제</button>
                                    </div>
                                </div>
                            </div>
                        `).join('')}
                    </div>`}
                </div>
            </div>
        `;
    }

    function openAddInspectorModal() {
        _pendingPhoto = null;
        UIUtils.showModal('검사자 추가', `
            ${_photoUploadHtml(null)}
            <div class="form-group">
                <label class="form-label">이름 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="inspName" placeholder="예: 김검사">
            </div>
            <div class="form-group">
                <label class="form-label">검사자격</label>
                <input type="text" class="form-input" id="inspQualification" placeholder="예: 산업안전보건기사, 품질기사">
            </div>
            <div class="form-group">
                <label class="form-label">주요 공정 (복수 선택 가능)</label>
                <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:8px;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" name="inspProcess" value="incoming" style="width:16px;height:16px;">
                        <span>수입검사</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" name="inspProcess" value="shipping" style="width:16px;height:16px;">
                        <span>출하검사</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" name="inspProcess" value="self" style="width:16px;height:16px;">
                        <span>자주검사</span>
                    </label>
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.saveInspector()">추가</button>
        `);
        _bindPersonPhotoPaste();
    }

    async function saveInspector() {
        const name = (document.getElementById('inspName') || {}).value || '';
        const qualification = (document.getElementById('inspQualification') || {}).value || '';

        const processCheckboxes = document.querySelectorAll('input[name="inspProcess"]:checked');
        const processes = Array.from(processCheckboxes).map(cb => cb.value);

        if (!name.trim()) {
            UIUtils.toast('이름을 입력하세요.', 'warning');
            return;
        }

        if (processes.length === 0) {
            UIUtils.toast('주요 공정을 선택하세요.', 'warning');
            return;
        }

        await Storage.add(INSPECTORS_STORE, {
            name: name.trim(),
            qualification: qualification.trim(),
            processes,
            photo: _pendingPhoto || null
        });
        _pendingPhoto = null;
        UIUtils.closeModal();
        UIUtils.toast('검사자가 추가되었습니다.', 'success');
        renderTabContent();
    }

    function editInspector(id) {
        const insp = Storage.getById(INSPECTORS_STORE, id);
        if (!insp) return;
        _pendingPhoto = undefined; // undefined = no change

        UIUtils.showModal('검사자 수정', `
            ${_photoUploadHtml(insp.photo || null)}
            <div class="form-group">
                <label class="form-label">이름 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="editInspName" value="${insp.name || ''}">
            </div>
            <div class="form-group">
                <label class="form-label">검사자격</label>
                <input type="text" class="form-input" id="editInspQualification" value="${insp.qualification || ''}">
            </div>
            <div class="form-group">
                <label class="form-label">주요 공정 (복수 선택 가능)</label>
                <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:8px;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" name="editInspProcess" value="incoming" ${(insp.processes || []).includes('incoming') ? 'checked' : ''} style="width:16px;height:16px;">
                        <span>수입검사</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" name="editInspProcess" value="shipping" ${(insp.processes || []).includes('shipping') ? 'checked' : ''} style="width:16px;height:16px;">
                        <span>출하검사</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" name="editInspProcess" value="self" ${(insp.processes || []).includes('self') ? 'checked' : ''} style="width:16px;height:16px;">
                        <span>자주검사</span>
                    </label>
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.updateInspector('${id}')">저장</button>
        `);
        _bindPersonPhotoPaste();
    }

    async function updateInspector(id) {
        const name = (document.getElementById('editInspName') || {}).value || '';
        const qualification = (document.getElementById('editInspQualification') || {}).value || '';

        const processCheckboxes = document.querySelectorAll('input[name="editInspProcess"]:checked');
        const processes = Array.from(processCheckboxes).map(cb => cb.value);

        if (!name.trim()) {
            UIUtils.toast('이름을 입력하세요.', 'warning');
            return;
        }

        if (processes.length === 0) {
            UIUtils.toast('주요 공정을 선택하세요.', 'warning');
            return;
        }

        const existing = Storage.getById(INSPECTORS_STORE, id);
        const photo = _pendingPhoto !== undefined ? (_pendingPhoto || null) : (existing && existing.photo) || null;
        _pendingPhoto = null;
        await Storage.update(INSPECTORS_STORE, id, {
            name: name.trim(),
            qualification: qualification.trim(),
            processes,
            photo
        });
        UIUtils.closeModal();
        UIUtils.toast('수정되었습니다.', 'success');
        renderTabContent();
    }

    function removeInspector(id) {
        UIUtils.confirm('이 검사자를 삭제하시겠습니까?', async () => {
            await Storage.remove(INSPECTORS_STORE, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            renderTabContent();
        });
    }

    // =====================================================
    // 작업자 관리 탭 (NEW)
    // =====================================================

    function renderOperatorsTab(el) {
        const operators = Storage.getAll(OPERATORS_STORE);

        el.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">engineering</span> 현장 작업자 등록 및 관리 (${operators.length}명)</h4>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button class="btn btn-primary" onclick="SettingsModule.openAddOperatorModal()">
                            <span class="material-symbols-outlined">person_add</span> 작업자 추가
                        </button>
                    </div>
                </div>
                <div class="card-body">
                    ${operators.length === 0 ?
                `<p style="color:var(--text-muted);text-align:center;padding:30px;">등록된 작업자가 없습니다. '작업자 추가' 버튼을 눌러 등록하세요.</p>` :
                `<div class="data-table-wrapper">
                            <table class="data-table">
                                <thead>
                                    <tr>
                                        <th>No</th>
                                        <th>사진</th>
                                        <th>성함</th>
                                        <th>역할</th>
                                        <th>소속/직함</th>
                                        <th>주요 공정</th>
                                        <th>연락처</th>
                                        <th>작업</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${operators.map((op, i) => `
                                        <tr>
                                            <td>${i + 1}</td>
                                            <td style="padding:6px 10px;">${_avatarHtml(op, 40)}</td>
                                            <td><strong style="font-size:1.1rem;color:var(--accent-blue);">${op.name}</strong></td>
                                            <td>${op.role || '-'}</td>
                                            <td>${op.position || '-'}</td>
                                            <td>${op.dept || '-'}</td>
                                            <td style="font-family:monospace;">${op.phone || '-'}</td>
                                            <td>
                                                <button class="btn btn-sm btn-outline" onclick="SettingsModule.editOperator('${op.id}')">수정</button>
                                                <button class="btn btn-sm btn-danger" onclick="SettingsModule.removeOperator('${op.id}')">삭제</button>
                                            </td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>`
            }
                </div>
            </div>
        `;
    }

    function openAddOperatorModal() {
        _pendingPhoto = null;
        UIUtils.showModal('현장 작업자 등록', `
            ${_photoUploadHtml(null)}
            <div class="form-group">
                <label class="form-label">성함 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="opName" placeholder="성함을 입력하세요">
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">역할 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="opRole">
                        <option value="">-- 선택 --</option>
                        <option value="생산 작업자">생산 작업자</option>
                        <option value="반장/조장">반장/조장</option>
                        <option value="품질검사">품질검사</option>
                        <option value="창고관리">창고관리</option>
                        <option value="기타">기타</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">소속/직함</label>
                    <input type="text" class="form-input" id="opPosition" placeholder="예: 조장, 작업반장">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">담당 공정</label>
                    <input type="text" class="form-input" id="opDept" placeholder="예: 도장라인, 사출반">
                </div>
                <div class="form-group">
                    <label class="form-label">연락처</label>
                    <input type="text" class="form-input" id="opPhone" placeholder="010-0000-0000">
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.saveOperator()">등록</button>
        `);
        _bindPersonPhotoPaste();
    }

    async function saveOperator() {
        const name = document.getElementById('opName').value.trim();
        const role = document.getElementById('opRole').value;
        const position = document.getElementById('opPosition').value.trim();
        const dept = document.getElementById('opDept').value.trim();
        const phone = document.getElementById('opPhone').value.trim();

        if (!name) {
            UIUtils.toast('성함을 입력하세요.', 'warning');
            return;
        }
        if (!role) {
            UIUtils.toast('역할을 선택하세요.', 'warning');
            return;
        }

        await Storage.add(OPERATORS_STORE, {
            name,
            role,
            position,
            dept,
            phone,
            photo: _pendingPhoto || null
        });
        _pendingPhoto = null;
        UIUtils.closeModal();
        UIUtils.toast(`작업자 ${name}님이 등록되었습니다.`, 'success');
        renderTabContent();
    }

    function editOperator(id) {
        const op = Storage.getById(OPERATORS_STORE, id);
        if (!op) return;
        _pendingPhoto = undefined; // undefined = no change

        UIUtils.showModal('작업자 정보 수정', `
            ${_photoUploadHtml(op.photo || null)}
            <div class="form-group">
                <label class="form-label">성함 <span style="color:var(--accent-red)">*</span></label>
                <input type="text" class="form-input" id="editOpName" value="${op.name}">
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">역할 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="editOpRole">
                        <option value="">-- 선택 --</option>
                        <option value="생산 작업자" ${op.role === '생산 작업자' ? 'selected' : ''}>생산 작업자</option>
                        <option value="반장/조장" ${op.role === '반장/조장' ? 'selected' : ''}>반장/조장</option>
                        <option value="품질검사" ${op.role === '품질검사' ? 'selected' : ''}>품질검사</option>
                        <option value="창고관리" ${op.role === '창고관리' ? 'selected' : ''}>창고관리</option>
                        <option value="기타" ${op.role === '기타' ? 'selected' : ''}>기타</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">소속/직함</label>
                    <input type="text" class="form-input" id="editOpPosition" value="${op.position || ''}">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">담당 공정</label>
                    <input type="text" class="form-input" id="editOpDept" value="${op.dept || ''}">
                </div>
                <div class="form-group">
                    <label class="form-label">연락처</label>
                    <input type="text" class="form-input" id="editOpPhone" value="${op.phone || ''}">
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.updateOperator('${id}')">저장</button>
        `);
        _bindPersonPhotoPaste();
    }

    async function updateOperator(id) {
        const name = document.getElementById('editOpName').value.trim();
        const role = document.getElementById('editOpRole').value;
        const position = document.getElementById('editOpPosition').value.trim();
        const dept = document.getElementById('editOpDept').value.trim();
        const phone = document.getElementById('editOpPhone').value.trim();

        if (!name) {
            UIUtils.toast('성함을 입력하세요.', 'warning');
            return;
        }
        if (!role) {
            UIUtils.toast('역할을 선택하세요.', 'warning');
            return;
        }

        const existingOp = Storage.getById(OPERATORS_STORE, id);
        const photo = _pendingPhoto !== undefined ? (_pendingPhoto || null) : (existingOp && existingOp.photo) || null;
        _pendingPhoto = null;
        await Storage.update(OPERATORS_STORE, id, {
            name,
            role,
            position,
            dept,
            phone,
            photo
        });
        UIUtils.closeModal();
        UIUtils.toast('정보가 수정되었습니다.', 'success');
        renderTabContent();
    }

    function removeOperator(id) {
        const op = Storage.getById(OPERATORS_STORE, id);
        UIUtils.confirm(`${op.name} 작업자 정보를 삭제하시겠습니까?`, async () => {
            await Storage.remove(OPERATORS_STORE, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            renderTabContent();
        });
    }

    // =====================================================
    // 자격인증 관리 탭 (SQ 평가 대응)
    // =====================================================

    const CERT_PROCESS_OPTIONS = [
        '사출', '도장', '도료 액분석', '레이저', '출하검사', '수입검사', '외관검사',
        '치수검사', '자주검사', '리워크 검사', 'AOI 검사', '특별공정'
    ];
    const CERT_METHOD_OPTIONS = [
        '부적합 판별 실기평가', '품질특성 교육', '동일업무 경력', '품질산포 발생 가능성 검증',
        '계측기 사용능력 평가', '특별공정 판독/분석능력 평가'
    ];

    function _certEsc(v) {
        return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function _certJs(v) {
        return String(v ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
    }

    function _certPeople() {
        const inspectors = (Storage.getAll(INSPECTORS_STORE) || []).map(p => ({ ...p, role: 'inspector', roleLabel: '검사자' }));
        const operators = (Storage.getAll(OPERATORS_STORE) || []).map(p => ({ ...p, role: 'operator', roleLabel: '작업자' }));
        return [...inspectors, ...operators].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
    }

    function _latestCert(person) {
        return ((person.certifications || []).slice().sort((a, b) => (b.evalDate || '').localeCompare(a.evalDate || '')))[0] || null;
    }

    function _certStatus(cert) {
        if (!cert) return { text: '미인증', type: 'warning' };
        if (cert.result === '불합격') return { text: '불합격', type: 'danger' };
        if (cert.expireDate && cert.expireDate < UIUtils.today()) return { text: '만료', type: 'danger' };
        if (cert.result === '합격') return { text: '인증', type: 'success' };
        return { text: '평가중', type: 'info' };
    }

    function _certPersonStore(role) {
        return role === 'inspector' ? INSPECTORS_STORE : OPERATORS_STORE;
    }

    function _certPerson(role, id) {
        return Storage.getById(_certPersonStore(role), id);
    }

    function _certStats(people) {
        const latest = people.map(_latestCert);
        const certified = latest.filter(c => _certStatus(c).text === '인증').length;
        const expired = latest.filter(c => ['만료', '불합격'].includes(_certStatus(c).text)).length;
        const noCert = latest.filter(c => !c).length;
        const backups = latest.filter(c => c && c.backupPersonId).length;
        return { certified, expired, noCert, backups };
    }

    function renderCertificationTab(el) {
        const people = _certPeople();
        const stats = _certStats(people);
        el.innerHTML = `
            <div class="card" style="margin-bottom:16px;">
                <div class="card-header" style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                    <h4><span class="material-symbols-outlined">workspace_premium</span> 자격인증 관리기준</h4>
                </div>
                <div class="card-body">
                    <div class="stat-cards" style="margin-bottom:14px;">
                        <div class="stat-card green"><div class="stat-card-value">${stats.certified}</div><div class="stat-card-label">유효 인증자</div></div>
                        <div class="stat-card orange"><div class="stat-card-value">${stats.expired}</div><div class="stat-card-label">만료/불합격</div></div>
                        <div class="stat-card blue"><div class="stat-card-value">${stats.backups}</div><div class="stat-card-label">대응인원 지정</div></div>
                        <div class="stat-card purple"><div class="stat-card-value">${stats.noCert}</div><div class="stat-card-label">미인증</div></div>
                    </div>
                    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;">
                        ${[
                            ['공정별 배치기준', '작업자/검사자별 담당 공정, 담당 검사항목, 대체 가능 인원을 지정합니다.'],
                            ['인증 실시 기준', '부적합 판별 실기평가, 품질특성 교육, 동일업무 경력, 품질산포 검증을 기록합니다.'],
                            ['검증 신뢰도 확보', '수기 원본데이터, 검증용 시료, 증빙 문서번호와 보관 위치를 남깁니다.'],
                            ['결원 대응', '휴가/결원 시 대응인원과 투입 전 교육 및 품질보증 조치 사항을 관리합니다.'],
                            ['중요/특별 공정', '도장 액분석, 계측기 사용, 리워크/AOI 등 특별 공정 인증 여부를 별도 표시합니다.']
                        ].map(([title, body]) => `
                            <div style="border:1px solid var(--border-color);border-radius:8px;padding:12px;background:var(--bg-primary);">
                                <div style="font-weight:700;color:var(--text-primary);margin-bottom:5px;">${title}</div>
                                <div style="font-size:0.82rem;color:var(--text-secondary);line-height:1.45;">${body}</div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            </div>
            <div class="card">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">fact_check</span> 작업자/검사자 자격인증 현황 (${people.length}명)</h4>
                </div>
                <div class="card-body" style="padding:0;">
                    <div class="data-table-wrapper">
                        <table class="data-table">
                            <thead>
                                <tr>
                                    <th>구분</th><th>성명</th><th>소속/자격</th><th>담당 공정</th><th>인증 공정/항목</th><th>평가기준</th><th>상태</th><th>평가일</th><th>만료일</th><th>대응인원</th><th>증빙</th><th>작업</th>
                                </tr>
                            </thead>
                            <tbody>${_certTableRows(people)}</tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    function _certTableRows(people) {
        if (!people.length) {
            return `<tr><td colspan="12" style="text-align:center;padding:30px;">검사자 또는 작업자를 먼저 등록하세요.</td></tr>`;
        }
        return people.map(p => {
            const cert = _latestCert(p);
            const status = _certStatus(cert);
            const backup = cert && cert.backupPersonId ? _certPeople().find(x => x.id === cert.backupPersonId) : null;
            const processText = p.role === 'inspector'
                ? (p.processes || []).map(x => ({ incoming:'수입검사', shipping:'출하검사', self:'자주검사' }[x] || x)).join(', ')
                : (p.dept || '-');
            return `
                <tr>
                    <td>${UIUtils.badge(p.roleLabel, p.role === 'inspector' ? 'info' : 'success')}</td>
                    <td><strong>${_certEsc(p.name || '-')}</strong></td>
                    <td>${_certEsc(p.qualification || p.position || '-')}</td>
                    <td>${_certEsc(processText || '-')}</td>
                    <td>${cert ? `<strong>${_certEsc(cert.process || '-')}</strong><br><span style="font-size:0.76rem;color:var(--text-muted);">${_certEsc(cert.duty || '-')}</span>` : '-'}</td>
                    <td style="font-size:0.78rem;">${cert ? _certEsc((cert.methods || []).join(', ') || '-') : '-'}</td>
                    <td>${UIUtils.badge(status.text, status.type)}</td>
                    <td>${cert ? _certEsc(cert.evalDate || '-') : '-'}</td>
                    <td>${cert ? _certEsc(cert.expireDate || '-') : '-'}</td>
                    <td>${backup ? _certEsc(backup.name) : '-'}</td>
                    <td style="font-size:0.78rem;">${cert ? _certEsc([cert.originalDocNo, cert.evidenceSample].filter(Boolean).join(' / ') || '-') : '-'}</td>
                    <td style="white-space:nowrap;">
                        <button class="btn btn-sm btn-outline" onclick="SettingsModule.openCertificationModal('${p.role}','${_certJs(p.id)}')">${cert ? '재평가' : '인증등록'}</button>
                        ${cert ? `<button class="btn btn-sm btn-outline" onclick="SettingsModule.openCertificationModal('${p.role}','${_certJs(p.id)}','${_certJs(cert.id)}')">수정</button>
                        <button class="btn btn-sm btn-outline" onclick="SettingsModule.showCertificationSheet('${p.role}','${_certJs(p.id)}','${_certJs(cert.id)}')">C/S</button>` : ''}
                    </td>
                </tr>`;
        }).join('');
    }

    function _certOptions(selected = '') {
        return CERT_PROCESS_OPTIONS.map(p => `<option value="${_certEsc(p)}" ${p === selected ? 'selected' : ''}>${_certEsc(p)}</option>`).join('');
    }

    function _certMethodChecks(selected = []) {
        return CERT_METHOD_OPTIONS.map(m => `
            <label style="display:flex;align-items:center;gap:6px;">
                <input type="checkbox" name="certMethod" value="${_certEsc(m)}" ${selected.includes(m) ? 'checked' : ''}>
                <span>${_certEsc(m)}</span>
            </label>
        `).join('');
    }

    function _backupOptions(currentId, selected = '') {
        return '<option value="">-- 대응인원 선택 --</option>' + _certPeople()
            .filter(p => p.id !== currentId)
            .map(p => `<option value="${_certEsc(p.id)}" ${p.id === selected ? 'selected' : ''}>${_certEsc(p.roleLabel)} · ${_certEsc(p.name || '')}</option>`)
            .join('');
    }

    function openCertificationModal(role, personId, certId = '') {
        const person = _certPerson(role, personId);
        if (!person) {
            UIUtils.toast('대상자를 찾을 수 없습니다.', 'warning');
            return;
        }
        const cert = certId ? ((person.certifications || []).find(c => c.id === certId) || {}) : {};
        UIUtils.showModal(`${person.name || ''} 자격인증 ${certId ? '수정' : '등록'}`, `
            <div style="padding:10px 12px;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:8px;margin-bottom:12px;">
                <strong>${_certEsc(person.name || '-')}</strong>
                <span style="color:var(--text-muted);font-size:0.84rem;margin-left:8px;">${role === 'inspector' ? '검사자' : '작업자'} · ${_certEsc(person.qualification || person.position || person.dept || '-')}</span>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">인증 공정 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="certProcess">${_certOptions(cert.process || '')}</select>
                </div>
                <div class="form-group">
                    <label class="form-label">담당 항목/업무 <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="certDuty" value="${_certEsc(cert.duty || '')}" placeholder="예: 외관검사 부적합 판별, 도장 액분석, A라인 생산">
                </div>
                <div class="form-group">
                    <label class="form-label">평가 결과</label>
                    <select class="form-select" id="certResult">
                        <option value="합격" ${cert.result !== '불합격' ? 'selected' : ''}>합격</option>
                        <option value="불합격" ${cert.result === '불합격' ? 'selected' : ''}>불합격</option>
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">평가일</label>
                    <input type="date" class="form-input" id="certEvalDate" value="${_certEsc(cert.evalDate || UIUtils.today())}">
                </div>
                <div class="form-group">
                    <label class="form-label">유효기간</label>
                    <input type="date" class="form-input" id="certExpireDate" value="${_certEsc(cert.expireDate || '')}">
                </div>
                <div class="form-group">
                    <label class="form-label">평가자</label>
                    <input type="text" class="form-input" id="certEvaluator" value="${_certEsc(cert.evaluator || '')}" placeholder="평가자/승인자">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">자격인증 실시 기준</label>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;font-size:0.84rem;">
                    ${_certMethodChecks(cert.methods || [])}
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">실기평가 결과</label>
                    <input type="text" class="form-input" id="certPractical" value="${_certEsc(cert.practicalResult || '')}" placeholder="예: 불량유형별 검출 18/20, 계측기 사용 적합">
                </div>
                <div class="form-group">
                    <label class="form-label">품질특성 교육</label>
                    <input type="text" class="form-input" id="certTraining" value="${_certEsc(cert.qualityTraining || '')}" placeholder="교육명/일자/시간">
                </div>
                <div class="form-group">
                    <label class="form-label">동일업무 경력</label>
                    <input type="text" class="form-input" id="certExperience" value="${_certEsc(cert.experience || '')}" placeholder="예: 6개월, 1년 이상">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">품질산포/특별특성 검증</label>
                    <input type="text" class="form-input" id="certVariation" value="${_certEsc(cert.variationCheck || '')}" placeholder="반복생산 산포, 특별공정 판독/분석능력 등">
                </div>
                <div class="form-group">
                    <label class="form-label">대응인원</label>
                    <select class="form-select" id="certBackupPerson">${_backupOptions(personId, cert.backupPersonId || '')}</select>
                </div>
                <div class="form-group">
                    <label class="form-label">결원/대체 투입 방안</label>
                    <input type="text" class="form-input" id="certVacancy" value="${_certEsc(cert.vacancyResponse || '')}" placeholder="투입 전 교육, 품질보증 확인 등">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">수기 원본데이터/문서번호</label>
                    <input type="text" class="form-input" id="certDocNo" value="${_certEsc(cert.originalDocNo || '')}" placeholder="평가표 번호, 원본 보관 위치">
                </div>
                <div class="form-group">
                    <label class="form-label">검증용 시료/증빙</label>
                    <input type="text" class="form-input" id="certSample" value="${_certEsc(cert.evidenceSample || '')}" placeholder="시료 LOT, 사진, 교육기록 등">
                </div>
                <div class="form-group">
                    <label class="form-label">중요/특별 공정 여부</label>
                    <select class="form-select" id="certSpecial">
                        <option value="N" ${cert.specialProcess !== 'Y' ? 'selected' : ''}>일반</option>
                        <option value="Y" ${cert.specialProcess === 'Y' ? 'selected' : ''}>중요/특별 공정</option>
                    </select>
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">비고/후속조치</label>
                <textarea class="form-input" id="certNote" rows="3" placeholder="미흡사항, 재평가 예정, 후속조치">${_certEsc(cert.note || '')}</textarea>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            ${certId ? `<button class="btn btn-danger" onclick="SettingsModule.removeCertification('${role}','${_certJs(personId)}','${_certJs(certId)}')">삭제</button>` : ''}
            <button class="btn btn-primary" onclick="SettingsModule.saveCertification('${role}','${_certJs(personId)}','${_certJs(certId)}')">저장</button>
        `, 'xl');
    }

    async function saveCertification(role, personId, certId = '') {
        const person = _certPerson(role, personId);
        if (!person) return;
        const methods = Array.from(document.querySelectorAll('input[name="certMethod"]:checked')).map(cb => cb.value);
        const data = {
            id: certId || Storage.generateId(),
            process: document.getElementById('certProcess')?.value || '',
            duty: document.getElementById('certDuty')?.value.trim() || '',
            result: document.getElementById('certResult')?.value || '합격',
            evalDate: document.getElementById('certEvalDate')?.value || UIUtils.today(),
            expireDate: document.getElementById('certExpireDate')?.value || '',
            evaluator: document.getElementById('certEvaluator')?.value.trim() || '',
            methods,
            practicalResult: document.getElementById('certPractical')?.value.trim() || '',
            qualityTraining: document.getElementById('certTraining')?.value.trim() || '',
            experience: document.getElementById('certExperience')?.value.trim() || '',
            variationCheck: document.getElementById('certVariation')?.value.trim() || '',
            backupPersonId: document.getElementById('certBackupPerson')?.value || '',
            vacancyResponse: document.getElementById('certVacancy')?.value.trim() || '',
            originalDocNo: document.getElementById('certDocNo')?.value.trim() || '',
            evidenceSample: document.getElementById('certSample')?.value.trim() || '',
            specialProcess: document.getElementById('certSpecial')?.value || 'N',
            note: document.getElementById('certNote')?.value.trim() || ''
        };
        if (!data.process || !data.duty) {
            UIUtils.toast('인증 공정과 담당 항목/업무를 입력하세요.', 'warning');
            return;
        }
        if (methods.length === 0) {
            UIUtils.toast('자격인증 실시 기준을 1개 이상 선택하세요.', 'warning');
            return;
        }
        const certifications = (person.certifications || []).filter(c => c.id !== data.id);
        certifications.push(data);
        await Storage.update(_certPersonStore(role), personId, { ...person, certifications });
        UIUtils.closeModal();
        UIUtils.toast('자격인증 기록이 저장되었습니다.', 'success');
        renderTabContent();
    }

    function removeCertification(role, personId, certId) {
        const person = _certPerson(role, personId);
        if (!person) return;
        UIUtils.confirm('자격인증 기록을 삭제하시겠습니까?', async () => {
            const certifications = (person.certifications || []).filter(c => c.id !== certId);
            await Storage.update(_certPersonStore(role), personId, { ...person, certifications });
            UIUtils.closeModal();
            UIUtils.toast('삭제되었습니다.', 'success');
            renderTabContent();
        });
    }

    function showCertificationSheet(role, personId, certId) {
        const person = _certPerson(role, personId);
        const cert = person ? (person.certifications || []).find(c => c.id === certId) : null;
        if (!person || !cert) return;
        const backup = cert.backupPersonId ? _certPeople().find(p => p.id === cert.backupPersonId) : null;
        const status = _certStatus(cert);
        UIUtils.showModal('자격인증 C/S', `
            <div style="border:1px solid var(--border-color);padding:18px;border-radius:8px;background:#fff;color:#111;">
                <h3 style="text-align:center;margin:0 0 16px;">작업자/검사자 자격인증 평가표</h3>
                <table class="data-table" style="font-size:0.86rem;">
                    <tbody>
                        <tr><th>구분</th><td>${role === 'inspector' ? '검사자' : '작업자'}</td><th>성명</th><td>${_certEsc(person.name || '')}</td></tr>
                        <tr><th>인증 공정</th><td>${_certEsc(cert.process || '')}</td><th>담당 항목</th><td>${_certEsc(cert.duty || '')}</td></tr>
                        <tr><th>평가일</th><td>${_certEsc(cert.evalDate || '')}</td><th>유효기간</th><td>${_certEsc(cert.expireDate || '')}</td></tr>
                        <tr><th>평가 결과</th><td>${_certEsc(status.text)}</td><th>평가자</th><td>${_certEsc(cert.evaluator || '')}</td></tr>
                        <tr><th>실시 기준</th><td colspan="3">${_certEsc((cert.methods || []).join(', '))}</td></tr>
                        <tr><th>실기평가</th><td colspan="3">${_certEsc(cert.practicalResult || '')}</td></tr>
                        <tr><th>품질특성 교육</th><td>${_certEsc(cert.qualityTraining || '')}</td><th>동일업무 경력</th><td>${_certEsc(cert.experience || '')}</td></tr>
                        <tr><th>품질산포/특별특성 검증</th><td colspan="3">${_certEsc(cert.variationCheck || '')}</td></tr>
                        <tr><th>원본데이터</th><td>${_certEsc(cert.originalDocNo || '')}</td><th>검증 시료/증빙</th><td>${_certEsc(cert.evidenceSample || '')}</td></tr>
                        <tr><th>결원 대응인원</th><td>${backup ? _certEsc(backup.name || '') : '-'}</td><th>대체 투입 방안</th><td>${_certEsc(cert.vacancyResponse || '')}</td></tr>
                        <tr><th>비고/후속조치</th><td colspan="3">${_certEsc(cert.note || '')}</td></tr>
                    </tbody>
                </table>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-top:18px;text-align:center;">
                    <div style="border-top:1px solid #111;padding-top:8px;">작성</div>
                    <div style="border-top:1px solid #111;padding-top:8px;">검토</div>
                    <div style="border-top:1px solid #111;padding-top:8px;">승인</div>
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
            <button class="btn btn-primary" onclick="window.print()">인쇄</button>
        `, 'xl');
    }

    function exportCertificationData() {
        const rows = [];
        _certPeople().forEach(p => {
            (p.certifications || []).forEach(c => {
                const backup = c.backupPersonId ? _certPeople().find(x => x.id === c.backupPersonId) : null;
                rows.push([
                    p.roleLabel, p.name || '', p.qualification || p.position || '', c.process || '', c.duty || '',
                    (c.methods || []).join('/'), c.result || '', c.evalDate || '', c.expireDate || '', c.evaluator || '',
                    c.practicalResult || '', c.qualityTraining || '', c.experience || '', c.variationCheck || '',
                    backup ? backup.name || '' : '', c.vacancyResponse || '', c.originalDocNo || '', c.evidenceSample || '',
                    c.specialProcess === 'Y' ? '중요/특별' : '일반', c.note || ''
                ]);
            });
        });
        Storage.exportToCSV(
            ['구분','성명','소속/자격','공정','담당항목','실시기준','결과','평가일','유효기간','평가자','실기평가','품질특성교육','동일업무경력','품질산포검증','대응인원','대체투입방안','원본데이터','검증시료','특별공정','비고'],
            rows,
            '자격인증관리'
        );
    }

    // =====================================================
    // 도료 정보 탭
    // =====================================================
    // 도료종류 배지 색상
    function paintTypeBadge(type) {
        const map = {
            '주제':   'success',
            '경화제': 'danger',
            '희석제': 'warning',
            '안료':   'info'
        };
        return map[type] || '';
    }

    function paintSpecBadge(spec) {
        const map = { 'Primer': 'info', 'Color': 'success', 'Clear': 'warning', '공용': 'secondary' };
        return map[spec] || '';
    }

    /** 도료 구분: 양산 / 개발용 / A/S품 / 공용(양산·A/S 같이 씀) (저장값 정규화)
     *  공용 도료는 도료 창고 재고로 관리한다 — A/S품이 써도 양산 도료처럼 소요량·재고 검사 대상. */
    const PAINT_ITEM_TYPES = ['양산', '개발용', ItemType.AS, ItemType.SHARED];
    function _normPaintItemType(raw) {
        const s = String(raw || '').replace(/품$/, '').trim();
        if (!s) return '';
        if (s === '양산' || s === '양산용') return '양산';
        if (s === '개발' || s === '개발용') return '개발용';
        if (ItemType.isAs(s)) return ItemType.AS;
        return s;
    }
    function paintItemTypeBadge(raw) {
        const t = _normPaintItemType(raw);
        if (t === '양산') return UIUtils.badge('양산', 'success');
        if (t === '개발용') return UIUtils.badge('개발용', 'info');
        if (t === ItemType.AS) return `<span class="badge" style="background:rgba(245,158,11,0.15);color:#d97706;border:1px solid #d97706;">A/S품</span>`;
        if (t === ItemType.SHARED) return `<span class="badge" title="양산품·A/S품이 같이 쓰는 도료" style="background:rgba(124,58,237,0.1);color:#7c3aed;border:1px solid #c4b5fd;">공용</span>`;
        return t ? UIUtils.badge(t, 'secondary') : '<span class="badge" style="background:rgba(239,68,68,0.1);color:#dc2626;border:1px solid #fca5a5;">미지정</span>';
    }
    function _paintItemTypeOptions(selected) {
        const cur = _normPaintItemType(selected);
        return `<option value="">-- 선택 --</option>` +
            PAINT_ITEM_TYPES.map(t =>
                `<option value="${t}" ${cur === t ? 'selected' : ''}>${t}</option>`
            ).join('');
    }
    // 도료 목록(관리/설정)의 구분 열은 "읽기 전용 배지"다. 목록에서 직접 바꾸는 인라인
    // 드롭다운은 오조작으로 마스터 구분이 바뀌는 사고가 있어 제거했다.
    // 구분 변경은 반드시 [보기] → [수정] 모달(editPaintItemType)에서만 한다.
    /** 제품 마스터에 연결된 도료 → 제품 구분으로 도료 구분 추론 */
    function _inferPaintItemTypesFromProducts() {
        const paints = Storage.getAll(PAINT_STORE) || [];
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const paintIds = new Set(paints.map(p => p.id).filter(Boolean));
        const usage = {};
        products.forEach(prod => {
            const it = _normPaintItemType(prod.itemType);
            if (!it) return;
            (prod.paintMaterials || []).forEach(row => {
                ['mainId', 'paintMaterialId', 'hardId', 'thinnerId'].forEach(key => {
                    const id = row && row[key];
                    if (!id || !paintIds.has(id)) return;
                    if (!usage[id]) usage[id] = new Set();
                    usage[id].add(it);
                });
            });
        });
        const result = [];
        paints.forEach(p => {
            if (_normPaintItemType(p.itemType)) return;
            const types = usage[p.id] ? [...usage[p.id]] : [];
            if (types.length === 1) result.push({ id: p.id, name: p.name || '', itemType: types[0] });
            else if (types.length === 2 && types.includes('양산') && types.includes(ItemType.AS)) {
                result.push({ id: p.id, name: p.name || '', itemType: ItemType.SHARED });
            }
        });
        return result;
    }
    /** 도료 구분이 그 도료를 쓰는 제품 구분과 다른지(구분확인) */
    function _paintTypeMismatch(p) {
        return ItemType.typeMismatch(p && p.itemType, ItemType.paintUsers(p && p.id));
    }
    function _paintTypeCell(p) {
        const badge = paintItemTypeBadge(_normPaintItemType(p.itemType));
        return _paintTypeMismatch(p)
            ? badge + ' ' + ItemType.mismatchBadge(p.itemType, ItemType.paintUsers(p.id))
            : badge;
    }

    function _paintItemTypeRank(raw) {
        const t = _normPaintItemType(raw);
        const i = PAINT_ITEM_TYPES.indexOf(t);
        return i >= 0 ? i : 99;
    }

    function _paintOptionHtml(values, selected = '', placeholder = '-- 선택 --') {
        const selectedValue = (selected || '').trim();
        const uniqueValues = [...new Set([selectedValue, ...values].map(v => (v || '').trim()).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'ko'));
        const esc = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        return `<option value="">${placeholder}</option>` +
            uniqueValues.map(v => `<option value="${esc(v)}" ${v === selectedValue ? 'selected' : ''}>${esc(v)}</option>`).join('');
    }

    function _paintSelectOptions(field, selected = '', defaults = []) {
        const paints = Storage.getAll(PAINT_STORE) || [];
        return _paintOptionHtml([
            ...defaults,
            ...paints.map(p => p[field]).filter(Boolean)
        ], selected);
    }

    // 제조사(브랜드) 목록은 고정 6종만 허용한다.
    // 예전에는 _paintSelectOptions처럼 DB에 이미 저장된 값을 후보에 합쳤는데,
    // CSV 일괄 업로드로 구매처명("페인트마당")이 제조사 칸에 잘못 들어간 뒤로
    // 그 값이 select에 정상 선택지처럼 계속 노출되어 다른 도료에도 반복 선택되는 문제가 있었다.
    // 고정 목록만 쓰면 이런 오염이 다시 후보로 뜨지 않는다.
    const PAINT_MANUFACTURERS = ['NOROO', 'KCC', 'PPG', 'YULIM', 'REDSOPT', 'ORIGIN'];
    function _paintManufacturerOptions(selected = '') {
        // 현재 저장된 값이 고정 목록에 없어도(예: 과거 오염된 값) 드롭다운에서 사라지지 않고
        // 보이게 해서, 잘못된 값이 저장돼 있다는 것을 사용자가 알아채고 고칠 수 있게 한다.
        return _paintOptionHtml(PAINT_MANUFACTURERS, selected);
    }

    // 유효기한은 3/6/9/12/18/24개월 등 값이 다양해 고정 select로는 새 값(예: "9개월")을 고를 수 없었다.
    // datalist로 기존 값을 추천은 하되 자유 입력이 가능한 텍스트 입력으로 바꿔 근본적으로 해결한다.
    function _paintShelfLifeInputHtml(inputId, selected = '') {
        const listId = inputId + 'List';
        const esc = v => String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
        const values = [...new Set([
            '3개월', '6개월', '9개월', '1년', '18개월', '2년',
            ...((Storage.getAll(PAINT_STORE) || []).map(p => p.shelfLife).filter(Boolean))
        ])];
        return `<input type="text" class="form-input" id="${inputId}" list="${listId}"
                    value="${esc(selected)}" placeholder="예: 9개월">
                <datalist id="${listId}">
                    ${values.map(v => `<option value="${esc(v)}">`).join('')}
                </datalist>`;
    }

    // 납품처 옵션 HTML (도료 추가/수정 모달용)
    function _customerPaintOptions(selected = '') {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const paints   = Storage.getAll(PAINT_STORE) || [];
        const customers = [...new Set([
            ...products.map(p => p.customer).filter(Boolean),
            ...paints.map(p => p.customer).filter(Boolean)
        ])].sort((a, b) => a.localeCompare(b, 'ko'));
        return `<option value="">전체(공용)</option>` +
            customers.map(c => `<option value="${c}" ${c === selected ? 'selected' : ''}>${c}</option>`).join('');
    }

    function filterPaintList() {
        const supplierElement = document.getElementById('paintSupplierFilter');
        const manufacturerElement = document.getElementById('paintManufacturerFilter');
        const itemTypeElement = document.getElementById('paintItemTypeFilter');
        if (!supplierElement) return;
        const selectedSupplier = supplierElement.value;
        const selectedManufacturer = manufacturerElement ? manufacturerElement.value : '';
        const selectedItemType = itemTypeElement ? itemTypeElement.value : '';

        const tbody = document.querySelector('#settingsContent .data-table tbody');
        if (!tbody) return;

        const rows = tbody.querySelectorAll('tr');
        let visibleCount = 0;

        // "등록된 도료 정보가 없습니다" 메시지만 있는 경우
        if (rows.length === 1 && rows[0].cells.length === 1) return;

        rows.forEach(row => {
            const rowSupplier = row.getAttribute('data-supplier') || '';
            const rowManufacturer = row.getAttribute('data-manufacturer') || '';
            const rowItemType = row.getAttribute('data-item-type') || '';
            const matchSupplier = selectedSupplier === '' || rowSupplier === selectedSupplier;
            const matchManufacturer = selectedManufacturer === '' || rowManufacturer === selectedManufacturer;
            const matchItemType = selectedItemType === ''
                || (selectedItemType === '__check__' ? row.getAttribute('data-type-check') === '1'
                    : selectedItemType === '__unset__' ? !rowItemType : rowItemType === selectedItemType);
            if (matchSupplier && matchManufacturer && matchItemType) {
                row.style.display = '';
                visibleCount++;
            } else {
                row.style.display = 'none';
            }
        });

        const countSpan = document.getElementById('paintCount');
        if (countSpan) countSpan.textContent = visibleCount;
    }

    function renderPaintTab(el) {
        const paints = Storage.getAll(PAINT_STORE).slice().sort((a, b) =>
            _paintItemTypeRank(a.itemType) - _paintItemTypeRank(b.itemType) ||
            (a.supplier || '').localeCompare(b.supplier || '', 'ko') ||
            (a.name || '').localeCompare(b.name || '', 'ko')
        );
        const uniqueSuppliers = [...new Set(paints.map(p => p.supplier).filter(Boolean))].sort();
        const uniqueManufacturers = [...new Set(paints.map(p => p.manufacturer).filter(Boolean))].sort();
        const unsetCount = paints.filter(p => !_normPaintItemType(p.itemType)).length;
        const inferCandidates = unsetCount ? _inferPaintItemTypesFromProducts() : [];
        const usageMap = _paintProductUsageMap();

        el.innerHTML = `
            <div class="card">
                <div class="card-header" style="flex-wrap: wrap; gap: 10px;">
                    <div style="display:flex; align-items:center; gap: 12px;flex-wrap:wrap;">
                        <h4 style="margin:0;"><span class="material-symbols-outlined">palette</span> 도료 정보 (<span id="paintCount">${paints.length}</span>건)</h4>
                        ${unsetCount ? `<span style="font-size:0.78rem;color:#dc2626;font-weight:600;">구분 미지정 ${unsetCount}건</span>` : ''}
                        ${(() => { const n = paints.filter(_paintTypeMismatch).length; return n ? `<span style="font-size:0.78rem;color:#dc2626;font-weight:600;" title="도료 구분이 이 도료를 쓰는 제품의 구분과 다릅니다. 구분 필터에서 '구분확인'으로 모아 볼 수 있습니다.">구분확인 ${n}건</span>` : ''; })()}
                        <select id="paintItemTypeFilter" class="form-input" style="width: 120px; padding: 4px 8px;" onchange="SettingsModule.filterPaintList()">
                            <option value="">전체 구분</option>
                            ${PAINT_ITEM_TYPES.map(t => `<option value="${t}">${t}</option>`).join('')}
                            <option value="__unset__">미지정만</option>
                            <option value="__check__">구분확인</option>
                        </select>
                        <select id="paintSupplierFilter" class="form-input" style="width: 150px; padding: 4px 8px;" onchange="SettingsModule.filterPaintList()">
                            <option value="">전체 구매처</option>
                            ${uniqueSuppliers.map(supplier => `<option value="${supplier}">${supplier}</option>`).join('')}
                        </select>
                        <select id="paintManufacturerFilter" class="form-input" style="width: 150px; padding: 4px 8px;" onchange="SettingsModule.filterPaintList()">
                            <option value="">전체 제조사</option>
                            ${uniqueManufacturers.map(manufacturer => `<option value="${manufacturer}">${manufacturer}</option>`).join('')}
                        </select>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        ${(() => { const n = _sharedPaintCandidates().length; return n ? `
                        <button class="btn btn-outline" style="border-color:#7c3aed;color:#7c3aed;" onclick="SettingsModule.bulkSetSharedPaintItemType()"
                            title="구분이 '양산'이지만 양산품·A/S품이 같이 쓰는 도료를 '공용'으로 바꿉니다.">
                            <span class="material-symbols-outlined">swap_horiz</span> 공용으로 일괄 변경 (${n})
                        </button>` : ''; })()}
                        ${inferCandidates.length ? `
                        <button class="btn btn-outline" style="border-color:#059669;color:#059669;" onclick="SettingsModule.autoFillPaintItemTypes()"
                            title="제품 마스터에 연결된 도료의 구분을 제품 구분으로 채웁니다.">
                            <span class="material-symbols-outlined">auto_fix</span> 구분 자동채우기 (${inferCandidates.length})
                        </button>` : ''}
                        <button class="btn btn-outline" style="border-color:#6366f1;color:#4f46e5;" onclick="SettingsModule.openPaintValidationModal()">
                            <span class="material-symbols-outlined">verified</span> 도료 검증
                        </button>
                        <button class="btn btn-primary" onclick="SettingsModule.openAddPaintModal()">
                            <span class="material-symbols-outlined">add</span> 도료 추가
                        </button>
                    </div>
                </div>
                <div class="card-body">
                    ${paints.length === 0 ?
                `<p style="color:var(--text-muted);text-align:center;padding:30px;">등록된 도료 정보가 없습니다.</p>` :
                `<div class="data-table-wrapper">
                            <table class="data-table">
                                <thead>
                                    <tr>
                                        <th>No</th>
                                        <th style="white-space:nowrap;">구분</th>
                                        <th>구매처</th>
                                        <th>도료명</th>
                                        <th>도료특징</th>
                                        <th>제조사</th>
                                        <th>도료종류</th>
                                        <th>도료 사양</th>
                                        <th>포장 용량</th>
                                        <th>매입 단가</th>
                                        <th>KG당 단가</th>
                                        <th>유효기한</th>
                                        <th style="white-space:nowrap;">도료 사용제품</th>
                                        <th>작업</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${paints.map((p, i) => {
                                        const usedCount = (usageMap[p.id] || []).length;
                                        const packUnitNum = Number(p.packUnit) || 0;
                                        const priceNum = Number(String(p.purchasePrice || '').replace(/,/g, '')) || 0;
                                        const perKg = packUnitNum > 0 && priceNum > 0 ? Math.round(priceNum / packUnitNum) : 0;
                                        const itemType = _normPaintItemType(p.itemType);
                                        const escA = v => String(v ?? '').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
                                        return `
                                        <tr data-supplier="${escA(p.supplier || '')}" data-manufacturer="${escA(p.manufacturer || '')}" data-item-type="${escA(itemType)}" data-type-check="${_paintTypeMismatch(p) ? '1' : ''}">
                                            <td>${i + 1}</td>
                                            <td style="white-space:nowrap;">${_paintTypeCell(p)}</td>
                                            <td>${p.supplier || '-'}</td>
                                            <td><strong>${p.name || '-'}</strong></td>
                                            <td>${p.feature || '-'}</td>
                                            <td>${p.manufacturer || '-'}</td>
                                            <td>${p.paintType ? UIUtils.badge(p.paintType, paintTypeBadge(p.paintType)) : '-'}</td>
                                            <td>${p.paintSpec ? UIUtils.badge(p.paintSpec, paintSpecBadge(p.paintSpec)) : '-'}</td>
                                            <td>${p.packUnit ? p.packUnit + ' KG' : '-'}</td>
                                            <td style="text-align:right;">${priceNum ? priceNum.toLocaleString() : '-'}</td>
                                            <td style="text-align:right;color:var(--text-secondary);">${perKg ? perKg.toLocaleString() + ' 원' : '-'}</td>
                                            <td>${p.shelfLife || '-'}</td>
                                            <td style="text-align:center;white-space:nowrap;">${usedCount
                                                ? `<button class="btn btn-sm btn-outline" style="border-color:#059669;color:#059669;" onclick="SettingsModule.viewPaintProducts('${p.id}')" title="이 도료가 연결된 제품 목록">${usedCount}개</button>`
                                                : '<span style="color:var(--text-muted);" title="제품정보에 연결되지 않은 도료">0</span>'}</td>
                                            <td>
                                                <button class="btn btn-sm btn-outline" onclick="SettingsModule.viewPaint('${p.id}')">보기</button>
                                            </td>
                                        </tr>`;
                                    }).join('')}
                                </tbody>
                            </table>
                        </div>`
            }
                </div>
            </div>
        `;
    }

    // 도료 id → 연결 제품 목록 [{ product, rows: [{ processTag, paintSpec, slot }] }]
    // 제품정보 > 도료 구성(paintMaterials)의 주제/경화제/희석제 칸 기준. 같은 제품은 1개로 센다.
    function _paintProductUsageMap() {
        const map = {};
        (Storage.getAll(DB.STORES.PRODUCTS) || []).forEach(product => {
            (product.paintMaterials || []).forEach(row => {
                [
                    ['주제', row.mainId || row.paintMaterialId || ''],
                    ['경화제', row.hardId || ''],
                    ['희석제', row.thinnerId || '']
                ].forEach(([slot, id]) => {
                    if (!id || _isNoNeedPaintSelection(id)) return;
                    const list = map[id] || (map[id] = []);
                    let entry = list.find(e => e.product === product);
                    if (!entry) list.push(entry = { product, rows: [] });
                    entry.rows.push({ processTag: row.processTag || '', paintSpec: row.paintSpec || '', slot });
                });
            });
        });
        return map;
    }

    function viewPaintProducts(id) {
        const p = Storage.getById(PAINT_STORE, id);
        if (!p) return;
        const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        const list = (_paintProductUsageMap()[id] || []).slice().sort((a, b) =>
            String(a.product.carModel || '').localeCompare(String(b.product.carModel || ''), 'ko') ||
            String(a.product.partName || '').localeCompare(String(b.product.partName || ''), 'ko') ||
            String(a.product.color || '').localeCompare(String(b.product.color || ''), 'ko'));
        const rowsHtml = list.map((e, i) => {
            const seen = {};
            e.rows.forEach(r => {
                const key = `${r.processTag}|${r.paintSpec}|${r.slot}`;
                seen[key] = (seen[key] || 0) + 1;
            });
            const usage = Object.entries(seen).map(([key, n]) => {
                const [processTag, paintSpec, slot] = key.split('|');
                const dup = n > 1 ? ` <span style="color:#dc2626;font-weight:600;" title="같은 공정·사양·역할에 중복 등록">중복 ${n}행</span>` : '';
                return `<div>${esc(processTag || '-')} · ${esc(paintSpec || '-')} · ${slot}${dup}</div>`;
            }).join('');
            return `
                <tr>
                    <td>${i + 1}</td>
                    <td style="white-space:nowrap;">${esc(e.product.carModel || '-')}</td>
                    <td style="white-space:nowrap;"><strong>${esc(e.product.partName || '-')}</strong></td>
                    <td style="white-space:nowrap;">${esc(e.product.color || '-')}</td>
                    <td style="white-space:nowrap;font-size:0.8rem;">${usage}</td>
                    <td style="white-space:nowrap;"><button class="btn btn-sm btn-outline" onclick="SettingsModule.editProduct('${e.product.id}', true)">제품 수정</button></td>
                </tr>`;
        }).join('');

        UIUtils.showModal(`도료 사용제품 — ${p.name || '-'} (${list.length}개)`, `
            <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:8px;">
                ${esc(p.supplier || '-')} / ${esc(p.manufacturer || '-')} · 제품정보의 도료 구성(주제·경화제·희석제)에 연결된 제품입니다.
            </div>
            ${list.length ? `
            <div class="data-table-wrapper">
                <table class="data-table" style="width:auto;min-width:100%;">
                    <thead><tr><th>No</th><th>차종</th><th>품명</th><th>컬러</th><th>공정 · 사양 · 역할</th><th>작업</th></tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>` : `<p style="color:var(--text-muted);text-align:center;padding:24px;">연결된 제품이 없습니다.</p>`}
        `);
    }

    function _normPaintText(value) {
        return String(value || '')
            .toUpperCase()
            .replace(/\s+/g, '')
            .replace(/[._\-]/g, '')
            .trim();
    }

    function openPaintValidationModal() {
        const paints = Storage.getAll(PAINT_STORE) || [];
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const paintMap = {};
        paints.forEach(p => { if (p.id) paintMap[p.id] = p; });

        const usedIds = new Set();
        const missingRefs = [];
        products.forEach(product => {
            (product.paintMaterials || []).forEach((row, rowIdx) => {
                [
                    ['주제', row.mainId || row.paintMaterialId || ''],
                    ['경화제', row.hardId || ''],
                    ['희석제', row.thinnerId || '']
                ].forEach(([slot, id]) => {
                    if (!id) return;
                    if (_isNoNeedPaintSelection(id)) return;
                    if (paintMap[id]) usedIds.add(id);
                    else missingRefs.push({ product, rowIdx, slot, id });
                });
            });
        });

        const groups = {};
        paints.forEach(p => {
            const key = _normPaintText(p.name);
            if (!key) return;
            if (!groups[key]) groups[key] = [];
            groups[key].push(p);
        });
        const duplicateGroups = Object.values(groups).filter(list => list.length > 1);
        const vendorMismatch = duplicateGroups.filter(list => {
            const suppliers = new Set(list.map(p => (p.supplier || '').trim()).filter(Boolean));
            const makers = new Set(list.map(p => (p.manufacturer || '').trim()).filter(Boolean));
            return suppliers.size > 1 || makers.size > 1;
        });
        const unlinkedPaints = paints.filter(p => !usedIds.has(p.id));
        const noName = paints.filter(p => !(p.name || '').trim());
        const noMeta = paints.filter(p => !(p.supplier || '').trim() || !(p.manufacturer || '').trim());

        const issueCount = missingRefs.length + duplicateGroups.length + noName.length + noMeta.length;
        const warnCount = unlinkedPaints.length + vendorMismatch.length;
        const stat = (label, value, color) => `
            <div style="flex:1;min-width:130px;padding:10px 12px;border-radius:8px;background:${color}12;border:1px solid ${color}44;">
                <div style="font-size:1.2rem;font-weight:800;color:${color};">${value}</div>
                <div style="font-size:0.78rem;color:var(--text-secondary);">${label}</div>
            </div>`;
        const paintEditBtn = id => `<button class="btn btn-sm btn-outline" onclick="SettingsModule.editPaint('${id}', true)">수정</button>`;
        const paintDeleteBtn = id => `<button class="btn btn-sm btn-danger" onclick="SettingsModule.deleteUnlinkedPaintFromValidation('${id}')">삭제</button>`;
        const productEditBtn = id => `<button class="btn btn-sm btn-outline" onclick="SettingsModule.editProduct('${id}', true)">제품 수정</button>`;
        const paintLabel = p => `${p.supplier || '-'} / ${p.name || '-'} / ${p.manufacturer || '-'}`;
        const dupHtml = duplicateGroups.length ? duplicateGroups.map((list, i) => `
            <tr>
                <td>${i + 1}</td>
                <td><strong>${list[0].name || '-'}</strong></td>
                <td>${list.map(p => `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:0.78rem;padding:2px 0;">
                    <span>${paintLabel(p)}</span>${paintEditBtn(p.id)}
                </div>`).join('')}</td>
            </tr>`).join('') : `<tr><td colspan="3" style="text-align:center;color:#10b981;padding:16px;">중복 후보 없음</td></tr>`;
        const missingHtml = missingRefs.length ? missingRefs.map((r, i) => `
            <tr>
                <td>${i + 1}</td>
                <td>${r.product.carModel || '-'}</td>
                <td><strong>${r.product.partName || '-'}</strong></td>
                <td>${r.slot}</td>
                <td style="font-family:monospace;font-size:0.75rem;color:#ef4444;">${r.id}</td>
                <td style="white-space:nowrap;">
                    ${productEditBtn(r.product.id)}
                    <button class="btn btn-sm btn-danger" onclick="SettingsModule.clearMissingPaintRef('${r.product.id}', ${r.rowIdx}, '${r.slot}')">연결 비우기</button>
                </td>
            </tr>`).join('') : `<tr><td colspan="6" style="text-align:center;color:#10b981;padding:16px;">끊어진 제품 연결 없음</td></tr>`;
        const unlinkedHtml = unlinkedPaints.length ? unlinkedPaints.map((p, i) => `
            <tr>
                <td>${i + 1}</td>
                <td>${p.supplier || '-'}</td>
                <td><strong>${p.name || '-'}</strong></td>
                <td>${p.manufacturer || '-'}</td>
                <td>${p.paintType || '-'}</td>
                <td>${p.paintSpec || '-'}</td>
                <td style="white-space:nowrap;">${paintEditBtn(p.id)} ${paintDeleteBtn(p.id)}</td>
            </tr>`).join('') : `<tr><td colspan="7" style="text-align:center;color:#10b981;padding:16px;">모든 도료가 제품정보에 연결되어 있습니다.</td></tr>`;
        const metaHtml = noMeta.length ? noMeta.map((p, i) => `
            <tr>
                <td>${i + 1}</td>
                <td>${p.supplier || '<span style="color:#ef4444;">구매처 없음</span>'}</td>
                <td><strong>${p.name || '-'}</strong></td>
                <td>${p.manufacturer || '<span style="color:#ef4444;">제조사 없음</span>'}</td>
                <td>${paintEditBtn(p.id)}</td>
            </tr>`).join('') : `<tr><td colspan="5" style="text-align:center;color:#10b981;padding:16px;">구매처/제조사 누락 없음</td></tr>`;

        UIUtils.showModal('도료 검증 — 제품정보 연결 및 명칭 점검', `
            <style>
                .paint-validation-view,
                .paint-validation-view table,
                .paint-validation-view th,
                .paint-validation-view td,
                .paint-validation-view div,
                .paint-validation-view span {
                    font-size: 12px !important;
                }
                .paint-validation-view .btn {
                    font-size: 12px !important;
                    padding: 2px 6px !important;
                }
                .paint-validation-view table {
                    table-layout: fixed !important;
                    width: 100% !important;
                }
                .paint-validation-view th,
                .paint-validation-view td {
                    white-space: nowrap !important;
                    overflow: hidden !important;
                    text-overflow: ellipsis !important;
                    padding: 4px 6px !important;
                    line-height: 1.25 !important;
                }
                .paint-validation-view th:nth-child(1),
                .paint-validation-view td:nth-child(1) {
                    width: 34px !important;
                    max-width: 34px !important;
                    text-align: center !important;
                }
                .paint-validation-view th:last-child,
                .paint-validation-view td:last-child {
                    width: 112px !important;
                    max-width: 112px !important;
                    text-align: center !important;
                }
                .paint-validation-view .pv-actions {
                    width: 116px !important;
                    max-width: 116px !important;
                }
                .paint-validation-view td strong {
                    white-space: nowrap !important;
                }
            </style>
            <div class="paint-validation-view" style="font-size:12px;">
            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
                ${stat('도료 마스터', paints.length, '#3b82f6')}
                ${stat('제품정보 연결', usedIds.size, '#10b981')}
                ${stat('오류/확인 필요', issueCount, issueCount ? '#ef4444' : '#10b981')}
                ${stat('미사용/주의', warnCount, warnCount ? '#f59e0b' : '#10b981')}
            </div>
            <p style="margin:0 0 12px;color:var(--text-secondary);font-size:0.84rem;line-height:1.6;">
                도료명은 공백, 하이픈, 점, 밑줄을 제거하고 대문자로 변환해 중복 후보를 찾습니다.
                제품정보의 도료 연결은 저장된 도료 ID 기준으로 검증합니다.
            </p>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;">
                    <h4 style="margin:0;padding:10px 12px;background:var(--bg-secondary);font-size:0.9rem;">중복/오타 후보</h4>
                    <div style="max-height:220px;overflow:auto;">
                        <table class="data-table">
                            <colgroup><col style="width:34px"><col style="width:120px"><col></colgroup>
                            <thead><tr><th>No</th><th>기준명</th><th>후보 목록</th></tr></thead><tbody>${dupHtml}</tbody>
                        </table>
                    </div>
                </div>
                <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;">
                    <h4 style="margin:0;padding:10px 12px;background:var(--bg-secondary);font-size:0.9rem;">끊어진 제품 연결</h4>
                    <div style="max-height:220px;overflow:auto;">
                        <table class="data-table">
                            <colgroup>
                                <col style="width:34px"><col style="width:48px"><col><col style="width:48px"><col style="width:96px"><col style="width:116px">
                            </colgroup>
                            <thead><tr><th>No</th><th>차종</th><th>품명</th><th>구분</th><th>도료 ID</th><th class="pv-actions">작업</th></tr></thead><tbody>${missingHtml}</tbody>
                        </table>
                    </div>
                </div>
                <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;">
                    <h4 style="margin:0;padding:10px 12px;background:var(--bg-secondary);font-size:0.9rem;">제품정보 미연결 도료</h4>
                    <div style="max-height:240px;overflow:auto;">
                        <table class="data-table">
                            <colgroup>
                                <col style="width:34px"><col style="width:78px"><col><col style="width:82px"><col style="width:52px"><col style="width:58px"><col style="width:116px">
                            </colgroup>
                            <thead><tr><th>No</th><th>구매처</th><th>도료명</th><th>제조사</th><th>종류</th><th>사양</th><th class="pv-actions">작업</th></tr></thead><tbody>${unlinkedHtml}</tbody>
                        </table>
                    </div>
                </div>
                <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;">
                    <h4 style="margin:0;padding:10px 12px;background:var(--bg-secondary);font-size:0.9rem;">구매처/제조사 누락</h4>
                    <div style="max-height:240px;overflow:auto;">
                        <table class="data-table">
                            <colgroup><col style="width:34px"><col style="width:82px"><col><col style="width:92px"><col style="width:116px"></colgroup>
                            <thead><tr><th>No</th><th>구매처</th><th>도료명</th><th>제조사</th><th class="pv-actions">작업</th></tr></thead><tbody>${metaHtml}</tbody>
                        </table>
                    </div>
                </div>
            </div>
            </div>
        `, `<button class="btn btn-primary" onclick="UIUtils.closeModal()">닫기</button>`, 'xxl');
    }

    function clearMissingPaintRef(productId, rowIdx, slot) {
        const product = Storage.getById(DB.STORES.PRODUCTS, productId);
        if (!product) {
            UIUtils.toast('제품 정보를 찾을 수 없습니다.', 'error');
            return;
        }
        UIUtils.confirm('끊어진 도료 연결을 비우시겠습니까?', async () => {
            const paintMaterials = Array.isArray(product.paintMaterials) ? product.paintMaterials.map(r => ({ ...r })) : [];
            const row = paintMaterials[rowIdx];
            if (!row) {
                UIUtils.toast('도료 연결 행을 찾을 수 없습니다.', 'error');
                return;
            }
            if (slot === '주제') {
                row.mainId = '';
                row.paintMaterialId = '';
            } else if (slot === '경화제') {
                row.hardId = '';
            } else if (slot === '희석제') {
                row.thinnerId = '';
            }
            const cleaned = paintMaterials.filter(r => r.paintSpec || r.mainId || r.hardId || r.thinnerId || r.paintMaterialId);
            await Storage.update(DB.STORES.PRODUCTS, productId, { ...product, paintMaterials: cleaned });
            await Storage.refresh(DB.STORES.PRODUCTS);
            UIUtils.toast('끊어진 도료 연결을 비웠습니다.', 'success');
            openPaintValidationModal();
        });
    }

    function deleteUnlinkedPaintFromValidation(paintId) {
        const paint = Storage.getById(PAINT_STORE, paintId);
        if (!paint) {
            UIUtils.toast('도료 정보를 찾을 수 없습니다.', 'error');
            return;
        }
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        const stillLinked = products.some(product =>
            (product.paintMaterials || []).some(row =>
                row.mainId === paintId ||
                row.paintMaterialId === paintId ||
                row.hardId === paintId ||
                row.thinnerId === paintId
            )
        );
        if (stillLinked) {
            UIUtils.toast('제품정보에 연결된 도료는 여기서 삭제할 수 없습니다.', 'warning');
            openPaintValidationModal();
            return;
        }
        UIUtils.confirm(`제품정보 미연결 도료 "${paint.name || '-'}"를 삭제하시겠습니까?`, async () => {
            await Storage.remove(PAINT_STORE, paintId);
            await Storage.refresh(PAINT_STORE);
            UIUtils.toast('미연결 도료를 삭제했습니다.', 'success');
            openPaintValidationModal();
        });
    }

    function _paintInlineAdd(selectId) {
        const sel = document.getElementById(selectId);
        const zoneId = selectId + '_addZone';
        const existing = document.getElementById(zoneId);
        if (existing) { existing.remove(); return; }
        const zone = document.createElement('div');
        zone.id = zoneId;
        zone.style.cssText = 'display:flex;gap:4px;margin-top:4px;';
        zone.innerHTML = `
            <input id="${selectId}_newVal" type="text" class="form-input" style="flex:1;font-size:0.82rem;padding:4px 8px;"
                placeholder="새 항목 입력 후 Enter"
                onkeydown="if(event.key==='Enter'){event.preventDefault();SettingsModule._paintInlineConfirm('${selectId}');}
                           if(event.key==='Escape'){document.getElementById('${zoneId}').remove();}">
            <button type="button" onclick="SettingsModule._paintInlineConfirm('${selectId}')"
                style="padding:3px 10px;font-size:0.78rem;background:var(--accent-blue);color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">추가</button>
            <button type="button" onclick="document.getElementById('${zoneId}').remove()"
                style="padding:3px 8px;font-size:0.78rem;background:transparent;border:1px solid var(--border-color);border-radius:4px;cursor:pointer;">✕</button>`;
        sel.parentNode.insertBefore(zone, sel.nextSibling);
        requestAnimationFrame(() => { const inp = document.getElementById(selectId + '_newVal'); if (inp) inp.focus(); });
    }

    function _paintInlineConfirm(selectId) {
        const inp = document.getElementById(selectId + '_newVal');
        const val = inp ? inp.value.trim() : '';
        if (!val) { UIUtils.toast('값을 입력하세요.', 'warning'); return; }
        const sel = document.getElementById(selectId);
        if (!sel) return;
        // 중복 체크
        const exists = Array.from(sel.options).some(o => o.value === val);
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = val; opt.textContent = val;
            sel.appendChild(opt);
        }
        sel.value = val;
        const zone = document.getElementById(selectId + '_addZone');
        if (zone) zone.remove();
    }

    function openAddPaintModal() {
        UIUtils.showModal('도료 정보 추가', `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label" style="display:flex;justify-content:space-between;align-items:center;">구매처
                        <button type="button" onclick="SettingsModule._paintInlineAdd('addPaintSupplier')"
                            style="font-size:0.72rem;padding:1px 7px;background:transparent;border:1px solid var(--border-color);border-radius:4px;cursor:pointer;color:var(--accent-blue);font-weight:600;">+ 추가</button>
                    </label>
                    <select class="form-select" id="addPaintSupplier">
                        ${_paintSelectOptions('supplier', '', ['페인트마당', '로얄페인트', '노루페인트'])}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료명 <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="addPaintName" placeholder="예: PRIMER BLACK, TOP WHITE">
                </div>
                <div class="form-group">
                    <label class="form-label">구분</label>
                    <select class="form-select" id="addPaintItemType">
                        ${_paintItemTypeOptions('양산')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료특징</label>
                    <input type="text" class="form-input" id="addPaintFeature" placeholder="예: 1액형, 고내후성, 속건">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label" style="display:flex;justify-content:space-between;align-items:center;">제조사
                        <button type="button" onclick="SettingsModule._paintInlineAdd('addPaintManufacturer')"
                            style="font-size:0.72rem;padding:1px 7px;background:transparent;border:1px solid var(--border-color);border-radius:4px;cursor:pointer;color:var(--accent-blue);font-weight:600;">+ 추가</button>
                    </label>
                    <select class="form-select" id="addPaintManufacturer">
                        ${_paintManufacturerOptions('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료종류</label>
                    <select class="form-select" id="addPaintType">
                        <option value="">-- 선택 --</option>
                        <option value="주제">주제</option>
                        <option value="경화제">경화제</option>
                        <option value="희석제">희석제</option>
                        <option value="안료">안료</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료 사양</label>
                    <select class="form-select" id="addPaintSpec">
                        <option value="">-- 선택 --</option>
                        <option value="Primer">Primer</option>
                        <option value="Color">Color</option>
                        <option value="Clear">Clear</option>
                        <option value="공용">공용</option>
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">포장 용량 (KG)</label>
                    <input type="number" class="form-input" id="addPaintPackUnit" placeholder="KG 제외 숫자만 입력 (예: 20)">
                </div>
                <div class="form-group">
                    <label class="form-label">매입 단가 (원)</label>
                    <input type="number" class="form-input" id="addPaintPurchasePrice" placeholder="0">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">유효기한</label>
                    ${_paintShelfLifeInputHtml('addPaintShelfLife', '')}
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.savePaint()">추가</button>
        `);
    }

    async function savePaint() {
        const supplier = document.getElementById('addPaintSupplier').value.trim();
        const name = document.getElementById('addPaintName').value.trim();
        const manufacturer = document.getElementById('addPaintManufacturer').value.trim();
        const packUnit = document.getElementById('addPaintPackUnit').value.trim();
        const shelfLife = document.getElementById('addPaintShelfLife').value.trim();
        const paintType = document.getElementById('addPaintType').value;
        const paintSpec = document.getElementById('addPaintSpec').value;
        const itemType = _normPaintItemType((document.getElementById('addPaintItemType') || {}).value);
        if (!name) {
            UIUtils.toast('도료명을 입력하세요.', 'warning');
            return;
        }

        await Storage.add(PAINT_STORE, {
            supplier,
            name,
            feature: document.getElementById('addPaintFeature').value.trim(),
            manufacturer,
            packUnit,
            purchasePrice: document.getElementById('addPaintPurchasePrice').value.trim(),
            shelfLife,
            paintType,
            paintSpec,
            itemType
        });
        UIUtils.closeModal();
        UIUtils.toast('도료 정보가 추가되었습니다.', 'success');
        renderTabContent();
    }

    function viewPaint(id) {
        const p = Storage.getById(PAINT_STORE, id);
        if (!p) return;

        const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        const packUnitNum = Number(p.packUnit) || 0;
        const priceNum = Number(String(p.purchasePrice || '').replace(/,/g, '')) || 0;
        const perKg = packUnitNum > 0 && priceNum > 0 ? Math.round(priceNum / packUnitNum) : 0;
        const itemType = _normPaintItemType(p.itemType);
        const field = (label, valueHtml) => `
            <div style="display:flex;gap:12px;padding:8px 0;border-bottom:1px solid var(--border-color);align-items:flex-start;">
                <div style="width:96px;flex-shrink:0;color:var(--text-muted);font-size:0.82rem;">${label}</div>
                <div style="flex:1;font-size:0.88rem;">${valueHtml || '-'}</div>
            </div>`;

        UIUtils.showModal(`도료 정보 — ${esc(p.name || '-')}`, `
            <div style="padding:2px 0;">
                ${field('구분', _paintTypeCell(p))}
                ${field('구매처', esc(p.supplier))}
                ${field('도료명', `<strong>${esc(p.name)}</strong>`)}
                ${field('도료특징', esc(p.feature))}
                ${field('제조사', esc(p.manufacturer))}
                ${field('도료종류', p.paintType ? UIUtils.badge(p.paintType, paintTypeBadge(p.paintType)) : '-')}
                ${field('도료 사양', p.paintSpec ? UIUtils.badge(p.paintSpec, paintSpecBadge(p.paintSpec)) : '-')}
                ${field('포장 용량', packUnitNum ? esc(packUnitNum) + ' KG' : '-')}
                ${field('매입 단가', priceNum ? priceNum.toLocaleString() + ' 원' : '-')}
                ${field('KG당 단가', perKg ? perKg.toLocaleString() + ' 원' : '-')}
                ${field('유효기한', esc(p.shelfLife))}
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
            <button class="btn btn-outline" onclick="UIUtils.closeModal();setTimeout(function(){SettingsModule.editPaint('${id}');},80);">수정</button>
            <button class="btn btn-danger" onclick="SettingsModule.removePaint('${id}')">삭제</button>
        `, 'md');
    }

    function editPaint(id, returnToValidation = false) {
        const p = Storage.getById(PAINT_STORE, id);
        if (!p) return;

        UIUtils.showModal('도료 정보 수정', `
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">구매처</label>
                    <select class="form-select" id="editPaintSupplier">
                        ${_paintSelectOptions('supplier', p.supplier || '', ['페인트마당', '로얄페인트', '노루페인트'])}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료명 <span style="color:var(--accent-red)">*</span></label>
                    <input type="text" class="form-input" id="editPaintName" value="${p.name || ''}">
                </div>
                <div class="form-group">
                    <label class="form-label">구분</label>
                    <select class="form-select" id="editPaintItemType">
                        ${_paintItemTypeOptions(p.itemType || '')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료특징</label>
                    <input type="text" class="form-input" id="editPaintFeature" value="${p.feature || ''}" placeholder="예: 1액형, 고내후성, 속건">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">제조사</label>
                    <select class="form-select" id="editPaintManufacturer">
                        ${_paintManufacturerOptions(p.manufacturer || '')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료종류</label>
                    <select class="form-select" id="editPaintType">
                        <option value="">-- 선택 --</option>
                        <optgroup label="도료">
                            <option value="주제"    ${p.paintType === '주제'    ? 'selected' : ''}>주제</option>
                            <option value="경화제"  ${p.paintType === '경화제'  ? 'selected' : ''}>경화제</option>
                            <option value="희석제"  ${p.paintType === '희석제'  ? 'selected' : ''}>희석 신너</option>
                            <option value="안료"    ${p.paintType === '안료'    ? 'selected' : ''}>안료</option>
                        </optgroup>
                        <optgroup label="세척제">
                            <option value="IPA세척제" ${p.paintType === 'IPA세척제' ? 'selected' : ''}>IPA 세척제</option>
                            <option value="세척신너"  ${p.paintType === '세척신너'  ? 'selected' : ''}>세척신너</option>
                            <option value="세척제"    ${p.paintType === '세척제'    ? 'selected' : ''}>기타 세척제</option>
                        </optgroup>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">도료 사양</label>
                    <select class="form-select" id="editPaintSpec">
                        <option value="">-- 선택 --</option>
                        <option value="Primer" ${p.paintSpec === 'Primer' ? 'selected' : ''}>Primer</option>
                        <option value="Color"  ${p.paintSpec === 'Color'  ? 'selected' : ''}>Color</option>
                        <option value="Clear"  ${p.paintSpec === 'Clear'  ? 'selected' : ''}>Clear</option>
                        <option value="공용"   ${p.paintSpec === '공용'   ? 'selected' : ''}>공용</option>
                    </select>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">포장 용량 (KG)</label>
                    <input type="number" class="form-input" id="editPaintPackUnit" value="${p.packUnit || ''}" placeholder="KG 제외 숫자만 입력 (예: 20)">
                </div>
                <div class="form-group">
                    <label class="form-label">매입 단가 (원)</label>
                    <input type="number" class="form-input" id="editPaintPurchasePrice" value="${p.purchasePrice || ''}" placeholder="0">
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">유효기한</label>
                    ${_paintShelfLifeInputHtml('editPaintShelfLife', p.shelfLife || '')}
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="${returnToValidation ? 'SettingsModule.openPaintValidationModal()' : 'UIUtils.closeModal()'}">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.updatePaint('${id}', ${returnToValidation ? 'true' : 'false'})">저장</button>
        `);
    }

    /** '양산'으로 저장돼 있지만 양산품·A/S품이 같이 쓰는 도료 — '공용'으로 바꿀 후보 */
    function _sharedPaintCandidates() {
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        return (Storage.getAll(PAINT_STORE) || []).filter(p =>
            _normPaintItemType(p.itemType) === '양산'
            && ItemType.expectedAsType(ItemType.paintUsers(p.id, products)) === ItemType.SHARED);
    }

    // 구분확인 중 "양산 → 공용" 후보를 한 번에 바꾼다. 다른 구분확인(A/S품인데 양산이 쓰는 도료 등)은
    // 도료 지정이 틀렸을 수도 있어 사람이 하나씩 확인하도록 건드리지 않는다.
    async function bulkSetSharedPaintItemType() {
        const candidates = _sharedPaintCandidates();
        if (!candidates.length) {
            UIUtils.toast('공용으로 바꿀 도료가 없습니다. (구분이 양산이고 양산품·A/S품이 같이 쓰는 도료만 대상)', 'info');
            return;
        }
        const names = candidates.map(p => p.name || p.id).join(', ');
        UIUtils.confirm(
            `양산품과 A/S품이 같이 쓰는 도료 ${candidates.length}건의 구분을 '양산' → '공용'으로 바꾸겠습니까? 대상: ${names}`,
            async () => {
                let ok = 0, fail = 0;
                for (const c of candidates) {
                    const p = Storage.getById(PAINT_STORE, c.id);
                    if (!p || _normPaintItemType(p.itemType) !== '양산') continue;
                    try {
                        await Storage.update(PAINT_STORE, c.id, { ...p, itemType: ItemType.SHARED });
                        ok++;
                    } catch (e) {
                        fail++;
                        console.warn('[Settings] paint itemType shared bulk failed', c.id, e);
                    }
                }
                UIUtils.toast(`도료 ${ok}건을 공용으로 바꿨습니다.` + (fail ? ` (${fail}건 실패)` : ''), fail ? 'warning' : 'success');
                renderTabContent();
            }
        );
    }

    async function autoFillPaintItemTypes() {
        const candidates = _inferPaintItemTypesFromProducts();
        if (!candidates.length) {
            UIUtils.toast('자동으로 채울 도료가 없습니다. (제품에 연결된 미지정 도료만 대상)', 'info');
            return;
        }
        UIUtils.confirm(
            `제품 마스터에 연결된 도료 ${candidates.length}건의 구분을 자동으로 채우겠습니까?\n(이미 구분이 있는 도료는 변경하지 않습니다)`,
            async () => {
                let ok = 0;
                for (const c of candidates) {
                    const p = Storage.getById(PAINT_STORE, c.id);
                    if (!p || _normPaintItemType(p.itemType)) continue;
                    try {
                        await Storage.update(PAINT_STORE, c.id, { ...p, itemType: c.itemType });
                        ok++;
                    } catch (e) {
                        console.warn('[Settings] paint itemType autoFill failed', c.id, e);
                    }
                }
                UIUtils.toast(`도료 구분 ${ok}건을 자동 채웠습니다.`, 'success');
                renderTabContent();
            }
        );
    }

    async function updatePaint(id, returnToValidation = false) {
        const supplier = document.getElementById('editPaintSupplier').value.trim();
        const name = document.getElementById('editPaintName').value.trim();
        const manufacturer = document.getElementById('editPaintManufacturer').value.trim();
        const packUnit = document.getElementById('editPaintPackUnit').value.trim();
        const shelfLife = document.getElementById('editPaintShelfLife').value.trim();
        const paintType = document.getElementById('editPaintType').value;
        const paintSpec = document.getElementById('editPaintSpec').value;
        const itemType = _normPaintItemType((document.getElementById('editPaintItemType') || {}).value);
        if (!name) {
            UIUtils.toast('도료명을 입력하세요.', 'warning');
            return;
        }

        await Storage.update(PAINT_STORE, id, {
            supplier,
            name,
            feature: document.getElementById('editPaintFeature').value.trim(),
            manufacturer,
            packUnit,
            purchasePrice: document.getElementById('editPaintPurchasePrice').value.trim(),
            shelfLife,
            paintType,
            paintSpec,
            itemType
        });
        UIUtils.closeModal();
        UIUtils.toast('도료 정보가 수정되었습니다.', 'success');
        if (returnToValidation) {
            openPaintValidationModal();
        } else {
            renderTabContent();
        }
    }

    function removePaint(id) {
        UIUtils.confirm('삭제하시겠습니까?', async () => {
            await Storage.remove(PAINT_STORE, id);
            UIUtils.closeModal();
            UIUtils.toast('삭제되었습니다.', 'success');
            renderTabContent();
        });
    }

    // =====================================================
    // 도료 CSV 다운로드 / 일괄 업로드
    // =====================================================
    // 열 정의 (순서 고정)
    // id는 맨 끝 열에 둔다(기존 헤더 없는 CSV의 앞쪽 열 순서를 그대로 유지하기 위함).
    // 구매처+도료명만으로 기존 항목을 매칭하면, CSV 왕복 중 이름/구매처 셀이 미세하게
    // 달라졌을 때(공백, 인코딩 등) 같은 도료를 "새 도료"로 오인해 기존 ID를 삭제하고
    // 새 ID를 발급 — 그 ID를 참조하던 모든 제품이 한꺼번에 "미등록"으로 끊긴다.
    // id 열이 있으면 그 값으로 먼저 매칭해 이 문제를 근본적으로 막는다.
    const PAINT_COLUMNS = [{
            key: 'supplier',
            label: '구매처'
        },
        {
            key: 'name',
            label: '도료명'
        },
        {
            key: 'manufacturer',
            label: '제조사'
        },
        {
            key: 'paintType',
            label: '도료종류'
        },
        {
            key: 'paintSpec',
            label: '도료사양'
        },
        {
            key: 'packUnit',
            label: '포장단위'
        },
        {
            key: 'purchasePrice',
            label: '매입단가'
        },
        {
            key: 'shelfLife',
            label: '유효기한'
        },
        {
            key: 'usage',
            label: '사용용도'
        },
        {
            key: 'itemType',
            label: '구분'
        },
        {
            key: 'id',
            label: 'ID'
        }
    ];

    function downloadPaintCSV() {
        const paints = Storage.getAll(PAINT_STORE);
        const headers = PAINT_COLUMNS.map(c => c.label);
        const rows = paints.length > 0 ?
            paints.map(p => PAINT_COLUMNS.map(c => p[c.key] || '')) : [PAINT_COLUMNS.map(() => '')]; // 데이터 없으면 빈 행 1줄

        Storage.exportToCSV(headers, rows, '도료_정보');
        UIUtils.toast('CSV 다운로드 완료 (엑셀에서 열어 편집 후 재업로드 하세요)', 'success');
    }

    // CSV/TSV 한 줄 파싱 (따옴표 처리 포함)
    function _parseCSVLine(line, sep) {
        const result = [];
        let cur = '';
        let inQuote = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"') {
                if (inQuote && line[i + 1] === '"') {
                    cur += '"';
                    i++;
                } else inQuote = !inQuote;
            } else if (ch === sep && !inQuote) {
                result.push(cur.trim());
                cur = '';
            } else {
                cur += ch;
            }
        }
        result.push(cur.trim());
        return result;
    }

    // 텍스트 → 도료 객체 배열 변환
    // 헤더가 있으면 열 이름으로 매핑, 없으면 순서(인덱스)로 처리
    function _parsePaintText(text) {
        const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim().split('\n');
        if (!lines.length) return [];

        // 구분자 자동 감지 (탭 우선 → 쉼표)
        const sep = lines[0].includes('\t') ? '\t' : ',';

        const parsed = lines.map(l => _parseCSVLine(l, sep));

        // 헤더 감지 키워드 (한글/영문 모두 지원)
        const headerKeywords = ['도료명', 'name', '구매처', 'supplier', '제조사', '매입단가', 'purchaseprice'];
        const firstRow = parsed[0].map(c => c.toLowerCase().replace(/^\uFEFF/, '')); // BOM 제거
        const isHeader = headerKeywords.some(kw => firstRow.includes(kw.toLowerCase()));

        // 한글 헤더명 → 필드 key 매핑 테이블
        const LABEL_TO_KEY = {};
        PAINT_COLUMNS.forEach(col => {
            LABEL_TO_KEY[col.label.toLowerCase()] = col.key; // 예: '매입단가' → 'purchasePrice'
            LABEL_TO_KEY[col.key.toLowerCase()] = col.key; // 예: 'purchaseprice' → 'purchasePrice'
        });
        LABEL_TO_KEY['품목구분'] = 'itemType';

        const _normPaintRow = (obj) => {
            if (obj && obj.itemType != null) obj.itemType = _normPaintItemType(obj.itemType);
            return obj;
        };

        if (isHeader) {
            // 헤더 기반 매핑: 헤더 행의 각 열 이름 → 필드 key 대응표 생성
            const colMap = firstRow.map(h => LABEL_TO_KEY[h.trim().toLowerCase()] || null);
            const dataRows = parsed.slice(1);

            return dataRows
                .filter(row => row.some(c => c !== ''))
                .map(row => {
                    const obj = {
                        id: '',
                        supplier: '',
                        name: '',
                        manufacturer: '',
                        paintType: '',
                        paintSpec: '',
                        packUnit: '',
                        purchasePrice: '',
                        shelfLife: '',
                        usage: '',
                        itemType: ''
                    };
                    colMap.forEach((key, i) => {
                        if (key && row[i] !== undefined) {
                            // 매입단가는 쉼표(천단위 구분자) 제거 후 저장
                            obj[key] = key === 'purchasePrice' ?
                                String(row[i]).replace(/,/g, '') :
                                row[i];
                        }
                    });
                    return _normPaintRow(obj);
                })
                .filter(p => p.name);
        } else {
            // 헤더 없음: 순서(인덱스) 기반 매핑 (PAINT_COLUMNS 순서)
            return parsed
                .filter(row => row.some(c => c !== ''))
                .map(row => {
                    const obj = {};
                    PAINT_COLUMNS.forEach((col, i) => {
                        const raw = row[i] || '';
                        obj[col.key] = col.key === 'purchasePrice' ? String(raw).replace(/,/g, '') : raw;
                    });
                    return _normPaintRow(obj);
                })
                .filter(p => p.name);
        }
    }

    // 미리보기 테이블 렌더링
    function _renderUploadPreview(rows) {
        const previewBox = document.getElementById('paintUploadPreview');
        const confirmBtn = document.getElementById('paintUploadConfirmBtn');
        if (!rows.length) {
            previewBox.innerHTML = '<p style="color:var(--accent-red);padding:8px;">유효한 데이터가 없습니다. 열 순서를 확인해주세요.</p>';
            confirmBtn.style.display = 'none';
            return;
        }

        const valid = rows.filter(r => r.name).length;
        previewBox.innerHTML = `
            <div style="margin-bottom:8px;font-size:0.85rem;color:var(--text-secondary);">
                총 <strong>${rows.length}건</strong> 인식됨 (도료명 유효: <strong style="color:var(--accent-green)">${valid}건</strong>)
            </div>
            <div style="overflow-x:auto;max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;">
                <table style="width:100%;border-collapse:collapse;font-size:0.8rem;">
                    <thead>
                        <tr style="background:var(--bg-secondary);position:sticky;top:0;">
                            ${PAINT_COLUMNS.map(c => `<th style="padding:6px 10px;text-align:left;white-space:nowrap;color:var(--text-secondary);">${c.label}</th>`).join('')}
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map(r => `
                            <tr style="border-top:1px solid var(--border);">
                                <td style="padding:5px 10px;">${r.supplier || '-'}</td>
                                <td style="padding:5px 10px;font-weight:600;">${r.name || '<span style="color:var(--accent-red)">없음</span>'}</td>
                                <td style="padding:5px 10px;">${r.manufacturer || '-'}</td>
                                <td style="padding:5px 10px;">${r.paintType || '-'}</td>
                                <td style="padding:5px 10px;">${r.paintSpec || '-'}</td>
                                <td style="padding:5px 10px;">${r.packUnit || '-'}</td>
                                <td style="padding:5px 10px;text-align:right;">${r.purchasePrice || '-'}</td>
                                <td style="padding:5px 10px;">${r.shelfLife || '-'}</td>
                                <td style="padding:5px 10px;">${r.usage || '-'}</td>
                                <td style="padding:5px 10px;">${r.itemType || '-'}</td>
                                <td style="padding:5px 10px;font-family:monospace;font-size:0.72rem;color:var(--text-muted);">${r.id || '-'}</td>
                            </tr>`).join('')}
                    </tbody>
                </table>
            </div>`;
        confirmBtn.style.display = '';
        window._paintUploadRows = rows;
    }

    function openPaintUploadModal() {
        window._paintUploadRows = [];
        const colGuide = PAINT_COLUMNS.map((c, i) => `<span style="background:var(--bg-primary);border-radius:4px;padding:2px 6px;">${String.fromCharCode(65 + i)}: ${c.label}</span>`).join(' ');

        UIUtils.showModal('도료 정보 일괄 업로드', `
            <div style="background:var(--bg-secondary);border-radius:8px;padding:12px 16px;margin-bottom:16px;font-size:0.825rem;line-height:1.7;">
                <div style="font-weight:600;margin-bottom:6px;">📋 열 순서 (엑셀 A~H열)</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px;">${colGuide}</div>
            </div>

            <div style="margin-bottom:4px;">
                <label class="form-label" style="margin-bottom:4px;">① CSV 파일 선택 <span style="color:var(--text-muted);font-weight:400;">(.csv)</span></label>
                <input type="file" id="paintUploadFile" accept=".csv,.tsv,.txt"
                    class="form-input" style="padding:6px;"
                    onchange="SettingsModule.handlePaintUploadFile(this)">
            </div>

            <div style="text-align:center;color:var(--text-muted);padding:8px 0;font-size:0.85rem;">— 또는 —</div>

            <div style="margin-bottom:14px;">
                <label class="form-label" style="margin-bottom:4px;">② 엑셀에서 복사 후 붙여넣기 <span style="color:var(--text-muted);font-weight:400;">(헤더 포함 가능)</span></label>
                <textarea id="paintUploadText" class="form-textarea" rows="7"
                    placeholder="엑셀에서 A~G열 범위를 선택 → Ctrl+C → 여기서 Ctrl+V"
                    style="font-family:monospace;font-size:0.8rem;resize:vertical;"
                    oninput="SettingsModule.handlePaintUploadText()"></textarea>
            </div>

            <div id="paintUploadPreview" style="margin-bottom:12px;"></div>

            <div id="paintUploadOptions" style="display:none;padding:12px 16px;background:var(--bg-secondary);border-radius:8px;border:1px solid var(--border);">
                <div style="font-weight:600;font-size:0.85rem;margin-bottom:10px;color:var(--text-primary);">📂 업로드 방식 선택</div>
                <div style="display:flex;flex-direction:column;gap:8px;">
                    <label style="display:flex;align-items:flex-start;gap:10px;cursor:pointer;padding:10px 12px;border-radius:8px;border:2px solid transparent;background:white;" id="paintUploadModeAppendLabel">
                        <input type="radio" name="paintUploadMode" value="append" id="paintUploadModeAppend" style="margin-top:3px;" checked onchange="SettingsModule.onPaintUploadModeChange()">
                        <span>
                            <span style="font-weight:600;color:var(--accent-blue);">➕ 추가</span>
                            <span style="display:block;font-size:0.78rem;color:var(--text-muted);margin-top:2px;">기존 데이터를 유지하고 파일의 모든 항목을 새로 추가합니다.</span>
                        </span>
                    </label>
                    <label style="display:flex;align-items:flex-start;gap:10px;cursor:pointer;padding:10px 12px;border-radius:8px;border:2px solid transparent;background:white;" id="paintUploadModeMergeLabel">
                        <input type="radio" name="paintUploadMode" value="merge" id="paintUploadModeMerge" style="margin-top:3px;" onchange="SettingsModule.onPaintUploadModeChange()">
                        <span>
                            <span style="font-weight:600;color:var(--accent-green);">🔄 스마트 병합 (중복 방지)</span>
                            <span style="display:block;font-size:0.78rem;color:var(--text-muted);margin-top:2px;">구매처 + 원료명이 같은 항목은 <strong>덮어씁니다</strong>. 새 항목은 추가합니다.</span>
                        </span>
                    </label>
                    <label style="display:flex;align-items:flex-start;gap:10px;cursor:pointer;padding:10px 12px;border-radius:8px;border:2px solid transparent;background:white;" id="paintUploadModeReplaceLabel">
                        <input type="radio" name="paintUploadMode" value="replace" id="paintUploadModeReplace" style="margin-top:3px;" onchange="SettingsModule.onPaintUploadModeChange()">
                        <span>
                            <span style="font-weight:600;color:var(--accent-red);">🗑️ 전체 교체</span>
                            <span style="display:block;font-size:0.78rem;color:var(--accent-red);margin-top:2px;">⚠️ 기존 도료 정보를 모두 삭제하고 파일 내용으로 교체합니다.</span>
                        </span>
                    </label>
                </div>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" id="paintUploadConfirmBtn" style="display:none;"
                onclick="SettingsModule.confirmPaintUpload()">
                <span class="material-symbols-outlined">upload</span> 업로드 확인
            </button>
        `);
    }

    function handlePaintUploadFile(input) {
        const file = input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = e => {
            const text = e.target.result;
            document.getElementById('paintUploadText').value = ''; // 텍스트 박스 초기화
            const rows = _parsePaintText(text);
            _renderUploadPreview(rows);
            document.getElementById('paintUploadOptions').style.display = rows.length ? '' : 'none';
        };
        reader.readAsText(file, 'UTF-8');
    }

    function handlePaintUploadText() {
        const text = document.getElementById('paintUploadText').value;
        if (!text.trim()) {
            document.getElementById('paintUploadPreview').innerHTML = '';
            document.getElementById('paintUploadConfirmBtn').style.display = 'none';
            document.getElementById('paintUploadOptions').style.display = 'none';
            return;
        }
        const rows = _parsePaintText(text);
        _renderUploadPreview(rows);
        document.getElementById('paintUploadOptions').style.display = rows.length ? '' : 'none';
    }

    // 업로드 모드 변경 시 선택된 라디오의 배경색 강조
    function onPaintUploadModeChange() {
        const ids = ['paintUploadModeAppend', 'paintUploadModeMerge', 'paintUploadModeReplace'];
        const colors = {
            'paintUploadModeAppend': 'var(--accent-blue)',
            'paintUploadModeMerge': 'var(--accent-green)',
            'paintUploadModeReplace': 'var(--accent-red)'
        };
        ids.forEach(id => {
            const el = document.getElementById(id);
            const label = document.getElementById(id + 'Label');
            if (!el || !label) return;
            if (el.checked) {
                label.style.borderColor = colors[id];
                label.style.background = 'var(--bg-primary)';
            } else {
                label.style.borderColor = 'transparent';
                label.style.background = 'white';
            }
        });
    }

    async function confirmPaintUpload() {
        const rows = window._paintUploadRows || [];
        if (!rows.length) {
            UIUtils.toast('업로드할 데이터가 없습니다.', 'warning');
            return;
        }

        // 선택된 업로드 모드 파악
        const modeEl = document.querySelector('input[name="paintUploadMode"]:checked');
        const mode = modeEl ? modeEl.value : 'append'; // append | merge | replace

        const ts = new Date().toISOString();
        let added = 0;
        let updated = 0;

        // 기존 도료 마스터: id 우선, 없으면 supplier+name 키로 기존 레코드를 찾는다.
        // supplier+name만 키로 쓰면, CSV 왕복 중 이름/구매처 셀이 미세하게 달라졌을 때
        // (공백, 인코딩 등) 같은 도료를 "새 도료"로 오인해 기존 ID를 삭제하고 새 ID를
        // 발급 — 그 ID를 참조하던 모든 제품이 한꺼번에 "미등록"으로 끊기는 사고가 난다.
        const existing = Storage.getAll(PAINT_STORE);
        const existingMap = {};
        const existingById = {};
        existing.forEach(item => {
            const key = `${(item.supplier || '').trim()}||${(item.name || '').trim()}`;
            existingMap[key] = item;
            if (item.id) existingById[item.id] = item;
        });

        function _paintKey(r) {
            return `${(r.supplier || '').trim()}||${(r.name || '').trim()}`;
        }

        function _findExistingMatch(row) {
            const rid = String((row && row.id) || '').trim();
            if (rid && existingById[rid]) return existingById[rid];
            return existingMap[_paintKey(row)] || null;
        }

        // 기존 ID 보존 또는 신규 ID 생성 — CSV의 id 값은 매칭에만 쓰고, 저장 값은
        // 항상 매칭된 기존 레코드의 id(또는 새로 발급한 id)를 그대로 쓴다.
        function _resolveItem(row) {
            const match = _findExistingMatch(row);
            const { id: _csvId, ...rowRest } = row || {};
            return {
                ...rowRest,
                id:        match ? match.id        : Storage.generateId(),
                createdAt: match ? match.createdAt : ts
            };
        }

        try {
            if (mode === 'replace') {
                // 전체 교체:
                //  1) 업로드 목록에 없는 기존 항목 → DELETE
                //  2) 업로드 항목 → PUT upsert (기존 ID 보존으로 참조 깨짐 방지)
                const newItems = rows.filter(r => r.name).map(_resolveItem);
                const newIdSet = new Set(newItems.map(i => i.id));

                // 새 목록에 없는 기존 항목 삭제
                let deleted = 0;
                for (const old of existing) {
                    if (!newIdSet.has(old.id)) {
                        await ApiClient.remove(PAINT_STORE, old.id);
                        deleted++;
                    }
                }

                // 각 항목을 PUT(upsert)으로 저장
                for (const item of newItems) {
                    await ApiClient.save(PAINT_STORE, item);
                    added++;
                }

                UIUtils.toast(`${added}건 업로드 완료 (${deleted}건 삭제, 기존 ID 보존)`, 'success');

            } else if (mode === 'merge') {
                // 스마트 병합: id(또는 supplier+name) 일치 시 기존 ID 유지하고 덮어쓰기, 없으면 추가
                const cacheArr = Storage.getAll(PAINT_STORE);
                for (const row of rows) {
                    if (!row.name) continue;
                    const match = _findExistingMatch(row);
                    if (match) {
                        const { id: _csvId, ...rowRest } = row;
                        const merged = { ...match, ...rowRest, id: match.id, createdAt: match.createdAt };
                        await ApiClient.save(PAINT_STORE, merged);
                        const idx = cacheArr.findIndex(c => c.id === match.id);
                        if (idx !== -1) cacheArr[idx] = merged;
                        updated++;
                    } else {
                        const newItem = _resolveItem(row);
                        await ApiClient.save(PAINT_STORE, newItem);
                        cacheArr.push(newItem);
                        added++;
                    }
                }
                UIUtils.toast(`업로드 완료 — 신규: ${added}건, 덮어쓰기: ${updated}건`, 'success');

            } else {
                // 추가(append): 동일 id 또는 supplier+name이 이미 있으면 건너뜀 (중복 방지)
                const cacheArr = Storage.getAll(PAINT_STORE);
                let skipped = 0;
                for (const row of rows) {
                    if (!row.name) continue;
                    if (_findExistingMatch(row)) { skipped++; continue; }
                    const newItem = _resolveItem(row);
                    await ApiClient.save(PAINT_STORE, newItem);
                    cacheArr.push(newItem);
                    existingMap[_paintKey(newItem)] = newItem; // 같은 배치 내 중복 방지
                    existingById[newItem.id] = newItem;
                    added++;
                }
                const msg = skipped > 0 ? `${added}건 추가, ${skipped}건 중복 건너뜀` : `${added}건 추가 완료`;
                UIUtils.toast(msg, 'success');
            }

            // DB 최신 상태로 캐시 재동기화
            await Storage.refresh(PAINT_STORE);

            UIUtils.closeModal();
            renderTabContent();
        } catch (e) {
            console.error('도료 업로드 실패:', e);
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    // =====================================================
    // 백업/복원 탭
    // =====================================================
    function renderBackupTab(el) {
        el.innerHTML = `

            <!-- ── 저장 영역 안내 배너 ─────────────────────────────── -->
            <div style="margin-bottom:20px;padding:16px 20px;border-radius:12px;
                        background:linear-gradient(135deg,#1e3a5f 0%,#1e40af 100%);color:#fff;">
                <div style="font-size:1rem;font-weight:700;margin-bottom:10px;display:flex;align-items:center;gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:22px;">storage</span>
                    MES 데이터 보호 구조
                </div>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;font-size:.82rem;">
                    <div style="background:rgba(255,255,255,0.12);border-radius:8px;padding:12px;">
                        <div style="font-weight:700;margin-bottom:4px;display:flex;align-items:center;gap:6px;">
                            <span class="material-symbols-outlined" style="font-size:16px;">computer</span>
                            MES 서버 DB
                        </div>
                        <div style="color:rgba(255,255,255,0.8);line-height:1.55;">
                            운영 데이터의 <b>1차 저장소</b><br>
                            웹서버 로컬 MariaDB에 저장<br>
                            여러 PC가 같은 데이터를 사용
                        </div>
                    </div>
                    <div style="background:rgba(255,255,255,0.12);border-radius:8px;padding:12px;">
                        <div style="font-weight:700;margin-bottom:4px;display:flex;align-items:center;gap:6px;">
                            <span class="material-symbols-outlined" style="font-size:16px;">memory</span>
                            브라우저 메모리 캐시
                        </div>
                        <div style="color:rgba(255,255,255,0.8);line-height:1.55;">
                            API에서 받은 데이터의 <b>세션 캐시</b><br>
                            서버 연결 없이는 앱 시작 불가<br>
                            새로고침 시 MariaDB에서 다시 로드
                        </div>
                    </div>
                    <div style="background:rgba(255,255,255,0.12);border-radius:8px;padding:12px;">
                        <div style="font-weight:700;margin-bottom:4px;display:flex;align-items:center;gap:6px;">
                            <span class="material-symbols-outlined" style="font-size:16px;">hard_drive</span>
                            서버 자동 백업
                        </div>
                        <div style="color:rgba(255,255,255,0.8);line-height:1.55;">
                            서버 DB를 <b>JSON 파일</b>로 저장<br>
                            로컬 백업 폴더에 주기 보관<br>
                            DB 손상·실수 삭제 시 복구
                        </div>
                    </div>
                    <div style="background:rgba(255,255,255,0.12);border-radius:8px;padding:12px;">
                        <div style="font-weight:700;margin-bottom:4px;display:flex;align-items:center;gap:6px;">
                            <span class="material-symbols-outlined" style="font-size:16px;">folder_zip</span>
                            NAS / 수동 백업
                        </div>
                        <div style="color:rgba(255,255,255,0.8);line-height:1.55;">
                            NAS는 <b>서버 장애 대비 복사본</b><br>
                            로컬 PC JSON은 임시 반출용<br>
                            새 서버 구축·자료 이관에 사용
                        </div>
                    </div>
                </div>
            </div>

            <!-- ── 데이터 백업 (수동 JSON 내보내기) ──────────────────── -->
            <div class="card" style="margin-bottom:20px;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">cloud_download</span> 수동 파일 백업 <span style="font-size:.72rem;font-weight:400;color:var(--text-muted);margin-left:6px;">현재 화면 데이터 → PC 다운로드 JSON</span></h4>
                </div>
                <div class="card-body" style="display:flex;flex-direction:column;gap:14px;">

                    <!-- 백업 대상 설명 -->
                    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;">
                        <div style="padding:10px 12px;border-radius:8px;background:#f0fdf4;border:1px solid #86efac;">
                            <div style="font-size:.75rem;font-weight:700;color:#166534;margin-bottom:6px;">✅ 백업 대상</div>
                            <div style="font-size:.78rem;color:#166534;line-height:1.65;">
                                현재 브라우저에 동기화된 MES 데이터<br>
                                제품·자재·도료 마스터<br>
                                생산계획, 공정일지, 검사기록<br>
                                재고, 출하, 품질, 설비, JIG 기록<br>
                                서버와 동기화된 최신 상태에서 실행 권장
                            </div>
                        </div>
                        <div style="padding:10px 12px;border-radius:8px;background:#fff7ed;border:1px solid #fdba74;">
                            <div style="font-size:.75rem;font-weight:700;color:#9a3412;margin-bottom:6px;">💡 언제 사용하나요?</div>
                            <div style="font-size:.78rem;color:#9a3412;line-height:1.65;">
                                • 서버 자동 백업 외에 파일을 따로 보관할 때<br>
                                • 작업 전후 수동 스냅샷이 필요할 때<br>
                                • 다른 PC나 테스트 환경으로 자료를 옮길 때<br>
                                • 서버 연결이 불안정해 임시 스냅샷이 필요할 때<br>
                                • 정식 장애 대비는 서버/NAS 백업 사용
                            </div>
                        </div>
                        <div style="padding:10px 12px;border-radius:8px;background:#eff6ff;border:1px solid #93c5fd;">
                            <div style="font-size:.75rem;font-weight:700;color:#1e3a8a;margin-bottom:6px;">📁 저장 위치</div>
                            <div style="font-size:.78rem;color:#1e3a8a;line-height:1.65;">
                                사용자 PC 다운로드 폴더<br>
                                <code style="background:#dbeafe;padding:1px 4px;border-radius:3px;">mes-backup-YYYYMMDD.json</code><br><br>
                                USB·외장하드·보안 공유 폴더 등에<br>
                                임시 보관 가능
                            </div>
                        </div>
                    </div>

                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <button class="btn btn-primary" onclick="SettingsModule.backupAll()">
                            <span class="material-symbols-outlined">download</span> 수동 백업 파일 다운로드
                        </button>
                        <span style="font-size:.78rem;color:var(--text-muted);">현재 브라우저가 가진 데이터를 하나의 JSON 파일로 내려받습니다.</span>
                    </div>
                </div>
            </div>

            <!-- ── 데이터 복원 (로컬 JSON 가져오기) ──────────────────── -->
            <div class="card" style="margin-bottom:20px;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">cloud_upload</span> 수동 파일 복원 <span style="font-size:.72rem;font-weight:400;color:var(--text-muted);margin-left:6px;">PC JSON 파일 → 브라우저 캐시</span></h4>
                </div>
                <div class="card-body" style="display:flex;flex-direction:column;gap:14px;">

                    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;">
                        <div style="padding:10px 12px;border-radius:8px;background:#fef2f2;border:1px solid #fca5a5;">
                            <div style="font-size:.75rem;font-weight:700;color:#991b1b;margin-bottom:6px;">⚠️ 주의사항</div>
                            <div style="font-size:.78rem;color:#991b1b;line-height:1.65;">
                                이 복원은 <b>메모리 캐시</b>를 파일 내용으로 교체하고 MariaDB에 반영합니다.<br>
                                서버 운영 DB 복구는 위 <b>서버 자동 백업</b>의 복원을 사용하세요.<br>
                                실행 전 현재 서버 상태와 백업 시점을 확인하세요.
                            </div>
                        </div>
                        <div style="padding:10px 12px;border-radius:8px;background:#fff7ed;border:1px solid #fdba74;">
                            <div style="font-size:.75rem;font-weight:700;color:#9a3412;margin-bottom:6px;">💡 언제 사용하나요?</div>
                            <div style="font-size:.78rem;color:#9a3412;line-height:1.65;">
                                • JSON 스냅샷을 MariaDB에 업로드할 때<br>
                                • 다른 PC에서 내려받은 자료를 서버에 반영할 때<br>
                                • 운영 DB 복구 목적이면 서버/NAS 복원 사용
                            </div>
                        </div>
                    </div>

                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <input type="file" id="restoreFileInput" accept=".json" style="display:none;"
                            onchange="SettingsModule.restoreFromFile(this)">
                        <button class="btn btn-secondary" onclick="document.getElementById('restoreFileInput').click()">
                            <span class="material-symbols-outlined">upload</span> 수동 백업 파일 선택
                        </button>
                        <span style="font-size:.78rem;color:var(--text-muted);">
                            <code style="background:var(--bg-secondary);padding:1px 5px;border-radius:3px;">mes-backup-*.json</code> 파일만 인식됩니다.
                        </span>
                    </div>
                </div>
            </div>

            <!-- ── 데이터 현황 ─────────────────────────────────────────── -->
            <div class="card">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">analytics</span> 현재 화면 데이터 현황 <span style="font-size:.72rem;font-weight:400;color:var(--text-muted);margin-left:6px;">브라우저 캐시 기준</span></h4>
                </div>
                <div class="card-body" id="dataStatusInfo"></div>
            </div>
        `;

        renderDataStatus();
        if (typeof SettingsBackupExtension !== 'undefined' && SettingsBackupExtension.renderPanel) {
            setTimeout(() => SettingsBackupExtension.renderPanel(), 0);
        }
    }

    function renderDataStatus() {
        const stores = Object.entries(DB.STORES).filter(([k, v]) => v !== 'config');
        const el = document.getElementById('dataStatusInfo');

        const storeLabels = {
            PRODUCTS: '제품 마스터',
            DEFECT_TYPES: '불량 유형',
            PRODUCTION_PLANS: '생산 계획',
            INJECTION_INSPECTIONS: '사출 수입검사',
            INJECTION_INVENTORY: '사출 재고',
            PAINTING_INCOMING: '도장 입고',
            PAINTING_WORK: '도장 작업일지',
            PAINT_MATERIALS: '도료 정보',
            PAINT_INVENTORY: '도료 재고 관리',
            PAINTING_INSPECTIONS: '도장 검사',
            PAINTING_OUTGOING: '도장 출고',
            SHIPPING_STANDBY: '출하 대기',
            SHIPPING_INSPECTIONS: '출하 검사',
            PRODUCT_INVENTORY: '제품 재고',
            PRODUCT_OUTGOING: '제품 출고'
        };

        el.innerHTML = `
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px;">
                ${stores.map(([key, storeName]) => {
            const count = Storage.getAll(storeName).length;
            return `
                        <div style="padding:12px;background:var(--bg-primary);border-radius:6px;border:1px solid var(--border-color);">
                            <div style="font-size:0.8rem;color:var(--text-muted);">${storeLabels[key] || key}</div>
                            <div style="font-size:1.3rem;font-weight:700;margin-top:4px;">${count}건</div>
                        </div>
                    `;
        }).join('')}
            </div>
        `;
    }

    async function backupAll() {
        const backup = {};
        const stores = Object.entries(DB.STORES).filter(([k, v]) => v !== 'config');
        // 사진 스토어는 평소 사진 없이(lite) 캐시되므로 백업 전에 사진까지 받는다.
        if (Storage.ensurePhotos) {
            await Storage.ensurePhotos(stores.map(([k, v]) => v));
        }
        const missingPhotos = stores.some(([k, v]) => (Storage.getAll(v) || []).some(r => r && r._photosOmitted));
        if (missingPhotos) {
            UIUtils.toast('사진 데이터를 받지 못해 백업을 중단했습니다. 잠시 후 다시 시도하세요.', 'error');
            return;
        }
        stores.forEach(([key, storeName]) => {
            backup[storeName] = Storage.getAll(storeName);
        });

        backup._meta = {
            exportDate: new Date().toISOString(),
            version: '2.0',
            system: '생산 공정 관리 시스템 (MES)'
        };

        Storage.exportJSON(backup, 'MES_전체백업');
        UIUtils.toast('전체 백업이 완료되었습니다.', 'success');
    }

    function restoreFromFile(input) {
        const file = input.files[0];
        if (!file) return;

        UIUtils.confirm('⚠️ 현재 모든 데이터가 삭제되고 백업 파일로 대체됩니다. 복원하시겠습니까?', () => {
            const reader = new FileReader();
            reader.onload = async (e) => {
                try {
                    const data = JSON.parse(e.target.result);

                    // 각 스토어 복원
                    const stores = Object.entries(DB.STORES).filter(([k, v]) => v !== 'config');
                    for (const [key, storeName] of stores) {
                        if (data[storeName] && Array.isArray(data[storeName])) {
                            if (storeName === DEFECTS_STORE) {
                                await _mutateDefectTypes(() => Storage.saveAll(storeName, data[storeName]));
                            } else {
                                await Storage.saveAll(storeName, data[storeName]);
                            }
                        }
                    }

                    // 캐시 재로드
                    await Storage.refresh();

                    UIUtils.toast('데이터 복원이 완료되었습니다!', 'success');
                    renderTabContent();
                } catch (error) {
                    UIUtils.toast('복원 실패: 올바른 백업 파일이 아닙니다.', 'error');
                    console.error('복원 오류:', error);
                }
            };
            reader.readAsText(file);
        });
    }

    // =====================================================
    // =====================================================
    // 사출 LOT 번호 형식 검증 / 수정
    // =====================================================

    /** LOT 번호 유효성 검사 — YYMMDD 6자리 숫자, 실제 존재하는 날짜.
     *  단, 'RST' 접두 코드(예: RST260710010)는 사출 LOT 표기 형식과 무관한 별도 용도의
     *  코드라 형식 오류로 취급하지 않는다(사용자 확인). */
    function _isValidLot(v) {
        if (!v) return false;
        const s = String(v).trim();
        if (/^RST\d+$/i.test(s)) return true;
        if (!/^\d{6}$/.test(s)) return false;
        const yy = parseInt(s.slice(0, 2), 10);
        const mm = parseInt(s.slice(2, 4), 10);
        const dd = parseInt(s.slice(4, 6), 10);
        const fy = yy >= 50 ? 1900 + yy : 2000 + yy;
        const d  = new Date(fy, mm - 1, dd);
        return d.getFullYear() === fy && d.getMonth() === mm - 1 && d.getDate() === dd;
    }

    /**
     * 잘못된 LOT 번호를 수정 시도.
     * 우선순위: ① 입고일 기반 파생(YYMMDD) → ② 자릿수 보충 → ③ 불가
     *
     * 5자리 예시: lotNo='26010', date='2026-04-09 18:28'
     *   → 입고일 파생 '260409' 우선 (자릿수 보충 '260101'은 기존 LOT와 충돌 가능)
     *
     * @param {string} lotNo  원본 LOT
     * @param {string} dateStr 입고일 (YYYY-MM-DD 또는 YYYY-MM-DD HH:MM)
     * @returns {string|null}  수정된 LOT (실패 시 null)
     */
    function _fixLot(lotNo, dateStr) {
        if (_isValidLot(lotNo)) return lotNo; // 이미 유효

        const digits = String(lotNo || '').replace(/\D/g, '');

        // ① 입고일 기반 파생 — 모든 케이스에서 최우선 시도
        //   (자릿수 보충은 기존 LOT와 충돌할 수 있어 차선책으로 사용)
        const derived = _lotFromDate(dateStr);
        if (derived) return derived;

        // ② 자릿수 보충 (입고일 파생 불가 시 폴백)

        // 6자리지만 날짜 오류 → 입고일도 없으면 수정 불가
        if (digits.length === 6) {
            return null;
        }

        // 5자리 → 마지막 자리 보충 시도
        if (digits.length === 5) {
            // 앞 4자리(YYMM)가 유효하면 01일 사용
            const withDay = digits + '01';
            if (_isValidLot(withDay)) return withDay;
            // DD=10, 20, 30 시도
            for (const dd of ['10', '20', '30']) {
                const c = digits.slice(0, 4) + dd;
                if (_isValidLot(c)) return c;
            }
            return null;
        }

        // 3) 4자리 이하 → 입고일로 파생
        if (digits.length <= 4) {
            const derived = _lotFromDate(dateStr);
            if (derived) return derived;
            return null;
        }

        // 4) 7자리 이상 → 앞 6자리 잘라서 시도
        if (digits.length > 6) {
            const c = digits.slice(0, 6);
            if (_isValidLot(c)) return c;
            // 뒤에서 6자리
            const c2 = digits.slice(digits.length - 6);
            if (_isValidLot(c2)) return c2;
            const derived = _lotFromDate(dateStr);
            if (derived) return derived;
            return null;
        }

        return null;
    }

    /** 날짜 문자열(YYYY-MM-DD…)에서 YYMMDD 파생 */
    function _lotFromDate(dateStr) {
        if (!dateStr) return null;
        const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (!m) return null;
        const yy = m[1].slice(2);
        const candidate = yy + m[2] + m[3];
        return _isValidLot(candidate) ? candidate : null;
    }

    /** LOT 오류 이유 설명 */
    function _lotErrorReason(v) {
        if (!v || String(v).trim() === '') return '빈 값';
        const s = String(v).trim();
        if (!/^\d+$/.test(s)) return `비숫자 포함 (${s.replace(/\d/g, '').split('').slice(0,3).join('')}…)`;
        if (s.length !== 6)   return `자릿수 오류 (${s.length}자리)`;
        const mm = parseInt(s.slice(2,4), 10);
        const dd = parseInt(s.slice(4,6), 10);
        if (mm < 1 || mm > 12) return `월 오류 (MM=${mm})`;
        if (dd < 1 || dd > 31) return `일 오류 (DD=${dd})`;
        return `날짜 불일치 (MM=${mm}, DD=${dd})`;
    }

    /** lots[] 한 항목의 수량(쉼표·문자 방어). 유령 오류 판별에만 쓴다. */
    function _lotQty(lot) {
        const n = parseFloat(String(lot && lot.qty != null ? lot.qty : '').replace(/,/g, ''));
        return isNaN(n) ? 0 : n;
    }

    /**
     * LOT 형식 검사 제외 — 미차감 반영/리셋 등 LOT 번호가 의도적으로 없는 보정 원장.
     * 이런 기록을 오류로 잡으면 대시보드 "사출 LOT 형식 오류"가 처리 직후 새로 생긴다.
     */
    function _isInjLotFormatExempt(item) {
        if (!item) return false;
        if (item.unmatchedAction === 'clear' || item.unmatchedAction === 'absorb') return true;
        const src = String(item.source || '');
        if (/미차감\s*(반영|리셋)/.test(src)) return true;
        if (item.type === '보정' && /미차감/.test(src)) return true;
        return false;
    }

    /** lots[]에 수량>0 LOT이 있으면 그게 재고 진실. 최상위 lotNo는 대표값(MULTI 등)이라 따로 검사하지 않는다. */
    function _hasLiveLotEntries(item) {
        return Array.isArray(item && item.lots) && item.lots.some(function(lot) {
            return _lotQty(lot) > 0;
        });
    }

    /**
     * 사출 LOT 형식 오류 스캔 — DOM에 손대지 않는 순수 함수.
     * scanInjLotNumbers(설정 화면)와 대시보드 알림 카드가 같은 스캔 로직을 공유하도록 분리했다.
     *
     * 소진되어(qty ≤ 0) 창고 목록에 나타나지 않는 lots[] 잔재는 검사하지 않는다.
     * 창고는 InvCalc.entries() 규칙(qty>0 인 LOT만 진실)으로 재고를 계산하므로,
     * qty 0 짜리 빈 LOT을 오류로 잡으면 "바로가기 해도 창고에 그 오류가 없는" 유령이 된다.
     *
     * 현재고 확정이 LOT이 여러 개일 때 대표 lotNo를 'MULTI'로 남기던 건도 같은 유령이다.
     * lots[]가 있으면 최상위 lotNo는 검사하지 않는다.
     */
    /** carModel||partName||color 그룹키 (사출 창고 재고 계산 단위와 동일) */
    function _injGroupKey(it) {
        return `${it.carModel || ''}||${(it.partName || '').trim()}||${(it.color || '').trim()}`;
    }

    /**
     * 그룹(차종+품명+컬러)별로 InvCalc를 돌려, "LOT번호 값(빈 값 포함) → 현재 남은 수량"을 구한다.
     * 오래된 낱건 원장(item.lotNo 만 있고 lots[] 없음)은 그 자체로는 잔량을 모른다 —
     * 이후 출고로 이미 다 빠졌으면(잔량 0) 지금 그 LOT을 고쳐도 창고 화면엔 아무 영향이 없는
     * 유령 오류이므로, 그룹 전체의 실물 잔량을 계산해 대조해야 한다.
     */
    function _injLiveLotQtyMap() {
        const invenItems = Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [];
        const byGroup = {};
        invenItems.forEach(it => {
            const k = _injGroupKey(it);
            (byGroup[k] = byGroup[k] || []).push(it);
        });
        const map = {};
        Object.keys(byGroup).forEach(k => {
            const bal = InvCalc.lotBalances(byGroup[k]);
            (bal.lots || []).forEach(l => {
                map[k + '||' + l.lotNo] = Number(l.qty) || 0;
            });
        });
        return map;
    }

    function scanInjLotErrorsData() {
        const invenItems = Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [];
        const inspItems  = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];
        const liveLotQtyMap = _injLiveLotQtyMap();

        const errors = [];

        invenItems.forEach(item => {
            if (_isInjLotFormatExempt(item)) return;
            const liveLots = _hasLiveLotEntries(item);
            if (!liveLots && (!item.lotNo || !_isValidLot(item.lotNo))) {
                // 이 LOT값(빈 값 포함)의 그룹 내 현재 잔량이 0이면 이미 소진된 유령 오류 — 스킵
                const lotKey = String(item.lotNo || '').trim() || '무표기';
                const remaining = liveLotQtyMap[_injGroupKey(item) + '||' + lotKey] || 0;
                if (remaining > 0) {
                    const fixed = _fixLot(item.lotNo, item.date);
                    errors.push({
                        src: '재고',
                        id: item.id,
                        partName: item.partName || '-',
                        color: item.color || '-',
                        date: item.date || '-',
                        original: item.lotNo || '(없음)',
                        reason: _lotErrorReason(item.lotNo),
                        suggested: fixed || '수정 불가'
                    });
                }
            }
            // lots 배열 안 LOT도 검사 (소진된 잔재 qty≤0 은 창고에 안 보이므로 제외)
            if (item.lots && Array.isArray(item.lots)) {
                item.lots.forEach((lot, idx) => {
                    if (_lotQty(lot) <= 0) return;
                    if (!lot.lotNo || !_isValidLot(lot.lotNo)) {
                        const fixed = _fixLot(lot.lotNo, item.date);
                        errors.push({
                            src: `재고(lots[${idx}])`,
                            id: item.id,
                            partName: item.partName || '-',
                            color: item.color || '-',
                            date: item.date || '-',
                            original: lot.lotNo || '(없음)',
                            reason: _lotErrorReason(lot.lotNo),
                            suggested: fixed || '수정 불가'
                        });
                    }
                });
            }
        });

        inspItems.forEach(item => {
            const liveLots = _hasLiveLotEntries(item);
            if (!liveLots && (!item.lotNo || !_isValidLot(item.lotNo))) {
                const fixed = _fixLot(item.lotNo, item.date);
                errors.push({
                    src: '수입검사',
                    id: item.id,
                    partName: item.partName || '-',
                    color: item.color || '-',
                    date: item.date || '-',
                    original: item.lotNo || '(없음)',
                    reason: _lotErrorReason(item.lotNo),
                    suggested: fixed || '수정 불가'
                });
            }
            if (item.lots && Array.isArray(item.lots)) {
                item.lots.forEach((lot, idx) => {
                    if (_lotQty(lot) <= 0) return;
                    if (!lot.lotNo || !_isValidLot(lot.lotNo)) {
                        const fixed = _fixLot(lot.lotNo, item.date);
                        errors.push({
                            src: `수입검사(lots[${idx}])`,
                            id: item.id,
                            partName: item.partName || '-',
                            color: item.color || '-',
                            date: item.date || '-',
                            original: lot.lotNo || '(없음)',
                            reason: _lotErrorReason(lot.lotNo),
                            suggested: fixed || '수정 불가'
                        });
                    }
                });
            }
        });

        return errors;
    }

    /**
     * 스캔 전용 — 수정하지 않고 오류 목록만 반환
     */
    async function scanInjLotNumbers() {
        const resultEl = document.getElementById('lotRepairResult');
        if (resultEl) resultEl.innerHTML = '<span style="color:var(--text-muted);">스캔 중...</span>';
        _renderLotScanResult(scanInjLotErrorsData(), false);
    }

    /**
     * 검증 + 자동 수정 실행
     */
    async function repairInjLotNumbers() {
        const resultEl = document.getElementById('lotRepairResult');
        if (resultEl) resultEl.innerHTML = '<span style="color:var(--text-muted);">검증 중...</span>';

        const invenItems = Storage.getAll(DB.STORES.INJECTION_INVENTORY) || [];
        const inspItems  = Storage.getAll(DB.STORES.INJECTION_INSPECTIONS) || [];

        const fixed   = [];  // 수정된 항목
        const unfixed = [];  // 수정 불가 항목

        // ── 사출 재고 ──
        for (const item of invenItems) {
            if (_isInjLotFormatExempt(item)) continue;
            let changed = false;
            const original = { lotNo: item.lotNo, lots: item.lots ? item.lots.map(l => ({...l})) : [] };

            // 최상위 lotNo — lots[]에 실LOT이 있으면 대표값(MULTI 등)이므로 고치지 않는다
            if (!_hasLiveLotEntries(item) && !_isValidLot(item.lotNo)) {
                const f = _fixLot(item.lotNo, item.date);
                if (f) {
                    const prev = item.lotNo;
                    item.lotNo = f;
                    fixed.push({ src:'재고', id:item.id, partName:item.partName||'-', color:item.color||'-', date:item.date||'-', original: prev||'(없음)', fixed: f });
                    changed = true;
                } else {
                    unfixed.push({ src:'재고', id:item.id, partName:item.partName||'-', color:item.color||'-', date:item.date||'-', original: item.lotNo||'(없음)', reason: _lotErrorReason(item.lotNo) });
                }
            }

            // lots[] 배열 (소진된 잔재 qty≤0 은 창고에 안 보이므로 스캔과 동일하게 건너뜀)
            if (item.lots && Array.isArray(item.lots)) {
                item.lots.forEach((lot, idx) => {
                    if (_lotQty(lot) <= 0) return;
                    if (!_isValidLot(lot.lotNo)) {
                        const f = _fixLot(lot.lotNo, item.date);
                        if (f) {
                            const prev = lot.lotNo;
                            lot.lotNo = f;
                            fixed.push({ src:`재고(lots[${idx}])`, id:item.id, partName:item.partName||'-', color:item.color||'-', date:item.date||'-', original: prev||'(없음)', fixed: f });
                            changed = true;
                        } else {
                            unfixed.push({ src:`재고(lots[${idx}])`, id:item.id, partName:item.partName||'-', color:item.color||'-', date:item.date||'-', original: lot.lotNo||'(없음)', reason: _lotErrorReason(lot.lotNo) });
                        }
                    }
                });
            }

            if (changed) {
                await Storage.update(DB.STORES.INJECTION_INVENTORY, item.id, item);
            }
        }

        // ── 사출 수입검사 ──
        for (const item of inspItems) {
            let changed = false;

            if (!_hasLiveLotEntries(item) && !_isValidLot(item.lotNo)) {
                const f = _fixLot(item.lotNo, item.date);
                if (f) {
                    const prev = item.lotNo;
                    item.lotNo = f;
                    fixed.push({ src:'수입검사', id:item.id, partName:item.partName||'-', color:item.color||'-', date:item.date||'-', original: prev||'(없음)', fixed: f });
                    changed = true;
                } else {
                    unfixed.push({ src:'수입검사', id:item.id, partName:item.partName||'-', color:item.color||'-', date:item.date||'-', original: item.lotNo||'(없음)', reason: _lotErrorReason(item.lotNo) });
                }
            }

            if (item.lots && Array.isArray(item.lots)) {
                item.lots.forEach((lot, idx) => {
                    if (_lotQty(lot) <= 0) return;
                    if (!_isValidLot(lot.lotNo)) {
                        const f = _fixLot(lot.lotNo, item.date);
                        if (f) {
                            const prev = lot.lotNo;
                            lot.lotNo = f;
                            fixed.push({ src:`수입검사(lots[${idx}])`, id:item.id, partName:item.partName||'-', color:item.color||'-', date:item.date||'-', original: prev||'(없음)', fixed: f });
                            changed = true;
                        } else {
                            unfixed.push({ src:`수입검사(lots[${idx}])`, id:item.id, partName:item.partName||'-', color:item.color||'-', date:item.date||'-', original: lot.lotNo||'(없음)', reason: _lotErrorReason(lot.lotNo) });
                        }
                    }
                });
            }

            if (changed) {
                await Storage.update(DB.STORES.INJECTION_INSPECTIONS, item.id, item);
            }
        }

        _renderLotRepairResult(fixed, unfixed);
    }

    /** 스캔 결과 렌더링 (수정 없음) */
    function _renderLotScanResult(errors, didRepair) {
        const resultEl = document.getElementById('lotRepairResult');
        if (!resultEl) return;

        if (errors.length === 0) {
            resultEl.innerHTML = `
                <div style="padding:10px 14px; background:rgba(16,185,129,0.1); border:1px solid rgba(16,185,129,0.3);
                    border-radius:8px; color:var(--accent-green,#10b981); font-size:0.875rem;">
                    ✅ 형식 오류 LOT 없음 — 모든 LOT 번호가 유효합니다.
                </div>`;
            return;
        }

        const rows = errors.map(e => `
            <tr>
                <td style="font-size:0.78rem;">${e.src}</td>
                <td><strong>${e.partName}</strong></td>
                <td style="color:var(--text-muted);">${e.color}</td>
                <td style="white-space:nowrap;">${e.date}</td>
                <td style="font-family:monospace;color:var(--accent-red);">${e.original}</td>
                <td style="font-size:0.78rem;color:var(--text-muted);">${e.reason}</td>
                <td style="font-family:monospace;color:var(--accent-blue);">${e.suggested}</td>
            </tr>`).join('');

        resultEl.innerHTML = `
            <div style="margin-bottom:8px; font-size:0.875rem; font-weight:600; color:var(--accent-orange,#f59e0b);">
                ⚠️ 형식 오류 LOT ${errors.length}건 발견
            </div>
            <div style="overflow-x:auto;">
                <table class="data-table" style="font-size:0.8rem;">
                    <thead><tr>
                        <th>구분</th><th>품명</th><th>컬러</th><th>입고일</th>
                        <th>원본 LOT</th><th>오류 내용</th><th>수정 제안</th>
                    </tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
            <p style="margin-top:8px; font-size:0.8rem; color:var(--text-muted);">
                위 목록을 확인한 후 <strong>검증 + 자동 수정</strong> 버튼을 눌러 일괄 적용하세요.
            </p>`;
    }

    /** 수정 결과 렌더링 */
    function _renderLotRepairResult(fixed, unfixed) {
        const resultEl = document.getElementById('lotRepairResult');
        if (!resultEl) return;

        let html = '';

        if (fixed.length === 0 && unfixed.length === 0) {
            html = `<div style="padding:10px 14px; background:rgba(16,185,129,0.1); border:1px solid rgba(16,185,129,0.3);
                border-radius:8px; color:var(--accent-green,#10b981); font-size:0.875rem;">
                ✅ 형식 오류 LOT 없음 — 수정할 항목이 없습니다.</div>`;
            resultEl.innerHTML = html;
            return;
        }

        if (fixed.length > 0) {
            const rows = fixed.map(e => `
                <tr>
                    <td style="font-size:0.78rem;">${e.src}</td>
                    <td><strong>${e.partName}</strong></td>
                    <td style="color:var(--text-muted);">${e.color}</td>
                    <td style="white-space:nowrap;">${e.date}</td>
                    <td style="font-family:monospace; text-decoration:line-through; color:var(--accent-red);">${e.original}</td>
                    <td style="font-family:monospace; color:var(--accent-green); font-weight:700;">→ ${e.fixed}</td>
                </tr>`).join('');
            html += `
                <div style="margin-bottom:6px; font-size:0.875rem; font-weight:600; color:var(--accent-green,#10b981);">
                    ✅ 자동 수정 완료: ${fixed.length}건
                </div>
                <div style="overflow-x:auto; margin-bottom:16px;">
                    <table class="data-table" style="font-size:0.8rem;">
                        <thead><tr><th>구분</th><th>품명</th><th>컬러</th><th>입고일</th><th>원본 LOT</th><th>수정 LOT</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>`;
        }

        if (unfixed.length > 0) {
            const rows = unfixed.map(e => `
                <tr>
                    <td style="font-size:0.78rem;">${e.src}</td>
                    <td><strong>${e.partName}</strong></td>
                    <td style="color:var(--text-muted);">${e.color}</td>
                    <td style="white-space:nowrap;">${e.date}</td>
                    <td style="font-family:monospace; color:var(--accent-red);">${e.original}</td>
                    <td style="font-size:0.78rem; color:var(--text-muted);">${e.reason}</td>
                </tr>`).join('');
            html += `
                <div style="margin-bottom:6px; font-size:0.875rem; font-weight:600; color:var(--accent-orange,#f59e0b);">
                    ⚠️ 수정 불가 (수동 확인 필요): ${unfixed.length}건
                </div>
                <div style="overflow-x:auto;">
                    <table class="data-table" style="font-size:0.8rem;">
                        <thead><tr><th>구분</th><th>품명</th><th>컬러</th><th>입고일</th><th>원본 LOT</th><th>오류 내용</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>`;
        }

        resultEl.innerHTML = html;
        UIUtils.toast(`LOT 수정 완료 (성공 ${fixed.length}건 / 불가 ${unfixed.length}건)`,
            unfixed.length > 0 ? 'warning' : 'success');
    }

    // 시스템 탭
    // =====================================================
    function _fmtBytes(b) {
        if (!b && b !== 0) return '-';
        const gb = b / (1024 ** 3);
        if (gb >= 1) return gb.toFixed(1) + ' GB';
        const mb = b / (1024 ** 2);
        return mb.toFixed(0) + ' MB';
    }
    function _fmtUptime(sec) {
        if (!sec && sec !== 0) return '-';
        const d = Math.floor(sec / 86400);
        const h = Math.floor((sec % 86400) / 3600);
        const m = Math.floor((sec % 3600) / 60);
        return (d ? `${d}일 ` : '') + (h ? `${h}시간 ` : '') + `${m}분`;
    }
    function _statusDot(ok) {
        return ok
            ? `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#22c55e;margin-right:6px;flex-shrink:0;"></span>`
            : `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#ef4444;margin-right:6px;flex-shrink:0;"></span>`;
    }
    function _gauge(pct, color) {
        const p = Math.min(100, Math.max(0, pct || 0));
        const c = color || (p > 85 ? '#ef4444' : p > 65 ? '#f59e0b' : '#22c55e');
        return `
            <div style="display:flex;align-items:center;gap:8px;margin-top:4px;">
                <div style="flex:1;height:7px;background:var(--bg-secondary);border-radius:999px;overflow:hidden;">
                    <div style="height:100%;width:${p}%;background:${c};border-radius:999px;transition:width 0.4s;"></div>
                </div>
                <span style="font-size:0.75rem;font-weight:700;color:${c};min-width:38px;text-align:right;">${p.toFixed(1)}%</span>
            </div>`;
    }
    function _sysCard(icon, title, content) {
        return `
            <div class="card" style="flex:1;min-width:240px;">
                <div class="card-header" style="padding:12px 16px;">
                    <h4 style="font-size:0.88rem;font-weight:700;display:flex;align-items:center;gap:6px;margin:0;">
                        <span class="material-symbols-outlined" style="font-size:18px;color:var(--accent-blue);">${icon}</span>
                        ${title}
                    </h4>
                </div>
                <div class="card-body" style="padding:12px 16px;">${content}</div>
            </div>`;
    }
    function _row(label, value) {
        return `<div style="display:flex;justify-content:space-between;align-items:center;
                            padding:4px 0;border-bottom:1px solid var(--border-color);font-size:0.82rem;">
                    <span style="color:var(--text-muted);">${label}</span>
                    <span style="font-weight:600;">${value}</span>
                </div>`;
    }

    let _docDesignEditorId = '';
    let _docDesignSelectedElementId = '';
    let _docReferenceDragState = null;
    let _docElementDragState = null;
    let _docPdfJsPromise = null;

    function _docDesignSeed(id, name, category, paperSize, elements, extra) {
        return {
            id,
            name,
            category,
            paperSize,
            elements,
            referenceScale: 1,
            referenceOffsetX: 0,
            referenceOffsetY: 0,
            ...(extra || {})
        };
    }

    function _docDesignElement(type, x, y, w, h, extra) {
        return { id: `dde-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type, x, y, w, h, ...(extra || {}) };
    }

    function _defaultDocumentDesigns() {
        return [
            _docDesignSeed('approval-standard', '기준서 결재형', '기준서', 'A4-L', [
                _docDesignElement('rect', 10, 10, 170, 60, { label: '회사 영역' }),
                _docDesignElement('rect', 180, 10, 540, 60, { label: '문서 제목', fill: '#bcd4f6' }),
                _docDesignElement('approval', 720, 10, 170, 60),
                _docDesignElement('text', 220, 28, 260, 22, { text: '기준서 제목', fontSize: 22, bold: true }),
                _docDesignElement('line', 10, 88, 880, 2, { borderColor: '#111827' }),
                _docDesignElement('table', 10, 110, 880, 180, { rows: 5, cols: 3 })
            ]),
            _docDesignSeed('work-standard', '작업표준 결재형', '작업표준', 'A4-L', [
                _docDesignElement('rect', 10, 10, 120, 50, { label: '로고' }),
                _docDesignElement('rect', 130, 10, 400, 50, { label: '작업표준서', fill: '#bcd4f6' }),
                _docDesignElement('approval', 530, 10, 100, 50),
                _docDesignElement('table', 10, 80, 620, 220, { rows: 6, cols: 4 }),
                _docDesignElement('text', 20, 320, 220, 20, { text: '작업순서 / 관리기준', fontSize: 16, bold: true })
            ])
        ];
    }

    async function _loadDocumentDesigns() {
        try {
            const saved = await Storage.getConfigValue(DOCUMENT_DESIGN_KEY);
            if (Array.isArray(saved) && saved.length) return saved;
        } catch (e) {
            console.warn('[Settings] document designs load failed', e);
        }
        return _defaultDocumentDesigns();
    }

    async function _saveDocumentDesigns(rows) {
        await Storage.setConfigValue(DOCUMENT_DESIGN_KEY, Array.isArray(rows) ? rows : _defaultDocumentDesigns());
    }

    function _docCanvasSize() {
        return { w: 900, h: 640 };
    }

    function _docReferenceTransform(design) {
        const scale = Math.max(0.1, Number(design?.referenceScale) || 1);
        const offsetX = Number(design?.referenceOffsetX) || 0;
        const offsetY = Number(design?.referenceOffsetY) || 0;
        return {
            scale,
            offsetX,
            offsetY,
            transform: `translate(${offsetX}px, ${offsetY}px) scale(${scale})`
        };
    }

    function _docReferenceBox(size) {
        return {
            x: 12,
            y: 12,
            w: Math.max(120, (size?.w || 0) - 24),
            h: Math.max(120, (size?.h || 0) - 24)
        };
    }

    function _loadPdfJsLibrary() {
        if (window.pdfjsLib) {
            if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
                window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
            }
            return Promise.resolve(window.pdfjsLib);
        }
        if (_docPdfJsPromise) return _docPdfJsPromise;
        _docPdfJsPromise = new Promise((resolve, reject) => {
            const existing = document.querySelector('script[data-doc-pdfjs="true"]');
            if (existing) {
                existing.addEventListener('load', () => resolve(window.pdfjsLib));
                existing.addEventListener('error', reject);
                return;
            }
            const script = document.createElement('script');
            script.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
            script.async = true;
            script.dataset.docPdfjs = 'true';
            script.onload = () => {
                if (!window.pdfjsLib) {
                    reject(new Error('pdfjsLib not available'));
                    return;
                }
                window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
                resolve(window.pdfjsLib);
            };
            script.onerror = reject;
            document.head.appendChild(script);
        }).catch(err => {
            _docPdfJsPromise = null;
            throw err;
        });
        return _docPdfJsPromise;
    }

    async function _buildPdfReferencePreview(dataUrl) {
        if (!dataUrl) return null;
        const pdfjsLib = await _loadPdfJsLibrary();
        const buffer = await fetch(dataUrl).then(res => res.arrayBuffer());
        const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
        const pdf = await loadingTask.promise;
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 1 });
        const fitWidth = 1400;
        const scale = Math.max(1, fitWidth / Math.max(1, viewport.width));
        const renderViewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.width = Math.round(renderViewport.width);
        canvas.height = Math.round(renderViewport.height);
        await page.render({ canvasContext: context, viewport: renderViewport }).promise;
        return {
            referencePreviewDataUrl: canvas.toDataURL('image/png'),
            referencePreviewWidth: canvas.width,
            referencePreviewHeight: canvas.height
        };
    }

    function _escapeDocHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/\n/g, '<br>');
    }

    function _excelPxWidth(col) {
        if (col?.wpx) return Math.max(24, Math.round(col.wpx));
        if (col?.wch) return Math.max(24, Math.round(col.wch * 7 + 12));
        return 80;
    }

    function _excelPxHeight(row) {
        if (row?.hpx) return Math.max(18, Math.round(row.hpx));
        if (row?.hpt) return Math.max(18, Math.round((row.hpt * 96) / 72));
        return 24;
    }

    function _excelColorHex(color, fallback) {
        const raw = color?.rgb || color?.argb || '';
        if (typeof raw === 'string' && raw.length >= 6) {
            const hex = raw.slice(-6);
            if (/^[0-9A-Fa-f]{6}$/.test(hex)) return `#${hex}`;
        }
        return fallback;
    }

    function _excelBorderCss(border) {
        if (!border || border.style === 'none') return '1px solid #cbd5e1';
        if (border.style === 'medium' || border.style === 'thick' || border.style === 'double') {
            return `2px solid ${_excelColorHex(border.color, '#64748b')}`;
        }
        return `1px solid ${_excelColorHex(border.color, '#94a3b8')}`;
    }

    function _excelCellCss(cell) {
        const style = cell?.s || {};
        const font = style.font || {};
        const fill = style.fill || {};
        const alignment = style.alignment || {};
        const border = style.border || {};
        const css = [
            'padding:4px 6px',
            'vertical-align:middle',
            'white-space:pre-wrap',
            `font-size:${Math.max(10, Math.round(font.sz || 11))}px`,
            `font-weight:${font.bold ? 700 : 400}`,
            `font-style:${font.italic ? 'italic' : 'normal'}`,
            `color:${_excelColorHex(font.color, '#111827')}`,
            `background:${_excelColorHex(fill.fgColor || fill.bgColor, '#ffffff')}`,
            `text-align:${alignment.horizontal || 'left'}`,
            `border-top:${_excelBorderCss(border.top)}`,
            `border-right:${_excelBorderCss(border.right)}`,
            `border-bottom:${_excelBorderCss(border.bottom)}`,
            `border-left:${_excelBorderCss(border.left)}`
        ];
        if (alignment.wrapText) css.push('word-break:break-word');
        return css.join(';');
    }

    async function _buildExcelReferencePreview(dataUrl) {
        if (!dataUrl || !window.XLSX) return null;
        const buffer = await fetch(dataUrl).then(res => res.arrayBuffer());
        const workbook = XLSX.read(buffer, { type: 'array', cellStyles: true, cellNF: true, cellHTML: false });
        const sheetName = workbook.SheetNames?.[0];
        if (!sheetName) return null;
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) return null;
        const ref = sheet['!ref'];
        if (!ref) return null;
        const range = XLSX.utils.decode_range(ref);
        const merges = Array.isArray(sheet['!merges']) ? sheet['!merges'] : [];
        const mergeStartMap = new Map();
        const coveredCells = new Set();
        merges.forEach(merge => {
            const key = `${merge.s.r}:${merge.s.c}`;
            mergeStartMap.set(key, merge);
            for (let r = merge.s.r; r <= merge.e.r; r += 1) {
                for (let c = merge.s.c; c <= merge.e.c; c += 1) {
                    if (r !== merge.s.r || c !== merge.s.c) coveredCells.add(`${r}:${c}`);
                }
            }
        });

        const cols = [];
        for (let c = range.s.c; c <= range.e.c; c += 1) {
            cols.push(_excelPxWidth(sheet['!cols']?.[c]));
        }
        const rows = [];
        for (let r = range.s.r; r <= range.e.r; r += 1) {
            rows.push(_excelPxHeight(sheet['!rows']?.[r]));
        }
        const naturalWidth = cols.reduce((sum, value) => sum + value, 0);
        const naturalHeight = rows.reduce((sum, value) => sum + value, 0);

        const colGroup = cols.map(width => `<col style="width:${width}px;">`).join('');
        const bodyRows = [];
        for (let r = range.s.r; r <= range.e.r; r += 1) {
            const rowHeight = rows[r - range.s.r];
            const cells = [];
            for (let c = range.s.c; c <= range.e.c; c += 1) {
                const coveredKey = `${r}:${c}`;
                if (coveredCells.has(coveredKey)) continue;
                const addr = XLSX.utils.encode_cell({ r, c });
                const cell = sheet[addr] || {};
                const merge = mergeStartMap.get(coveredKey);
                const rowspan = merge ? (merge.e.r - merge.s.r + 1) : 1;
                const colspan = merge ? (merge.e.c - merge.s.c + 1) : 1;
                const text = _escapeDocHtml(cell.w ?? cell.v ?? '');
                cells.push(`<td${rowspan > 1 ? ` rowspan="${rowspan}"` : ''}${colspan > 1 ? ` colspan="${colspan}"` : ''} style="${_excelCellCss(cell)}">${text || '&nbsp;'}</td>`);
            }
            bodyRows.push(`<tr style="height:${rowHeight}px;">${cells.join('')}</tr>`);
        }
        const html = `<table style="border-collapse:collapse;table-layout:fixed;width:${naturalWidth}px;background:#fff;color:#0f172a;"><colgroup>${colGroup}</colgroup><tbody>${bodyRows.join('')}</tbody></table>`;
        return {
            referencePreviewHtml: html,
            referenceSheetName: sheetName,
            referencePreviewWidth: naturalWidth,
            referencePreviewHeight: naturalHeight
        };
    }

    async function _normalizeDocumentReferencePreviews(rows) {
        const list = Array.isArray(rows) ? rows : [];
        let changed = false;
        const next = [];
        for (const row of list) {
            if (row && row.referenceDataUrl) {
                if (row.referenceType === 'application/pdf' && !row.referencePreviewDataUrl) {
                    try {
                        const preview = await _buildPdfReferencePreview(row.referenceDataUrl);
                        if (preview?.referencePreviewDataUrl) {
                            next.push({ ...row, ...preview });
                            changed = true;
                            continue;
                        }
                    } catch (error) {
                        console.warn('[Settings] pdf preview build failed', error);
                    }
                }
                if ((row.referenceType || '').includes('sheet') || (row.referenceType || '').includes('excel')) {
                    if (!row.referencePreviewHtml) {
                        try {
                            const preview = await _buildExcelReferencePreview(row.referenceDataUrl);
                            if (preview?.referencePreviewHtml) {
                                next.push({ ...row, ...preview });
                                changed = true;
                                continue;
                            }
                        } catch (error) {
                            console.warn('[Settings] excel preview build failed', error);
                        }
                    }
                }
            }
            next.push(row);
        }
        if (changed) {
            await _saveDocumentDesigns(next);
        }
        return next;
    }

    function _docSelectedDesign(rows) {
        const active = rows.find(d => d.id === _docDesignEditorId) || rows[0] || null;
        if (active) _docDesignEditorId = active.id;
        return active;
    }

    function _docSelectedElement(design) {
        if (!design) return null;
        const active = (design.elements || []).find(el => el.id === _docDesignSelectedElementId) || (design.elements || [])[0] || null;
        if (active) _docDesignSelectedElementId = active.id;
        return active;
    }

    function _resolveReferenceType(file) {
        const type = (file?.type || '').trim();
        if (type) return type;
        const name = (file?.name || '').toLowerCase();
        if (name.endsWith('.pdf')) return 'application/pdf';
        if (name.endsWith('.ppt')) return 'application/vnd.ms-powerpoint';
        if (name.endsWith('.pptx')) return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
        if (name.endsWith('.xls')) return 'application/vnd.ms-excel';
        if (name.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        if (name.endsWith('.png')) return 'image/png';
        if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
        if (name.endsWith('.webp')) return 'image/webp';
        if (name.endsWith('.gif')) return 'image/gif';
        return '';
    }

    function _referenceKindLabel(type) {
        if (!type) return '파일';
        if (type.startsWith('image/')) return '이미지';
        if (type === 'application/pdf') return 'PDF';
        if (type.includes('presentation') || type.includes('powerpoint')) return 'PPT';
        if (type.includes('spreadsheet') || type.includes('excel') || type.includes('sheet')) return 'Excel';
        return '파일';
    }

    function _isDesignTemplateReferenceType(type) {
        return Boolean(type) && (type === 'application/pdf' || type.startsWith('image/'));
    }

    function _fillPdfReferencePreview(design) {
        if (!design || design._pdfPreviewPending || design.referencePreviewDataUrl) return;
        design._pdfPreviewPending = true;
        _buildPdfReferencePreview(design.referenceDataUrl).then(preview => {
            if (!preview?.referencePreviewDataUrl) return;
            Object.assign(design, preview);
            const holder = document.getElementById('doc-reference-preview');
            if (holder) {
                holder.innerHTML = `<img src="${preview.referencePreviewDataUrl}" alt="${design.referenceName || 'reference'}"
                    style="width:100%;height:100%;object-fit:contain;object-position:center top;opacity:.32;box-shadow:0 0 0 1px rgba(148,163,184,.28);">`;
            }
        }).catch(error => {
            console.warn('[Settings] pdf preview build failed', error);
            const holder = document.getElementById('doc-reference-preview');
            if (holder) holder.firstElementChild && (holder.firstElementChild.textContent = 'PDF 미리보기를 만들지 못했습니다.');
        }).finally(() => {
            delete design._pdfPreviewPending;
        });
    }

    function _renderDocReference(design, size) {
        if (!design || !design.referenceDataUrl) return '';
        const { transform } = _docReferenceTransform(design);
        const box = _docReferenceBox(size);
        const previewSrc = design.referencePreviewDataUrl || design.referenceDataUrl;
        if ((design.referenceType || '').startsWith('image/') || ((design.referenceType || '') === 'application/pdf' && design.referencePreviewDataUrl)) {
            return `<div id="doc-reference-preview" style="position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;display:flex;align-items:center;justify-content:center;overflow:hidden;pointer-events:none;transform:${transform};transform-origin:center center;z-index:1;">
                        <img src="${previewSrc}" alt="${design.referenceName || 'reference'}"
                            style="width:100%;height:100%;object-fit:contain;object-position:center top;opacity:.32;box-shadow:0 0 0 1px rgba(148,163,184,.28);">
                    </div>`;
        }
        if (((design.referenceType || '').includes('sheet') || (design.referenceType || '').includes('excel')) && design.referencePreviewHtml) {
            const naturalWidth = Math.max(320, Number(design.referencePreviewWidth) || box.w);
            const naturalHeight = Math.max(160, Number(design.referencePreviewHeight) || box.h);
            const fitScale = Math.min(box.w / naturalWidth, box.h / naturalHeight);
            return `<div id="doc-reference-preview" style="position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;overflow:hidden;pointer-events:none;transform:${transform};transform-origin:center center;z-index:1;background:rgba(255,255,255,.92);box-shadow:0 0 0 1px rgba(148,163,184,.28);">
                        <div style="position:absolute;left:8px;top:8px;padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.92);border:1px solid rgba(148,163,184,.5);font-size:11px;font-weight:700;color:#475569;">시트: ${design.referenceSheetName || 'Sheet1'}</div>
                        <div style="width:${naturalWidth}px;height:${naturalHeight}px;transform:scale(${fitScale});transform-origin:left top;opacity:.62;">
                            ${design.referencePreviewHtml}
                        </div>
                        <div style="position:absolute;right:8px;bottom:8px;padding:2px 6px;border-radius:8px;background:rgba(255,255,255,.88);font-size:10px;color:#64748b;">
                            ${Math.round(naturalWidth)} x ${Math.round(naturalHeight)}
                        </div>
                    </div>`;
            return `<div id="doc-reference-preview" style="position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;overflow:hidden;pointer-events:none;transform:${transform};transform-origin:center center;z-index:1;background:rgba(255,255,255,.92);box-shadow:0 0 0 1px rgba(148,163,184,.28);">
                        <div style="padding:14px;transform-origin:left top;">
                            <div style="font-size:11px;font-weight:700;color:#475569;margin-bottom:8px;">엑셀 시트: ${design.referenceSheetName || 'Sheet1'}</div>
                            <div style="overflow:hidden;opacity:.55;font-size:11px;line-height:1.25;color:#111827;">
                                ${design.referencePreviewHtml
                                    .replace('<table', '<table style="border-collapse:collapse;background:#fff;min-width:max-content;font-size:11px;color:#0f172a;"')
                                    .replace(/<td/g, '<td style="border:1px solid #cbd5e1;padding:4px 6px;vertical-align:middle;white-space:pre-wrap;"')
                                    .replace(/<th/g, '<th style="border:1px solid #94a3b8;padding:4px 6px;background:#e2e8f0;font-weight:800;vertical-align:middle;white-space:pre-wrap;"')}
                            </div>
                        </div>
                    </div>`;
        }
        if ((design.referenceType || '') === 'application/pdf') {
            // 미리보기 이미지가 아직 없으면 PDF.js로 만들어 끼워 넣는다
            // (object/embed는 안드로이드 크롬에서 PDF를 표시하지 못함)
            _fillPdfReferencePreview(design);
            return `<div id="doc-reference-preview" style="position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;display:flex;align-items:center;justify-content:center;overflow:hidden;pointer-events:none;transform:${transform};transform-origin:center center;z-index:1;">
                        <div style="padding:10px 14px;border:1px dashed #94a3b8;border-radius:10px;background:rgba(255,255,255,.9);color:#64748b;font-size:12px;">PDF 미리보기 준비 중...</div>
                    </div>`;
        }
        return `<div id="doc-reference-preview" style="position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;padding:18px;border:1px dashed #94a3b8;border-radius:14px;background:rgba(255,255,255,.94);color:#334155;pointer-events:none;transform:${transform};transform-origin:center center;z-index:1;">?? ??: ${design.referenceName || '??'} (${_referenceKindLabel(design.referenceType)})</div>`;
    }

    function _renderDocReferenceHandles(design, size) {
        if (!design || !design.referenceDataUrl) return '';
        const box = _docReferenceBox(size);
        const { transform } = _docReferenceTransform(design);
        const handles = [
            { mode: 'resize-nw', cursor: 'nwse-resize', left: -6, top: -6 },
            { mode: 'resize-ne', cursor: 'nesw-resize', right: -6, top: -6 },
            { mode: 'resize-sw', cursor: 'nesw-resize', left: -6, bottom: -6 },
            { mode: 'resize-se', cursor: 'nwse-resize', right: -6, bottom: -6 }
        ];
        return `
            <div id="doc-reference-frame" style="position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;transform:${transform};transform-origin:center center;pointer-events:none;z-index:5;">
                <div style="position:absolute;inset:0;border:2px solid rgba(37,99,235,.85);box-shadow:0 0 0 1px rgba(255,255,255,.9) inset;border-radius:2px;"></div>
                <div onmousedown="SettingsModule.startDocumentReferenceDrag(event, 'move')" style="position:absolute;left:50%;top:-18px;transform:translateX(-50%);padding:2px 10px;border:1px solid rgba(37,99,235,.35);border-radius:999px;background:#eff6ff;color:#1d4ed8;font-size:11px;font-weight:700;letter-spacing:0;cursor:move;pointer-events:auto;user-select:none;">양식 이동</div>
                ${handles.map(handle => `<div onmousedown="SettingsModule.startDocumentReferenceDrag(event, '${handle.mode}')" style="position:absolute;width:12px;height:12px;border:2px solid #2563eb;background:#fff;pointer-events:auto;user-select:none;cursor:${handle.cursor};${handle.left != null ? `left:${handle.left}px;` : ''}${handle.right != null ? `right:${handle.right}px;` : ''}${handle.top != null ? `top:${handle.top}px;` : ''}${handle.bottom != null ? `bottom:${handle.bottom}px;` : ''}"></div>`).join('')}
            </div>
        `;
    }

    function _applyDocumentReferencePreview(scale, offsetX, offsetY) {
        const transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;
        ['doc-reference-preview', 'doc-reference-frame'].forEach(id => {
            const node = document.getElementById(id);
            if (node) node.style.transform = transform;
        });
    }

    function _cleanupDocumentReferenceDrag() {
        if (_docReferenceDragState?.moveHandler) {
            document.removeEventListener('mousemove', _docReferenceDragState.moveHandler);
        }
        if (_docReferenceDragState?.upHandler) {
            document.removeEventListener('mouseup', _docReferenceDragState.upHandler);
        }
        _docReferenceDragState = null;
    }

    function _renderDocElementHandles(el) {
        if (!el) return '';
        const handles = [
            { mode: 'resize-nw', cursor: 'nwse-resize', left: -6, top: -6 },
            { mode: 'resize-ne', cursor: 'nesw-resize', right: -6, top: -6 },
            { mode: 'resize-sw', cursor: 'nesw-resize', left: -6, bottom: -6 },
            { mode: 'resize-se', cursor: 'nwse-resize', right: -6, bottom: -6 }
        ];
        return `
            <div id="doc-element-frame-${el.id}" style="position:absolute;left:${el.x - 2}px;top:${el.y - 2}px;width:${el.w + 4}px;height:${Math.max(el.h, 2) + 4}px;pointer-events:none;z-index:6;">
                <div style="position:absolute;inset:0;border:2px solid rgba(37,99,235,.92);box-shadow:0 0 0 1px rgba(255,255,255,.9) inset;"></div>
                <div onmousedown="SettingsModule.startDocumentElementDrag(event, '${el.id}', 'move')" style="position:absolute;left:50%;top:-18px;transform:translateX(-50%);padding:2px 10px;border:1px solid rgba(37,99,235,.35);border-radius:999px;background:#eff6ff;color:#1d4ed8;font-size:11px;font-weight:700;cursor:move;pointer-events:auto;user-select:none;">요소 이동</div>
                ${handles.map(handle => `<div onmousedown="SettingsModule.startDocumentElementDrag(event, '${el.id}', '${handle.mode}')" style="position:absolute;width:12px;height:12px;border:2px solid #2563eb;background:#fff;pointer-events:auto;user-select:none;cursor:${handle.cursor};${handle.left != null ? `left:${handle.left}px;` : ''}${handle.right != null ? `right:${handle.right}px;` : ''}${handle.top != null ? `top:${handle.top}px;` : ''}${handle.bottom != null ? `bottom:${handle.bottom}px;` : ''}"></div>`).join('')}
            </div>
        `;
    }

    function _applyDocumentElementPreview(elementId, x, y, w, h) {
        const node = document.getElementById(`doc-element-${elementId}`);
        if (node) {
            node.style.left = `${x}px`;
            node.style.top = `${y}px`;
            node.style.width = `${w}px`;
            node.style.height = `${Math.max(h, 2)}px`;
        }
        const frame = document.getElementById(`doc-element-frame-${elementId}`);
        if (frame) {
            frame.style.left = `${x - 2}px`;
            frame.style.top = `${y - 2}px`;
            frame.style.width = `${w + 4}px`;
            frame.style.height = `${Math.max(h, 2) + 4}px`;
        }
    }

    function _cleanupDocumentElementDrag() {
        if (_docElementDragState?.moveHandler) {
            document.removeEventListener('mousemove', _docElementDragState.moveHandler);
        }
        if (_docElementDragState?.upHandler) {
            document.removeEventListener('mouseup', _docElementDragState.upHandler);
        }
        _docElementDragState = null;
    }

    function _renderDocElement(el) {
        const base = `position:absolute;left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${Math.max(el.h, 2)}px;`;
        const idAttr = `id="doc-element-${el.id}"`;
        if (el.type === 'line') return `<div ${idAttr} onclick="SettingsModule.selectDocumentElement('${el.id}')" style="${base}height:0;border-top:2px solid ${el.borderColor || '#111827'};cursor:pointer;"></div>`;
        if (el.type === 'text') return `<div onclick="SettingsModule.selectDocumentElement('${el.id}')" style="${base}border:1px dashed #94a3b8;background:#fff;padding:4px;font-size:${el.fontSize || 14}px;font-weight:${el.bold ? '800' : '500'};cursor:pointer;overflow:hidden;">${el.text || '텍스트'}</div>`;
        if (el.type === 'table') {
            const rows = Math.max(1, Number(el.rows) || 1);
            const cols = Math.max(1, Number(el.cols) || 1);
            return `<div onclick="SettingsModule.selectDocumentElement('${el.id}')" style="${base}border:1px solid #111827;display:grid;grid-template-columns:repeat(${cols},1fr);grid-template-rows:repeat(${rows},1fr);cursor:pointer;background:#fff;">${Array.from({ length: rows * cols }).map(() => `<div style="border-right:1px solid #cbd5e1;border-bottom:1px solid #cbd5e1;"></div>`).join('')}</div>`;
        }
        if (el.type === 'approval') {
            return `<div onclick="SettingsModule.selectDocumentElement('${el.id}')" style="${base}border:1px solid #111827;display:grid;grid-template-columns:48px 1fr 1fr 1fr;background:#fff;cursor:pointer;"><div style="border-right:1px solid #111827;display:flex;align-items:center;justify-content:center;background:#dbeafe;font-size:12px;font-weight:800;">결재</div>${['작성', '검토', '승인'].map((label, idx) => `<div style="border-right:${idx < 2 ? '1px solid #111827' : 'none'};display:flex;flex-direction:column;"><div style="padding:4px 0;border-bottom:1px solid #111827;text-align:center;font-size:11px;font-weight:700;">${label}</div><div style="flex:1;"></div></div>`).join('')}</div>`;
        }
        return `<div onclick="SettingsModule.selectDocumentElement('${el.id}')" style="${base}border:1px solid ${el.borderColor || '#111827'};background:${el.fill || 'transparent'};cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:12px;color:#475569;">${el.label || '박스'}</div>`;
    }

    async function renderDocumentDesignTab(el) {
        const designs = await _normalizeDocumentReferencePreviews(await _loadDocumentDesigns());
        const active = _docSelectedDesign(designs);
        const selected = _docSelectedElement(active);
        const size = _docCanvasSize();

        el.innerHTML = `
            <div style="display:grid;grid-template-columns:260px minmax(0,1fr);gap:16px;">
                <div class="card">
                    <div class="card-header"><h4><span class="material-symbols-outlined">folder_managed</span> 디자인 목록</h4></div>
                    <div class="card-body" style="display:flex;flex-direction:column;gap:10px;">
                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                            <button class="btn btn-primary btn-sm" onclick="SettingsModule.createDocumentDesign()">빈 디자인 추가</button>
                            <label class="btn btn-outline btn-sm" style="cursor:pointer;">
                                <span class="material-symbols-outlined">upload_file</span> 양식으로 새 디자인
                                <input type="file" accept="image/*,.pdf" style="display:none;" onchange="SettingsModule.createDocumentDesignFromUpload(event)">
                            </label>
                            <button class="btn btn-outline btn-sm" onclick="SettingsModule.resetDocumentDesigns()">샘플 복원</button>
                        </div>
                        ${(designs || []).map(d => `<button class="btn ${active && active.id === d.id ? 'btn-primary' : 'btn-outline'}" style="justify-content:flex-start;text-align:left;" onclick="SettingsModule.selectDocumentDesign('${d.id}')"><span class="material-symbols-outlined">description</span> ${d.name}${d.referenceDataUrl ? ` <span style="font-size:.72rem;opacity:.8;">(${_referenceKindLabel(d.referenceType)})</span>` : ''}</button>`).join('')}
                    </div>
                </div>
                <div class="card">
                    <div class="card-header"><h4><span class="material-symbols-outlined">draw</span> 문서 디자인 편집기</h4></div>
                    <div class="card-body" style="display:flex;flex-direction:column;gap:14px;">
                        ${active ? `
                            <div style="display:grid;grid-template-columns:1fr 160px 160px auto;gap:10px;align-items:end;">
                                <div class="form-group"><label class="form-label">디자인명</label><input class="form-input" value="${active.name || ''}" onchange="SettingsModule.updateDocumentDesignMeta('name', this.value)"></div>
                                <div class="form-group"><label class="form-label">카테고리</label><input class="form-input" value="${active.category || ''}" onchange="SettingsModule.updateDocumentDesignMeta('category', this.value)"></div>
                                <div class="form-group"><label class="form-label">용지</label><input class="form-input" value="A4 가로 고정" readonly></div>
                                <div style="display:flex;gap:8px;"><button class="btn btn-outline btn-sm" onclick="SettingsModule.removeDocumentDesign('${active.id}')">삭제</button><button class="btn btn-primary btn-sm" onclick="SettingsModule.saveActiveDocumentDesign()">저장</button></div>
                            </div>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                                <button class="btn btn-outline btn-sm" onclick="SettingsModule.addDocumentElement('text')">텍스트</button>
                                <button class="btn btn-outline btn-sm" onclick="SettingsModule.addDocumentElement('line')">선</button>
                                <button class="btn btn-outline btn-sm" onclick="SettingsModule.addDocumentElement('rect')">박스</button>
                                <button class="btn btn-outline btn-sm" onclick="SettingsModule.addDocumentElement('table')">표</button>
                                <button class="btn btn-outline btn-sm" onclick="SettingsModule.addDocumentElement('approval')">결재칸</button>
                            </div>
                            <div style="display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:16px;align-items:start;">
                                <div style="overflow:hidden;border:1px solid var(--border-color);border-radius:12px;background:#eef2f7;padding:16px;">
                                    <div style="position:relative;width:${size.w}px;height:${size.h}px;background:#fff;border:1px solid #111827;margin:0 auto;overflow:hidden;box-shadow:0 8px 24px rgba(15,23,42,.08);">
                                        ${_renderDocReference(active, size)}
                                        ${_renderDocReferenceHandles(active, size)}
                                        ${(active.elements || []).map(item => `${_renderDocElement(item)}${selected && selected.id === item.id ? _renderDocElementHandles(item) : ''}`).join('')}
                                    </div>
                                </div>
                                <div style="border:1px solid var(--border-color);border-radius:12px;padding:12px;background:#fff;">
                                    <div style="padding:10px;border:1px solid var(--border-color);border-radius:10px;background:#f8fafc;margin-bottom:12px;">
                                        <div style="font-size:.82rem;font-weight:700;margin-bottom:8px;">현재 사용 양식 업로드</div>
                                        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                                            <label class="btn btn-outline btn-sm" style="cursor:pointer;">
                                                <span class="material-symbols-outlined">upload_file</span> 양식 업로드
                                                <input type="file" accept="image/*,.pdf" style="display:none;" onchange="SettingsModule.handleDocumentDesignReferenceUpload(event)">
                                            </label>
                                            ${active.referenceDataUrl ? `<button class="btn btn-outline btn-sm" onclick="SettingsModule.clearDocumentDesignReference()">양식 제거</button>` : ''}
                                            ${active.referenceDataUrl ? `<button class="btn btn-outline btn-sm" onclick="window.open('${active.referenceDataUrl}','_blank')">양식 열기</button>` : ''}
                                        </div>
                                        <div style="margin-top:6px;font-size:.76rem;color:var(--text-muted);">
                                            ${active.referenceName ? `등록됨: ${active.referenceName}` : '이미지나 PDF를 올리면 현재 사용 양식을 캔버스 배경 참조로 볼 수 있습니다.'}
                                        </div>
                                        ${active.referenceDataUrl ? `
                                            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px;">
                                                <div class="form-group" style="margin:0;"><label class="form-label">배율</label><input class="form-input" type="number" min="0.1" step="0.05" value="${active.referenceScale || 1}" onchange="SettingsModule.updateDocumentDesignMeta('referenceScale', this.value)"></div>
                                                <div class="form-group" style="margin:0;"><label class="form-label">X 이동</label><input class="form-input" type="number" step="1" value="${active.referenceOffsetX || 0}" onchange="SettingsModule.updateDocumentDesignMeta('referenceOffsetX', this.value)"></div>
                                                <div class="form-group" style="margin:0;"><label class="form-label">Y 이동</label><input class="form-input" type="number" step="1" value="${active.referenceOffsetY || 0}" onchange="SettingsModule.updateDocumentDesignMeta('referenceOffsetY', this.value)"></div>
                                                <div class="form-group" style="margin:0;"><label class="form-label">빠른 조정</label><button class="btn btn-outline btn-sm" type="button" onclick="SettingsModule.resetDocumentReferenceView()">맞춤 초기화</button></div>
                                            </div>
                                        ` : ''}
                                    </div>
                                    <div style="font-weight:800;margin-bottom:10px;">요소 속성</div>
                                    ${selected ? `
                                        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                                            <div class="form-group"><label class="form-label">X</label><input class="form-input" type="number" value="${selected.x}" onchange="SettingsModule.updateDocumentElement('${selected.id}','x', this.value)"></div>
                                            <div class="form-group"><label class="form-label">Y</label><input class="form-input" type="number" value="${selected.y}" onchange="SettingsModule.updateDocumentElement('${selected.id}','y', this.value)"></div>
                                            <div class="form-group"><label class="form-label">W</label><input class="form-input" type="number" value="${selected.w}" onchange="SettingsModule.updateDocumentElement('${selected.id}','w', this.value)"></div>
                                            <div class="form-group"><label class="form-label">H</label><input class="form-input" type="number" value="${selected.h}" onchange="SettingsModule.updateDocumentElement('${selected.id}','h', this.value)"></div>
                                        </div>
                                        ${selected.type === 'text' ? `<div class="form-group"><label class="form-label">텍스트</label><textarea class="form-textarea" rows="4" onchange="SettingsModule.updateDocumentElement('${selected.id}','text', this.value)">${selected.text || ''}</textarea></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;"><div class="form-group"><label class="form-label">글자 크기</label><input class="form-input" type="number" value="${selected.fontSize || 14}" onchange="SettingsModule.updateDocumentElement('${selected.id}','fontSize', this.value)"></div><div class="form-group"><label class="form-label">굵기</label><select class="form-select" onchange="SettingsModule.updateDocumentElement('${selected.id}','bold', this.value)"><option value="false" ${!selected.bold ? 'selected' : ''}>보통</option><option value="true" ${selected.bold ? 'selected' : ''}>굵게</option></select></div></div>` : ''}
                                        ${selected.type === 'rect' ? `<div class="form-group"><label class="form-label">라벨</label><input class="form-input" value="${selected.label || ''}" onchange="SettingsModule.updateDocumentElement('${selected.id}','label', this.value)"></div>` : ''}
                                        ${selected.type === 'table' ? `<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;"><div class="form-group"><label class="form-label">행</label><input class="form-input" type="number" value="${selected.rows || 2}" onchange="SettingsModule.updateDocumentElement('${selected.id}','rows', this.value)"></div><div class="form-group"><label class="form-label">열</label><input class="form-input" type="number" value="${selected.cols || 2}" onchange="SettingsModule.updateDocumentElement('${selected.id}','cols', this.value)"></div></div>` : ''}
                                        <button class="btn btn-danger btn-sm" onclick="SettingsModule.removeDocumentElement('${selected.id}')">요소 삭제</button>
                                    ` : `<div style="color:var(--text-muted);font-size:.86rem;">왼쪽 문서 캔버스에서 요소를 선택해 주세요.</div>`}
                                </div>
                            </div>
                        ` : `<div style="color:var(--text-muted);">디자인이 없습니다.</div>`}
                    </div>
                </div>
            </div>`;
    }

    async function _replaceDocumentDesigns(updater) {
        const rows = await _loadDocumentDesigns();
        const next = typeof updater === 'function' ? updater(rows) : rows;
        await _saveDocumentDesigns(next);
        renderTabContent();
    }

    function selectDocumentDesign(id) {
        _docDesignEditorId = id;
        _docDesignSelectedElementId = '';
        renderTabContent();
    }

    async function createDocumentDesign() {
        await _replaceDocumentDesigns(rows => [
            _docDesignSeed(`doc-design-${Date.now()}`, '새 빈 디자인', '기준서', 'A4-L', []),
            ...rows
        ]);
    }

    async function createDocumentDesignFromUpload(event) {
        const file = event?.target?.files?.[0];
        if (!file) return;
        const referenceType = _resolveReferenceType(file);
        if (!_isDesignTemplateReferenceType(referenceType)) {
            UIUtils.toast('문서 디자인 양식은 PDF 또는 이미지 파일만 사용할 수 있습니다.', 'warning');
            if (event.target) event.target.value = '';
            return;
        }
        const reader = new FileReader();
        reader.onload = async () => {
            let previewMeta = {};
            if (referenceType === 'application/pdf') {
                try {
                    previewMeta = await _buildPdfReferencePreview(String(reader.result || '')) || {};
                } catch (error) {
                    console.warn('[Settings] create design pdf preview failed', error);
                }
            }
            if (referenceType.includes('sheet') || referenceType.includes('excel')) {
                try {
                    previewMeta = await _buildExcelReferencePreview(String(reader.result || '')) || {};
                } catch (error) {
                    console.warn('[Settings] create design excel preview failed', error);
                }
            }
            const newId = `doc-design-${Date.now()}`;
            _docDesignEditorId = newId;
            _docDesignSelectedElementId = '';
            await _replaceDocumentDesigns(rows => [
                _docDesignSeed(newId, file.name.replace(/\.[^.]+$/, '') || '업로드 양식', '기준서', 'A4-L', [], {
                    referenceName: file.name,
                    referenceType,
                    referenceDataUrl: String(reader.result || ''),
                    ...previewMeta
                }),
                ...rows
            ]);
            UIUtils.toast('업로드 양식으로 빈 디자인을 만들었습니다.', 'success');
        };
        reader.readAsDataURL(file);
        if (event.target) event.target.value = '';
    }

    async function updateDocumentDesignMeta(key, value) {
        await _replaceDocumentDesigns(rows => rows.map(d => d.id === _docDesignEditorId ? { ...d, [key]: value } : d));
    }

    async function addDocumentElement(type) {
        const extra = type === 'text'
            ? { text: '텍스트', fontSize: 14, bold: false }
            : type === 'table'
                ? { rows: 3, cols: 3 }
                : type === 'rect'
                    ? { label: '박스', fill: 'transparent' }
                    : {};
        const h = type === 'line' ? 2 : type === 'approval' ? 60 : 80;
        const w = type === 'approval' ? 180 : type === 'line' ? 300 : 180;
        const newElement = _docDesignElement(type, 40, 40, w, h, extra);
        _docDesignSelectedElementId = newElement.id;
        await _replaceDocumentDesigns(rows => rows.map(d => d.id === _docDesignEditorId ? { ...d, elements: [...(d.elements || []), newElement] } : d));
    }

    function selectDocumentElement(id) {
        _docDesignSelectedElementId = id;
        renderTabContent();
    }

    async function updateDocumentElement(id, key, value) {
        const numericKeys = ['x', 'y', 'w', 'h', 'rows', 'cols', 'fontSize'];
        const boolKeys = ['bold'];
        const parsed = numericKeys.includes(key)
            ? Number(value) || 0
            : boolKeys.includes(key)
                ? value === true || value === 'true'
                : value;
        await _replaceDocumentDesigns(rows => rows.map(d => d.id === _docDesignEditorId ? {
            ...d,
            elements: (d.elements || []).map(el => el.id === id ? { ...el, [key]: parsed } : el)
        } : d));
    }

    async function removeDocumentElement(id) {
        _docDesignSelectedElementId = '';
        await _replaceDocumentDesigns(rows => rows.map(d => d.id === _docDesignEditorId ? {
            ...d,
            elements: (d.elements || []).filter(el => el.id !== id)
        } : d));
    }

    async function saveActiveDocumentDesign() {
        const rows = await _loadDocumentDesigns();
        await _saveDocumentDesigns(rows);
        UIUtils.toast('문서 디자인을 저장했습니다.', 'success');
    }

    async function removeDocumentDesign(id) {
        UIUtils.confirm('이 문서 디자인을 삭제하시겠습니까?', async () => {
            _docDesignSelectedElementId = '';
            await _replaceDocumentDesigns(rows => rows.filter(d => d.id !== id));
        });
    }

    async function resetDocumentDesigns() {
        UIUtils.confirm('문서 디자인 샘플을 기본값으로 복원하시겠습니까?', async () => {
            _docDesignEditorId = '';
            _docDesignSelectedElementId = '';
            await _saveDocumentDesigns(_defaultDocumentDesigns());
            UIUtils.toast('문서 디자인 샘플을 복원했습니다.', 'success');
            renderTabContent();
        });
    }

    async function handleDocumentDesignReferenceUpload(event) {
        const file = event?.target?.files?.[0];
        if (!file || !_docDesignEditorId) return;
        const referenceType = _resolveReferenceType(file);
        if (!_isDesignTemplateReferenceType(referenceType)) {
            UIUtils.toast('문서 디자인 양식은 PDF 또는 이미지 파일만 사용할 수 있습니다.', 'warning');
            if (event.target) event.target.value = '';
            return;
        }
        const reader = new FileReader();
        reader.onload = async () => {
            let previewMeta = {};
            if (referenceType === 'application/pdf') {
                try {
                    previewMeta = await _buildPdfReferencePreview(String(reader.result || '')) || {};
                } catch (error) {
                    console.warn('[Settings] replace design pdf preview failed', error);
                }
            }
            if (referenceType.includes('sheet') || referenceType.includes('excel')) {
                try {
                    previewMeta = await _buildExcelReferencePreview(String(reader.result || '')) || {};
                } catch (error) {
                    console.warn('[Settings] replace design excel preview failed', error);
                }
            }
            await _replaceDocumentDesigns(rows => rows.map(d => d.id === _docDesignEditorId ? {
                ...d,
                referenceName: file.name,
                referenceType,
                referenceDataUrl: String(reader.result || ''),
                referencePreviewDataUrl: '',
                referencePreviewWidth: 0,
                referencePreviewHeight: 0,
                referencePreviewHtml: '',
                referenceSheetName: '',
                ...previewMeta
            } : d));
            UIUtils.toast('양식을 디자인 참조로 등록했습니다.', 'success');
        };
        reader.readAsDataURL(file);
        if (event.target) event.target.value = '';
    }

    async function clearDocumentDesignReference() {
        await _replaceDocumentDesigns(rows => rows.map(d => d.id === _docDesignEditorId ? {
            ...d,
            referenceName: '',
            referenceType: '',
            referenceDataUrl: '',
            referencePreviewDataUrl: '',
            referencePreviewWidth: 0,
            referencePreviewHeight: 0,
            referencePreviewHtml: '',
            referenceSheetName: '',
            referenceScale: 1,
            referenceOffsetX: 0,
            referenceOffsetY: 0
        } : d));
    }

    async function resetDocumentReferenceView() {
        await _replaceDocumentDesigns(rows => rows.map(d => d.id === _docDesignEditorId ? {
            ...d,
            referenceScale: 1,
            referenceOffsetX: 0,
            referenceOffsetY: 0
        } : d));
    }

    async function startDocumentReferenceDrag(event, mode) {
        if (!_docDesignEditorId) return;
        event.preventDefault();
        event.stopPropagation();
        _cleanupDocumentReferenceDrag();

        const rows = await _loadDocumentDesigns();
        const active = _docSelectedDesign(rows);
        if (!active || !active.referenceDataUrl) return;

        const { scale, offsetX, offsetY } = _docReferenceTransform(active);
        const size = _docCanvasSize();
        const box = _docReferenceBox(size);

        const dragState = {
            mode,
            startX: event.clientX,
            startY: event.clientY,
            startScale: scale,
            startOffsetX: offsetX,
            startOffsetY: offsetY,
            boxW: box.w,
            boxH: box.h
        };

        const moveHandler = (moveEvent) => {
            const dx = moveEvent.clientX - dragState.startX;
            const dy = moveEvent.clientY - dragState.startY;
            let nextScale = dragState.startScale;
            let nextOffsetX = dragState.startOffsetX;
            let nextOffsetY = dragState.startOffsetY;

            if (dragState.mode === 'move') {
                nextOffsetX += dx;
                nextOffsetY += dy;
            } else {
                let ratioDelta = 0;
                if (dragState.mode === 'resize-se') ratioDelta = Math.max(dx / dragState.boxW, dy / dragState.boxH);
                if (dragState.mode === 'resize-ne') ratioDelta = Math.max(dx / dragState.boxW, -dy / dragState.boxH);
                if (dragState.mode === 'resize-sw') ratioDelta = Math.max(-dx / dragState.boxW, dy / dragState.boxH);
                if (dragState.mode === 'resize-nw') ratioDelta = Math.max(-dx / dragState.boxW, -dy / dragState.boxH);
                nextScale = Math.max(0.1, Math.min(5, dragState.startScale * (1 + ratioDelta)));
            }

            dragState.currentScale = Number(nextScale.toFixed(3));
            dragState.currentOffsetX = Math.round(nextOffsetX);
            dragState.currentOffsetY = Math.round(nextOffsetY);
            _applyDocumentReferencePreview(dragState.currentScale, dragState.currentOffsetX, dragState.currentOffsetY);
        };

        const upHandler = async () => {
            document.removeEventListener('mousemove', moveHandler);
            document.removeEventListener('mouseup', upHandler);
            const finalScale = dragState.currentScale ?? dragState.startScale;
            const finalOffsetX = dragState.currentOffsetX ?? dragState.startOffsetX;
            const finalOffsetY = dragState.currentOffsetY ?? dragState.startOffsetY;
            _docReferenceDragState = null;
            await _replaceDocumentDesigns(items => items.map(item => item.id === _docDesignEditorId ? {
                ...item,
                referenceScale: finalScale,
                referenceOffsetX: finalOffsetX,
                referenceOffsetY: finalOffsetY
            } : item));
        };

        dragState.moveHandler = moveHandler;
        dragState.upHandler = upHandler;
        _docReferenceDragState = dragState;
        document.addEventListener('mousemove', moveHandler);
        document.addEventListener('mouseup', upHandler);
    }

    async function startDocumentElementDrag(event, elementId, mode) {
        if (!_docDesignEditorId || !elementId) return;
        event.preventDefault();
        event.stopPropagation();
        _cleanupDocumentElementDrag();

        const rows = await _loadDocumentDesigns();
        const active = _docSelectedDesign(rows);
        const target = (active?.elements || []).find(el => el.id === elementId);
        if (!target) return;

        const dragState = {
            id: elementId,
            mode,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: Number(target.x) || 0,
            startTop: Number(target.y) || 0,
            startWidth: Math.max(2, Number(target.w) || 0),
            startHeight: Math.max(2, Number(target.h) || 0)
        };

        const moveHandler = (moveEvent) => {
            const dx = moveEvent.clientX - dragState.startX;
            const dy = moveEvent.clientY - dragState.startY;
            let nextX = dragState.startLeft;
            let nextY = dragState.startTop;
            let nextW = dragState.startWidth;
            let nextH = dragState.startHeight;

            if (dragState.mode === 'move') {
                nextX += dx;
                nextY += dy;
            } else if (dragState.mode === 'resize-se') {
                nextW += dx;
                nextH += dy;
            } else if (dragState.mode === 'resize-sw') {
                nextX += dx;
                nextW -= dx;
                nextH += dy;
            } else if (dragState.mode === 'resize-ne') {
                nextY += dy;
                nextW += dx;
                nextH -= dy;
            } else if (dragState.mode === 'resize-nw') {
                nextX += dx;
                nextY += dy;
                nextW -= dx;
                nextH -= dy;
            }

            nextW = Math.max(target.type === 'line' ? 40 : 24, Math.round(nextW));
            nextH = Math.max(target.type === 'line' ? 2 : 24, Math.round(nextH));
            nextX = Math.round(nextX);
            nextY = Math.round(nextY);

            dragState.currentX = nextX;
            dragState.currentY = nextY;
            dragState.currentW = nextW;
            dragState.currentH = nextH;

            const frame = document.getElementById(`doc-element-frame-${elementId}`);
            if (frame) {
                frame.style.left = `${nextX - 2}px`;
                frame.style.top = `${nextY - 2}px`;
                frame.style.width = `${nextW + 4}px`;
                frame.style.height = `${Math.max(nextH, 2) + 4}px`;
            }
        };

        const upHandler = async () => {
            document.removeEventListener('mousemove', moveHandler);
            document.removeEventListener('mouseup', upHandler);
            _docElementDragState = null;
            await _replaceDocumentDesigns(items => items.map(item => item.id === _docDesignEditorId ? {
                ...item,
                elements: (item.elements || []).map(el => el.id === elementId ? {
                    ...el,
                    x: dragState.currentX ?? dragState.startLeft,
                    y: dragState.currentY ?? dragState.startTop,
                    w: dragState.currentW ?? dragState.startWidth,
                    h: dragState.currentH ?? dragState.startHeight
                } : el)
            } : item));
        };

        dragState.moveHandler = moveHandler;
        dragState.upHandler = upHandler;
        _docElementDragState = dragState;
        document.addEventListener('mousemove', moveHandler);
        document.addEventListener('mouseup', upHandler);
    }

    // 로봇 프로그램(JBI) 원본 파일 저장 위치와 상태
    async function _loadRobotFileStatus() {
        const box = document.getElementById('robotFileStorageBody');
        if (!box) return;
        const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        try {
            const s = await ApiClient.getRobotFileStatus();
            const item = (label, value) => `<div class="info-item"><label>${label}</label><span>${value}</span></div>`;
            box.innerHTML = `
                <div class="info-grid">
                    ${item('저장 경로 (서버)', `<code style="font-size:.85rem;word-break:break-all;">${esc(s.path || '-')}</code>`)}
                    ${item('NAS 연결', s.mounted ? '<b style="color:#15803d;">연결됨</b>' : '<b style="color:#dc2626;">연결 안 됨 — 새 파일은 DB에 임시 저장</b>')}
                    ${item('NAS에 저장된 판', `${s.onNas} / ${s.total}개`)}
                    ${item('DB에 남은 판', s.inDb ? `<b style="color:#b45309;">${s.inDb}개 (NAS 연결 후 서버 재시작 때 이동)</b>` : '없음')}
                    ${item('파일 용량 합계', `${((s.totalBytes || 0) / 1024).toFixed(1)} KB`)}
                    ${s.disk ? item('NAS 남은 공간', `${esc(s.disk.avail)} / ${esc(s.disk.total)}`) : ''}
                </div>
                <div style="margin-top:8px;font-size:.8rem;color:var(--text-muted);">폴더 구조: 라인 / Robot 번호 / 잡 이름 / 판 번호_ID_원래 파일명. 서버 백업(JSON)에도 파일 내용이 포함됩니다.</div>`;
        } catch (e) {
            box.innerHTML = `<span style="color:#dc2626;font-size:.85rem;">저장 위치를 불러오지 못했습니다: ${esc(e.message || e)}</span>`;
        }
    }

    function renderSystemTab(el) {
        setTimeout(_loadRobotFileStatus, 0);
        el.innerHTML = `
            <!-- ── 서버 운영 상태 ───────────────────────────────── -->
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
                <h4 style="margin:0;font-size:1rem;font-weight:700;display:flex;align-items:center;gap:6px;">
                    <span class="material-symbols-outlined" style="color:var(--accent-blue);">monitor_heart</span>
                    서버 운영 상태
                </h4>
                <button class="btn btn-sm btn-outline" onclick="SettingsModule.refreshSystemInfo()">
                    <span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;">refresh</span>
                    새로고침
                </button>
            </div>
            <div id="sysInfoArea">
                <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:20px;">
                    ${_sysCard('memory', 'RAM', '<div style="color:var(--text-muted);font-size:0.82rem;text-align:center;padding:12px 0;">로딩 중…</div>')}
                    ${_sysCard('developer_board', 'CPU', '<div style="color:var(--text-muted);font-size:0.82rem;text-align:center;padding:12px 0;">로딩 중…</div>')}
                    ${_sysCard('storage', '디스크', '<div style="color:var(--text-muted);font-size:0.82rem;text-align:center;padding:12px 0;">로딩 중…</div>')}
                    ${_sysCard('cloud_sync', 'NAS 저장소', '<div style="color:var(--text-muted);font-size:0.82rem;text-align:center;padding:12px 0;">로딩 중</div>')}
                    ${_sysCard('database', 'MariaDB / API', '<div style="color:var(--text-muted);font-size:0.82rem;text-align:center;padding:12px 0;">로딩 중…</div>')}
                </div>
            </div>

            <div class="card" style="margin-bottom:20px;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">tune</span> 시스템 정보</h4>
                </div>
                <div class="card-body">
                    <div class="info-grid">
                        <div class="info-item">
                            <label>시스템 이름</label>
                            <span>생산 공정 관리 시스템 (MES)</span>
                        </div>
                        <div class="info-item">
                            <label>버전</label>
                            <span>v2.0</span>
                        </div>
                        <div class="info-item">
                            <label>DB 이름</label>
                            <span>mes_db (MariaDB)</span>
                        </div>
                        <div class="info-item">
                            <label>API 서버</label>
                            <span id="sysApiBaseDisplay" style="font-family:monospace;font-size:0.85rem;"></span>
                        </div>
                    </div>
                </div>
            </div>

            <!-- ── API 서버 URL 설정 ───────────────────────────── -->
            <div class="card" style="margin-bottom:20px;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">dns</span> API 서버 URL 설정</h4>
                </div>
                <div class="card-body">
                    <p style="margin-bottom:14px;font-size:0.875rem;color:var(--text-secondary);line-height:1.6;">
                        MES 데이터 서버(Node.js API)의 주소를 입력합니다.
                        변경 후에는 <strong>저장 + 새로고침</strong>이 필요합니다.<br>
                        <span style="font-size:0.8rem;color:var(--text-muted);">※ 비워두면 현재 접속한 호스트의 <code>:3000</code> 포트를 자동 사용합니다.</span>
                    </p>
                    <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;">
                        <div style="flex:1;min-width:260px;">
                            <label class="form-label">API 서버 URL</label>
                            <input type="text" class="form-input" id="sysApiBaseInput"
                                placeholder="예: http://192.168.10.50:3000"
                                style="font-family:monospace;font-size:0.9rem;">
                        </div>
                        <button class="btn btn-primary" onclick="SettingsModule.saveApiBase()"
                            style="white-space:nowrap;height:40px;">
                            <span class="material-symbols-outlined">save</span> 저장 후 새로고침
                        </button>
                        <button class="btn btn-secondary" onclick="SettingsModule.clearApiBase()"
                            style="white-space:nowrap;height:40px;">
                            <span class="material-symbols-outlined">backspace</span> 초기화 (자동)
                        </button>
                    </div>
                    <div id="sysApiBaseStatus" style="margin-top:8px;font-size:0.8rem;color:var(--text-muted);"></div>
                </div>
            </div>

            <div class="card" id="robotFileStorageCard" style="margin-bottom:20px;border-left:3px solid #7c3aed;">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">smart_toy</span> 로봇 프로그램 파일 저장 위치 (NAS)</h4>
                </div>
                <div class="card-body" id="robotFileStorageBody">
                    <span style="color:var(--text-muted);font-size:.85rem;">불러오는 중...</span>
                </div>
            </div>

            <div class="card" id="imageStoragePolicyCard" style="margin-bottom:20px;border-left:3px solid var(--accent-blue);">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">photo_library</span> 이미지 저장 정책 (NAS 경로)</h4>
                </div>
                <div class="card-body" style="display:flex;flex-direction:column;gap:12px;">
                    <!-- NAS 마운트 + 저장 위치 상태 -->
                    <div id="imageStorageStatus" style="display:flex;flex-direction:column;gap:6px;">
                        <div style="display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:8px;background:#fff7ed;border:1px solid #fdba74;">
                            <span class="material-symbols-outlined" style="font-size:18px;color:#d97706;">photo_camera</span>
                            <span style="font-size:.85rem;color:#92400e;">사진 저장 경로 로딩 중...</span>
                        </div>
                    </div>
                    <!-- NAS 사진 기본 경로 입력 -->
                    <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;">
                        <div style="flex:1;min-width:260px;">
                            <label class="form-label" style="font-size:.82rem;">
                                NAS 사진 저장 기본 경로
                                <span style="font-weight:400;color:var(--text-muted);margin-left:4px;">(서버 마운트 경로 기준 — NAS <code style="font-size:.8rem;">kc-mes/Image</code> = <code style="font-size:.8rem;">/mnt/nas-backup/Image</code>)</span>
                            </label>
                            <input type="text" id="sysNasUploadDirInput" class="form-input"
                                style="font-family:monospace;font-size:.85rem;"
                                placeholder="/mnt/nas-backup/Image">
                        </div>
                        <button class="btn btn-primary" onclick="SettingsModule.saveImageStoragePolicy()" style="white-space:nowrap;height:36px;">
                            <span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;">save</span> 저장
                        </button>
                    </div>
                    <!-- 공정별 폴더 경로 테이블 -->
                    <div>
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                            <span style="font-size:.82rem;font-weight:600;color:var(--text-secondary);">공정별 사진 저장 폴더</span>
                        </div>
                        <div id="photoProcessTable" style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;font-size:.8rem;">
                            <div style="padding:12px;color:var(--text-muted);text-align:center;">경로 로딩 중...</div>
                        </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;border-radius:8px;background:var(--bg-secondary);border:1px dashed var(--border-color);">
                        <span style="font-size:.8rem;color:var(--text-secondary);flex:1;min-width:240px;">부자재 관리: 기존에 DB(base64)로 저장된 사진을 NAS로 옮기면 페이지 로딩이 빨라집니다.</span>
                        <button class="btn btn-sm btn-outline" onclick="SettingsModule.migrateSubMaterialPhotos()" style="white-space:nowrap;">
                            <span class="material-symbols-outlined" style="font-size:15px;vertical-align:middle;">cloud_upload</span> 부자재 사진 NAS 이관
                        </button>
                    </div>
                </div>
            </div>
            <div class="card">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined">find_replace</span> 데이터 일괄 수정</h4>
                </div>
                <div class="card-body">
                    <p style="margin-bottom:16px;font-size:0.875rem;color:var(--text-secondary);">
                        전체 DB에서 텍스트를 검색하고, 원하는 항목만 선택해 변경합니다.<br>
                        <strong>① 찾기</strong> → 결과 확인 → <strong>② 바꿀 값 입력</strong> → <strong>③ 선택 항목 변경</strong>
                    </p>

                    <!-- ① 찾기 영역 -->
                    <div style="background:var(--bg-secondary);border-radius:8px;padding:14px 16px;margin-bottom:12px;">
                        <div style="font-size:0.8rem;font-weight:700;color:var(--text-muted);margin-bottom:10px;display:flex;align-items:center;gap:5px;">
                            <span class="material-symbols-outlined" style="font-size:16px;">search</span> STEP 1 — 찾기
                        </div>
                        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;align-items:flex-end;">
                            <div>
                                <label class="form-label" style="font-size:0.8rem;">검색어</label>
                                <input class="form-input" id="bulkReplaceFrom" placeholder="찾을 텍스트 입력"
                                    style="font-size:0.9rem;"
                                    onkeydown="if(event.key==='Enter') SettingsModule.previewBulkReplace()">
                            </div>
                            <div>
                                <label class="form-label" style="font-size:0.8rem;">대상 필드</label>
                                <select class="form-select" id="bulkReplaceField" style="font-size:0.9rem;">
                                    <option value="*">전체 필드</option>
                                    <option value="carModel">차종</option>
                                    <option value="partName">품명</option>
                                    <option value="color">컬러</option>
                                    <option value="customer">납품처</option>
                                    <option value="supplier">공급사</option>
                                    <option value="supplierName">공급사명</option>
                                    <option value="process1">공정1</option>
                                    <option value="process2">공정2</option>
                                    <option value="process3">공정3</option>
                                    <option value="process4">공정4</option>
                                    <option value="lotNo">LOT번호</option>
                                    <option value="note">비고</option>
                                    <option value="name">이름/품명</option>
                                    <option value="material">재질</option>
                                    <option value="standard">규격</option>
                                </select>
                            </div>
                            <div>
                                <label class="form-label" style="font-size:0.8rem;">일치 방식</label>
                                <div style="display:flex;gap:6px;">
                                    <select class="form-select" id="bulkReplaceMode" style="font-size:0.9rem;">
                                        <option value="contains" selected>포함 (부분 일치)</option>
                                        <option value="exact">완전 일치</option>
                                    </select>
                                    <button class="btn btn-primary" onclick="SettingsModule.previewBulkReplace()" style="white-space:nowrap;">
                                        <span class="material-symbols-outlined">search</span> 찾기
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- ② 변경 영역 (찾기 결과 후 표시) -->
                    <div id="bulkReplaceBar" style="display:none;background:rgba(59,130,246,0.06);border:1px solid rgba(59,130,246,0.2);border-radius:8px;padding:12px 16px;margin-bottom:12px;">
                        <div style="font-size:0.8rem;font-weight:700;color:var(--accent-blue);margin-bottom:10px;display:flex;align-items:center;gap:5px;">
                            <span class="material-symbols-outlined" style="font-size:16px;">edit</span> STEP 2 — 바꾸기
                        </div>
                        <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;">
                            <div style="flex:1;min-width:180px;">
                                <label class="form-label" style="font-size:0.8rem;">바꿀 값 (전체 일괄 적용)</label>
                                <input class="form-input" id="bulkReplaceTo" placeholder="변경 후 값 입력"
                                    style="font-size:0.9rem;"
                                    oninput="SettingsModule.applyGlobalNewVal(this.value)">
                            </div>
                            <button class="btn btn-secondary" onclick="SettingsModule.bulkCheckAll(true)">전체 선택</button>
                            <button class="btn btn-secondary" onclick="SettingsModule.bulkCheckAll(false)">전체 해제</button>
                            <button class="btn btn-primary" onclick="SettingsModule.executeBulkReplace()">
                                <span class="material-symbols-outlined">find_replace</span> 선택 항목 변경
                            </button>
                        </div>
                    </div>

                    <div id="bulkReplaceResult" style="margin-top:4px;"></div>
                </div>
            </div>

            <div class="card" style="margin-top:20px; border-left:3px solid var(--accent-orange,#f59e0b);">
                <div class="card-header">
                    <h4><span class="material-symbols-outlined" style="color:var(--accent-orange,#f59e0b);">barcode_scanner</span> 사출 LOT 번호 형식 검증 / 수정</h4>
                </div>
                <div class="card-body">
                    <p style="margin-bottom:10px; font-size:0.875rem;">
                        사출 창고(재고) · 사출 수입검사 기록의 LOT 번호를 일괄 검증합니다.<br>
                        <span style="color:var(--text-muted); font-size:0.8rem;">
                            형식: <strong>YYMMDD</strong> (6자리 숫자, 유효 날짜)<br>
                            수정 우선순위: ① <strong>입고일 기반 파생</strong>(YYMMDD) → ② 자릿수 보충 → ③ 수정 불가<br>
                            예) <code>26010</code> + 입고일 <code>2026-04-09</code> → <strong>260409</strong>
                        </span>
                    </p>
                    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
                        <button class="btn btn-secondary" onclick="SettingsModule.scanInjLotNumbers()">
                            <span class="material-symbols-outlined">search</span> 검증만 (스캔)
                        </button>
                        <button class="btn btn-primary" onclick="SettingsModule.repairInjLotNumbers()">
                            <span class="material-symbols-outlined">auto_fix_high</span> 검증 + 자동 수정
                        </button>
                    </div>
                    <div id="lotRepairResult" style="margin-top:6px;"></div>
                </div>
            </div>

            <!-- ── Slack 채널 알림 설정 ──────────────────────────────── -->
            <div class="card" style="margin-top:20px;">
                <div class="card-header">
                    <h4>
                        <span class="material-symbols-outlined" style="color:#4A154B;">campaign</span>
                        Slack 알림
                    </h4>
                </div>
                <div class="card-body">
                    <p style="margin:0 0 14px;font-size:0.875rem;color:var(--text-secondary);line-height:1.65;">
                        MES <strong>쪽지</strong> 수신 대상이 <strong>전체</strong>이면 채널에만, <strong>역할·개인</strong>이면 해당 사람에게 DM으로만 보냅니다. Slack ID가 없는 사람은 MES 쪽지로만 받습니다.<br>
                        <span style="font-size:.8rem;color:var(--text-muted);">
                            준비: ① <a href="https://api.slack.com/apps" target="_blank" rel="noopener">api.slack.com/apps</a> → Create App → Incoming Webhooks On
                            → ② 채널 선택(#mes-알림) → Webhook URL 복사<br>
                            DM: ③ OAuth &amp; Permissions → Bot Token Scopes에 <strong>chat:write</strong> 추가 → 앱 (재)설치 → Bot Token(xoxb-) 복사
                            → ④ 사용자 관리에 Slack 멤버 ID 입력
                        </span>
                    </p>
                    <div style="margin-bottom:10px;">
                        <label class="form-label">Bot Token (DM용)</label>
                        <input class="form-input" id="slackBotToken" type="password"
                            placeholder="xoxb-..." autocomplete="off">
                    </div>
                    <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:flex-end;margin-bottom:12px;">
                        <div>
                            <label class="form-label">Incoming Webhook URL (전체 알림 채널)</label>
                            <input class="form-input" id="slackWebhookUrl" type="password"
                                placeholder="https://hooks.slack.com/services/..." autocomplete="off">
                        </div>
                        <div style="display:flex;gap:8px;">
                            <button class="btn btn-outline" onclick="SettingsModule.saveSlackConfig()">
                                <span class="material-symbols-outlined" style="font-size:16px;">save</span> 저장
                            </button>
                            <button class="btn btn-secondary" onclick="SettingsModule.testSlackNotify()">
                                <span class="material-symbols-outlined" style="font-size:16px;">wifi_tethering</span> 테스트
                            </button>
                        </div>
                    </div>
                    <div id="slackNotifyStatus" style="font-size:0.82rem;"></div>
                </div>
            </div>

            <!-- ── 텔레그램 Bot 알림 설정 ──────────────────────────────── -->
            <div class="card" style="margin-top:20px;">
                <div class="card-header">
                    <h4>
                        <span class="material-symbols-outlined" style="color:#229ED9;">send</span>
                        텔레그램 Bot 알림
                    </h4>
                </div>
                <div class="card-body">
                    <p style="margin:0 0 14px;font-size:0.875rem;color:var(--text-secondary);line-height:1.65;">
                        쪽지가 저장되면 Chat ID가 있는 수신자 텔레그램으로도 전달됩니다.<br>
                        <span style="font-size:.8rem;color:var(--text-muted);">
                            준비: ① 텔레그램 <strong>@BotFather</strong> → /newbot → Bot Token 발급
                            &nbsp;② 담당자는 Bot 검색 후 <strong>/start</strong> → Chat ID를 사용자 관리에 입력<br>
                            Chat ID가 없는 사용자는 MES 쪽지만 받습니다. 「테스트」는 등록된 Chat ID로 실제 메시지를 보냅니다.
                        </span>
                    </p>
                    <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:flex-end;margin-bottom:10px;">
                        <div>
                            <label class="form-label">Bot Token</label>
                            <input class="form-input" id="telegramBotToken" type="password"
                                placeholder="123456789:ABCdef..." autocomplete="off">
                        </div>
                        <div style="display:flex;gap:8px;">
                            <button class="btn btn-outline" onclick="SettingsModule.saveTelegramConfig()">
                                <span class="material-symbols-outlined" style="font-size:16px;">save</span> 저장
                            </button>
                            <button class="btn btn-secondary" onclick="SettingsModule.testAlimtalk()">
                                <span class="material-symbols-outlined" style="font-size:16px;">wifi_tethering</span> 테스트
                            </button>
                        </div>
                    </div>
                    <div style="margin-bottom:12px;max-width:360px;">
                        <label class="form-label">테스트 대상</label>
                        <select class="form-select" id="telegramTestTarget">
                            <option value="__latest__">최근 등록된 사용자만 (신규 Chat ID 확인용)</option>
                            <option value="__all__">전체 등록된 사용자</option>
                        </select>
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">기본값은 방금 등록한 사용자 1명에게만 보냅니다 — 기존에 이미 확인된 사람들에게는 매번 알림이 가지 않습니다.</div>
                    </div>
                    <div id="alimtalkStatus" style="font-size:0.82rem;"></div>
                </div>
            </div>            </div>

        `;

        // ── API 서버 URL 표시 / 입력 초기화 ──────────────────────────
        setTimeout(async () => {
            const apiBase = (typeof ApiClient !== 'undefined' && ApiClient.getBase)
                ? ApiClient.getBase() : '';
            const saved = (() => {
                try { return localStorage.getItem(API_BASE_LS_KEY) || ''; } catch (e) { return ''; }
            })();

            const displayEl = document.getElementById('sysApiBaseDisplay');
            if (displayEl) {
                displayEl.textContent = apiBase || '(자동 — 현재 호스트:3000)';
                displayEl.style.color = apiBase ? 'var(--accent-blue)' : 'var(--text-muted)';
            }

            const inputEl = document.getElementById('sysApiBaseInput');
            if (inputEl) inputEl.value = saved;

            const statusEl = document.getElementById('sysApiBaseStatus');
            if (statusEl && apiBase) {
                statusEl.innerHTML = `현재 연결 중: <code style="background:var(--bg-secondary);padding:1px 5px;border-radius:3px;">${apiBase}</code>`;
            }

            // 탭 진입 시 서버 상태 자동 조회
            refreshSystemInfo();
            loadImageStoragePolicy();
            _loadTelegramConfig();
            _populateTelegramTestTargets();
            _loadSlackConfig();
        }, 50);
    }

    const PHOTO_PROCESSES = [
        { name: '도료 수입검사',   subdir: 'paint-inspections' },
        { name: '사출 수입검사',   subdir: 'inj-inspections' },
        { name: '도장 공정',       subdir: 'painting' },
        { name: '레이저 공정',     subdir: 'laser' },
        { name: '출하검사',        subdir: 'shipping' },
        { name: '작업조건 관리',   subdir: 'work-conditions' },
        { name: '설비관리',        subdir: 'equipment' },
        { name: '설비 매뉴얼',     subdir: 'equipment-manual' },
        { name: '부자재 관리',     subdir: 'sub-materials' },
        { name: '3정5S',           subdir: '5s-management' },
        { name: '한도견본',        subdir: 'limit-samples' },
        { name: '개선활동',        subdir: 'improvement' }
    ];

    // 실제 코드에서 각 폴더(subdir)에 사진을 업로드하는 입력 페이지 위치
    // (ApiClient.uploadPhoto 호출부 기준으로 확인된 값 — 코드 변경 시 함께 갱신 필요)
    const PHOTO_PAGE_USAGE = {
        'paint-inspections':  '수입검사 › 도료 수입검사 (명판/성적서 사진)',
        'inj-inspections':    '수입검사 › 사출 수입검사',
        'laser':              '레이저 공정 (작업 사진)',
        'work-conditions':    '제조 관리 › 작업조건 관리 (C/S 양식 점검 위치 사진)',
        'improvement':        '개선활동',
        'MSDS':               '안전관리 › MSDS 등록대장',
        'TDS':                '제조 관리 표준 › 도료 TDS 파일 첨부',
        'paint_jig':          '도장지그 › 도장 지그 대장',
        'quality-checksheet': '초중종물 관리 (체크시트 사진, 연/월 하위 폴더)',
        'equipment':          '설비관리 (설비 사진)',
        'equipment-manual':   '설비관리 (설비 매뉴얼 첨부)',
        'sub-materials':      '제조 관리 › 부자재 관리 (부자재 사진)'
    };

    // 기존에 base64로 DB에 저장된 부자재 사진을 NAS(sub-materials)로 이관
    async function migrateSubMaterialPhotos() {
        const ST = DB.STORES.PROD_SUB_MATERIALS;
        UIUtils.confirm('DB에 base64로 저장된 부자재 사진을 모두 NAS(sub-materials 폴더)로 이관합니다. 계속하시겠습니까?', async () => {
            try {
                await Storage.ensurePhotos([ST]);
                const list = Storage.getAll(ST) || [];
                const targets = list.filter(d => (d.photos || []).some(p => typeof p === 'string' && p.startsWith('data:')));
                if (!targets.length) { UIUtils.toast('이관할 base64 사진이 없습니다.', 'info'); return; }
                UIUtils.toast('부자재 사진 이관을 시작합니다...', 'info');
                let docs = 0, ok = 0, fail = 0;
                for (const d of targets) {
                    const next = [];
                    let changed = false;
                    for (let i = 0; i < d.photos.length; i++) {
                        const p = d.photos[i];
                        if (typeof p === 'string' && p.startsWith('data:')) {
                            try {
                                const parts = p.split(',');
                                const mime = (parts[0].match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
                                const bin = atob(parts[1] || '');
                                const bytes = new Uint8Array(bin.length);
                                for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
                                const file = new File([bytes], 'submat_' + d.id + '_' + i + '.jpg', { type: mime });
                                next.push(await ApiClient.uploadPhoto(file, 'sub-materials'));
                                ok++; changed = true;
                            } catch (e) { next.push(p); fail++; }
                        } else { next.push(p); }
                    }
                    if (changed) { await Storage.update(ST, d.id, { ...d, photos: next }); docs++; }
                }
                UIUtils.toast('이관 완료: 부자재 ' + docs + '건 · 사진 ' + ok + '장' + (fail ? ' (실패 ' + fail + '장)' : ''), fail ? 'warning' : 'success');
                _renderPhotoProcessTable(document.getElementById('sysNasUploadDirInput')?.value?.trim() || '');
            } catch (e) {
                UIUtils.toast('이관 실패: ' + e.message, 'error');
            }
        });
    }
    function _photoPageUsage(subdir) {
        const label = PHOTO_PAGE_USAGE[subdir];
        return label
            ? _esc(label)
            : `<span style="color:var(--text-muted);">사용처 없음(업로드 기능 미연결)</span>`;
    }

    const PHOTO_USER_DIRS_KEY = 'photo_user_processes';
    async function _loadUserPhotoDirs() {
        try {
            const v = await Storage.getConfigValue(PHOTO_USER_DIRS_KEY);
            let list = Array.isArray(v) ? v : [];
            // 초중종물 관리 코드는 실제로 quality-checksheet 폴더를 사용하므로
            // 예전에 잘못 등록된 product-sampleing 항목을 실제 경로로 자동 교정
            let fixed = false;
            list = list.map(p => {
                if (p && p.subdir === 'product-sampleing') {
                    fixed = true;
                    return { ...p, subdir: 'quality-checksheet' };
                }
                return p;
            });
            if (fixed) await _saveUserPhotoDirs(list);
            return list;
        } catch { return []; }
    }
    async function _saveUserPhotoDirs(list) {
        try { await Storage.setConfigValue(PHOTO_USER_DIRS_KEY, list); } catch (e) { console.error(e); }
    }
    function _sanitizeSubdir(s) {
        return String(s || '').trim().split('/').map(p => p.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 40)).filter(Boolean).join('/');
    }
    function _fmtBytes(n) {
        if (!n) return '0 B';
        if (n >= 1024*1024*1024) return (n/1024/1024/1024).toFixed(1) + ' GB';
        if (n >= 1024*1024) return (n/1024/1024).toFixed(1) + ' MB';
        if (n >= 1024) return (n/1024).toFixed(0) + ' KB';
        return n + ' B';
    }
    function _fmtMtime(iso) {
        if (!iso) return '-';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '-';
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }

    const TELEGRAM_CONFIG_KEY = 'telegram_notify_config';
    const SLACK_CONFIG_KEY = 'slack_notify_config';

    async function _loadTelegramConfig() {
        try {
            const cfg = await Storage.getConfigValue(TELEGRAM_CONFIG_KEY).catch(() => null);
            if (!cfg || !cfg.botToken) return;
            const el = document.getElementById('telegramBotToken');
            if (el) el.value = '••••••••';
            const statusEl = document.getElementById('alimtalkStatus');
            if (statusEl) statusEl.innerHTML = '<span style=\"color:var(--accent-green);\"><span class=\"material-symbols-outlined\" style=\"font-size:14px;vertical-align:-2px;\">check_circle</span> Bot Token이 저장되어 있습니다.</span>';
        } catch(e) {}
    }

    function _slackStatusHtml(ok, text) {
        return '<span style="color:var(--accent-' + (ok ? 'green' : 'red') + ');"><span class="material-symbols-outlined" style="font-size:14px;vertical-align:-2px;">'
            + (ok ? 'check_circle' : 'error') + '</span> ' + _tgEsc(text) + '</span>';
    }

    async function _readSlackConfig() {
        let cfg = null;
        if (typeof ApiClient !== 'undefined' && ApiClient.getConfig) {
            cfg = await ApiClient.getConfig(SLACK_CONFIG_KEY).catch(() => null);
        }
        if (!cfg) cfg = await Storage.getConfigValue(SLACK_CONFIG_KEY).catch(() => null);
        return cfg || {};
    }

    function _slackSavedSummary(cfg) {
        if (cfg.botToken && cfg.webhookUrl) return 'Bot Token과 Webhook이 저장되어 있습니다. 전체 알림은 채널, 역할·개인 알림은 DM으로 전달됩니다.';
        if (cfg.botToken) return 'Bot Token만 저장되어 있습니다. 전체 알림은 Slack으로 가지 않습니다.';
        return 'Webhook만 저장되어 있습니다. 전체 알림만 전달되고 역할·개인 알림은 Slack으로 가지 않습니다.';
    }

    async function _loadSlackConfig() {
        try {
            const cfg = await _readSlackConfig();
            if (!cfg.webhookUrl && !cfg.botToken) return;
            const urlEl = document.getElementById('slackWebhookUrl');
            if (urlEl && cfg.webhookUrl) urlEl.value = '••••••••';
            const tokenEl = document.getElementById('slackBotToken');
            if (tokenEl && cfg.botToken) tokenEl.value = '••••••••';
            const statusEl = document.getElementById('slackNotifyStatus');
            if (statusEl) statusEl.innerHTML = _slackStatusHtml(true, _slackSavedSummary(cfg));
        } catch(e) {}
    }

    async function saveTelegramConfig() {
        const el = document.getElementById('telegramBotToken');
        const token = el ? el.value.trim() : '';
        if (!token || token === '••••••••') {
            UIUtils.toast('Bot Token을 입력하세요.', 'warning'); return;
        }
        try {
            const existing = await Storage.getConfigValue(TELEGRAM_CONFIG_KEY).catch(() => ({})) || {};
            existing.botToken = token;
            await Storage.setConfigValue(TELEGRAM_CONFIG_KEY, existing);
            await ApiClient.setConfig(TELEGRAM_CONFIG_KEY, existing);
            const statusEl = document.getElementById('alimtalkStatus');
            if (statusEl) statusEl.innerHTML = '<span style=\"color:var(--accent-green);\"><span class=\"material-symbols-outlined\" style=\"font-size:14px;vertical-align:-2px;\">check_circle</span> 저장되었습니다.</span>';
            UIUtils.toast('Bot Token이 저장되었습니다.', 'success');
        } catch(e) {
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    function _tgEsc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
    }

    /** mode: '__latest__'(기본, 가장 최근에 등록된 Chat ID 1명만) | '__all__'(등록된 전체) | 특정 user.id(그 1명만).
     *  기존 등록자 전체에게 매번 알림이 가지 않도록, 지정하지 않으면 신규 등록자 1명만 테스트한다. */
    function _telegramTestTargets(mode) {
        const targets = [];
        const seen = {};
        function add(chatId, name) {
            const id = String(chatId || '').trim();
            if (!id || seen[id]) return;
            seen[id] = true;
            targets.push({ chatId: id, name: String(name || '').trim() || id });
        }
        try {
            if (typeof AuthModule === 'undefined' || !AuthModule.getUsers) return targets;
            const usersWithChat = (AuthModule.getUsers() || [])
                .filter(function (u) { return u && u.active !== false && String(u.chatId || '').trim(); });

            if (mode && mode !== '__all__' && mode !== '__latest__') {
                const u = usersWithChat.find(function (x) { return String(x.id) === String(mode); });
                if (u) add(u.chatId, u.displayName || u.username);
                return targets;
            }

            if (mode === '__all__') {
                const cur = AuthModule.getCurrentUser && AuthModule.getCurrentUser();
                if (cur) add(cur.chatId, cur.displayName || cur.username);
                usersWithChat.forEach(function (u) { add(u.chatId, u.displayName || u.username); });
                return targets;
            }

            // '__latest__' (기본값) — createdAt 기준 가장 최근에 등록된 사용자 1명만.
            let latest = null;
            let latestTs = -1;
            usersWithChat.forEach(function (u) {
                const ts = u.createdAt ? Date.parse(u.createdAt) || 0 : 0;
                if (ts >= latestTs) { latest = u; latestTs = ts; }
            });
            if (latest) add(latest.chatId, latest.displayName || latest.username);
        } catch (e) { /* ignore */ }
        return targets;
    }

    /** 「테스트 대상」 셀렉트에 Chat ID가 등록된 사용자 목록을 채운다 — 특정 1명만 골라 테스트할 수 있게. */
    function _populateTelegramTestTargets() {
        const sel = document.getElementById('telegramTestTarget');
        if (!sel || typeof AuthModule === 'undefined' || !AuthModule.getUsers) return;
        const cur = sel.value || '__latest__';
        const usersWithChat = (AuthModule.getUsers() || [])
            .filter(function (u) { return u && u.active !== false && String(u.chatId || '').trim(); })
            .sort(function (a, b) {
                return String(a.displayName || a.username || '').localeCompare(String(b.displayName || b.username || ''));
            });
        const userOptions = usersWithChat.map(function (u) {
            const label = String(u.displayName || u.username || u.id) + ' (' + u.chatId + ')';
            return '<option value="' + _tgEsc(u.id) + '">' + _tgEsc(label) + '</option>';
        }).join('');
        sel.innerHTML =
            '<option value="__latest__">최근 등록된 사용자만 (신규 Chat ID 확인용)</option>' +
            (userOptions ? '<optgroup label="특정 사용자만">' + userOptions + '</optgroup>' : '') +
            '<option value="__all__">전체 등록된 사용자</option>';
        sel.value = Array.from(sel.options).some(function (o) { return o.value === cur; }) ? cur : '__latest__';
    }

    function _formatTelegramTestHtml(result) {
        if (!result) return '';
        const color = result.success ? 'var(--accent-green)' : 'var(--accent-red)';
        const icon = result.success ? 'check_circle' : 'error';
        const parts = [];
        parts.push('<span style="color:' + color + ';"><span class="material-symbols-outlined" style="font-size:14px;vertical-align:-2px;">'
            + icon + '</span> ' + _tgEsc(result.message || '') + '</span>');
        const rows = result.results || [];
        if (rows.length) {
            parts.push('<ul style="margin:8px 0 0;padding-left:18px;color:var(--text-secondary);line-height:1.65;">');
            rows.forEach(function (r) {
                const label = (r.name ? r.name + ' ' : '') + '(' + r.chatId + ')';
                if (r.ok) {
                    parts.push('<li>' + _tgEsc(label) + ' — 발송됨</li>');
                } else {
                    const desc = r.description || r.error || '';
                    parts.push('<li>' + _tgEsc(label) + ' — 실패'
                        + (desc ? ' (' + _tgEsc(desc) + ')' : '')
                        + (r.hint ? '<br>' + _tgEsc(r.hint) : '')
                        + '</li>');
                }
            });
            parts.push('</ul>');
        }
        const discovered = result.discoveredChats || [];
        if (discovered.length) {
            const ids = discovered.map(function (c) {
                return (c.name ? c.name + ' ' : '') + c.chatId + (c.username ? ' @' + c.username : '');
            }).join(', ');
            parts.push('<div style="margin-top:8px;color:var(--text-secondary);">봇이 받은 최근 Chat ID: '
                + _tgEsc(ids) + ' — 사용자 관리에 이 숫자를 저장하세요.</div>');
        }
        return parts.join('');
    }

    async function testAlimtalk() {
        const statusEl = document.getElementById('alimtalkStatus');
        const targetEl = document.getElementById('telegramTestTarget');
        const mode = targetEl ? targetEl.value : '__latest__';
        const modeLabel = mode === '__all__' ? '등록된 모든 사용자에게' : '선택한 대상에게만';
        if (statusEl) statusEl.innerHTML = '<span style="color:var(--text-muted);">테스트 중… ' + modeLabel + ' 실제 메시지를 보냅니다.</span>';
        try {
            const recipients = _telegramTestTargets(mode);
            if (!recipients.length) {
                if (statusEl) statusEl.innerHTML = '<span style="color:var(--accent-red);"><span class="material-symbols-outlined" style="font-size:14px;vertical-align:-2px;">error</span> 테스트할 대상이 없습니다. 사용자 관리에서 Chat ID를 먼저 등록하세요.</span>';
                return;
            }
            const result = await ApiClient.testNotifyConnection({ recipients });
            if (statusEl) statusEl.innerHTML = _formatTelegramTestHtml(result);
        } catch (e) {
            if (statusEl) statusEl.innerHTML = '<span style="color:var(--accent-red);"><span class="material-symbols-outlined" style="font-size:14px;vertical-align:-2px;">error</span> ' + _tgEsc(e.message) + '</span>';
        }
    }

    function _isSlackWebhookUrl(url) {
        try {
            const u = new URL(String(url || '').trim());
            return u.protocol === 'https:' && u.hostname === 'hooks.slack.com' && u.pathname.indexOf('/services/') === 0;
        } catch (e) {
            return false;
        }
    }

    async function saveSlackConfig() {
        const urlEl = document.getElementById('slackWebhookUrl');
        const tokenEl = document.getElementById('slackBotToken');
        const read = el => {
            const v = el ? el.value.trim() : '';
            return v === '••••••••' ? '' : v;
        };
        const url = read(urlEl);
        const token = read(tokenEl);
        if (!url && !token) {
            UIUtils.toast('새 Bot Token 또는 Webhook URL을 입력하세요.', 'warning'); return;
        }
        if (url && !_isSlackWebhookUrl(url)) {
            UIUtils.toast('Webhook URL은 https://hooks.slack.com/services/ 로 시작해야 합니다.', 'warning');
            return;
        }
        if (token && !token.startsWith('xoxb-')) {
            UIUtils.toast('Bot Token은 xoxb- 로 시작해야 합니다.', 'warning');
            return;
        }
        try {
            const cfg = await _readSlackConfig();
            if (url) cfg.webhookUrl = url;
            if (token) cfg.botToken = token;
            await Storage.setConfigValue(SLACK_CONFIG_KEY, cfg);
            await ApiClient.setConfig(SLACK_CONFIG_KEY, cfg);
            if (url && urlEl) urlEl.value = '••••••••';
            if (token && tokenEl) tokenEl.value = '••••••••';
            const statusEl = document.getElementById('slackNotifyStatus');
            if (statusEl) statusEl.innerHTML = _slackStatusHtml(true, _slackSavedSummary(cfg));
            UIUtils.toast('Slack 설정이 저장되었습니다.', 'success');
        } catch(e) {
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    async function testSlackNotify() {
        const statusEl = document.getElementById('slackNotifyStatus');
        if (statusEl) statusEl.innerHTML = '<span style="color:var(--text-muted);">테스트 중…</span>';
        try {
            const cur = AuthModule.getCurrentUser && AuthModule.getCurrentUser();
            const me = cur && (AuthModule.getUsers() || []).find(u => String(u.id) === String(cur.id));
            const result = await ApiClient.testSlackConnection({ slackId: (me && me.slackId) || '' });
            if (statusEl) statusEl.innerHTML = _slackStatusHtml(!!result.success, result.message || (result.success ? '연결 성공' : '연결 실패'));
        } catch(e) {
            if (statusEl) statusEl.innerHTML = _slackStatusHtml(false, e.message);
        }
    }

    /* 사용자 수정 창의 개인 DM 테스트 — 저장 전이라도 입력칸의 ID로 보낸다. */
    async function testUserSlackDm() {
        const statusEl = document.getElementById('umSlackTestStatus');
        if (!statusEl) return;
        const slackId = String((document.getElementById('umSlackId') || {}).value || '').trim().toUpperCase();
        if (!slackId) {
            statusEl.innerHTML = _slackStatusHtml(false, 'Slack 멤버 ID를 입력하세요.');
            return;
        }
        statusEl.innerHTML = '<span style="color:var(--text-muted);">보내는 중…</span>';
        try {
            const result = await ApiClient.testSlackConnection({ slackId, dmOnly: true });
            statusEl.innerHTML = _slackStatusHtml(!!result.success,
                result.success ? 'DM을 보냈습니다. Slack에서 확인한 뒤 저장을 누르세요.' : (result.message || 'DM 실패'));
        } catch (e) {
            statusEl.innerHTML = _slackStatusHtml(false, e.message);
        }
    }

        async function loadImageStoragePolicy() {
        const statusEl = document.getElementById('imageStorageStatus');
        const inputEl = document.getElementById('sysNasUploadDirInput');
        if (!statusEl || !inputEl) return;
        try {
            const nasCfg = await ApiClient.getNasConfig();
            const baseDir = nasCfg.effectivePhotoDir || '';
            if (nasCfg.nasUploadDir) inputEl.value = nasCfg.nasUploadDir;

            // 공정 사진 저장 NAS 상태만 표시 (백업 상태는 백업/복원 탭 NAS 저장소 카드에서 확인)
            const photo = nasCfg.photo || {};
            const photoChip = _nasChip('photo_camera', '공정 사진 저장',
                photo.path || baseDir, photo.mounted === true, photo.configured === true,
                photo.isLocal ? '로컬 서버 저장 중' : null,
                photo.disk);

            statusEl.innerHTML = photoChip;
            _renderPhotoProcessTable(baseDir);
        } catch (e) {
            statusEl.innerHTML = `<div style="padding:8px 12px;border-radius:8px;background:#f1f5f9;border:1px solid #cbd5e1;font-size:.82rem;color:var(--text-muted);">API 서버 연결 필요 (${e.message})</div>`;
            const tableEl = document.getElementById('photoProcessTable');
            if (tableEl) tableEl.innerHTML = `<div style="padding:12px;color:var(--text-muted);text-align:center;font-size:.8rem;">API 서버 연결 필요</div>`;
        }
    }

    function _nasChip(icon, label, dirPath, mounted, configured, localLabel, disk) {
        let bg, border, iconColor, statusText, statusColor;
        if (!configured) {
            bg = '#f8fafc'; border = '#e2e8f0'; iconColor = '#94a3b8';
            statusText = '경로 미설정'; statusColor = '#64748b';
        } else if (!mounted) {
            bg = '#fef2f2'; border = '#fca5a5'; iconColor = '#dc2626';
            statusText = localLabel || '마운트 안 됨'; statusColor = '#991b1b';
        } else {
            bg = '#f0fdf4'; border = '#86efac'; iconColor = '#16a34a';
            statusText = '연결됨'; statusColor = '#166534';
        }
        const diskHtml = disk ? (() => {
            const pct = disk.usePct || 0;
            const barColor = pct >= 90 ? '#ef4444' : pct >= 70 ? '#f97316' : '#22c55e';
            return `<div style="margin-top:6px;">
                <div style="display:flex;justify-content:space-between;font-size:.75rem;color:${statusColor};margin-bottom:2px;">
                    <span>${disk.used || '?'} / ${disk.total || '?'} 사용</span>
                    <span>${pct}%</span>
                </div>
                <div style="height:4px;background:#e5e7eb;border-radius:2px;overflow:hidden;">
                    <div style="height:100%;width:${pct}%;background:${barColor};border-radius:2px;"></div>
                </div>
            </div>`;
        })() : '';
        return `<div style="padding:10px 12px;border-radius:8px;background:${bg};border:1px solid ${border};">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
                <span class="material-symbols-outlined" style="font-size:16px;color:${iconColor};">${icon}</span>
                <span style="font-size:.8rem;font-weight:700;color:${statusColor};">${label}</span>
                <span style="font-size:.75rem;padding:1px 6px;border-radius:999px;background:${border};color:${statusColor};font-weight:600;">${statusText}</span>
            </div>
            <code style="font-size:.75rem;color:${iconColor};word-break:break-all;">${dirPath || '-'}</code>
            ${diskHtml}
        </div>`;
    }

    async function _renderPhotoProcessTable(baseDir) {
        const tableEl = document.getElementById('photoProcessTable');
        if (!tableEl) return;
        const sep = (baseDir || '').endsWith('/') ? '' : '/';
        const userDirs = await _loadUserPhotoDirs();
        const allProcs = [
            ...PHOTO_PROCESSES.map(p => ({ ...p, builtin: true })),
            ...userDirs.map(p => ({ ...p, builtin: false }))
        ];
        // 폴더 상태 조회
        let statsMap = {};
        try {
            const stats = await ApiClient.getPhotosStats(allProcs.map(p => p.subdir));
            (stats.results || []).forEach(r => { statsMap[r.subdir] = r; });
        } catch (e) { console.warn('photo stats fetch failed:', e); }

        const cols = 'minmax(110px,150px) minmax(120px,160px) minmax(0,1.2fr) minmax(160px,1.4fr) 70px 90px 110px 110px';
        const gridHeader = `
            <div style="display:grid;grid-template-columns:${cols};gap:0;border-bottom:2px solid var(--border-color);background:var(--bg-tertiary);">
                <div style="padding:6px 10px;font-size:.72rem;font-weight:700;color:var(--text-muted);border-right:1px solid var(--border-color);">공정명</div>
                <div style="padding:6px 10px;font-size:.72rem;font-weight:700;color:var(--text-muted);border-right:1px solid var(--border-color);">폴더명</div>
                <div style="padding:6px 10px;font-size:.72rem;font-weight:700;color:var(--text-muted);border-right:1px solid var(--border-color);">전체 경로</div>
                <div style="padding:6px 10px;font-size:.72rem;font-weight:700;color:var(--text-muted);border-right:1px solid var(--border-color);">입력 페이지 위치</div>
                <div style="padding:6px 6px;font-size:.72rem;font-weight:700;color:var(--text-muted);text-align:center;border-right:1px solid var(--border-color);">상태</div>
                <div style="padding:6px 6px;font-size:.72rem;font-weight:700;color:var(--text-muted);text-align:right;border-right:1px solid var(--border-color);">파일수</div>
                <div style="padding:6px 10px;font-size:.72rem;font-weight:700;color:var(--text-muted);text-align:right;border-right:1px solid var(--border-color);">크기</div>
                <div style="padding:6px 6px;font-size:.72rem;font-weight:700;color:var(--text-muted);text-align:center;">작업</div>
            </div>`;
        const rowsHtml = allProcs.map(p => {
            const fullPath = baseDir ? `${baseDir}${sep}${p.subdir}` : p.subdir;
            const st = statsMap[p.subdir] || {};
            const exists = !!st.exists;
            const statusBadge = exists
                ? `<span style="display:inline-block;padding:1px 7px;border-radius:9px;font-size:.66rem;font-weight:800;background:#dcfce7;color:#166534;border:1px solid #86efac;" title="${_esc(_fmtMtime(st.latestMtime))}">존재</span>`
                : `<span style="display:inline-block;padding:1px 7px;border-radius:9px;font-size:.66rem;font-weight:800;background:#fef2f2;color:#991b1b;border:1px solid #fecaca;" title="${_esc(st.error || '')}">없음</span>`;
            const fileCount = exists ? String(st.fileCount || 0) : '-';
            const sizeText = exists ? _fmtBytes(st.totalSize || 0) : '-';
            const actionBtn = p.builtin
                ? `<span style="font-size:.66rem;color:var(--text-muted);">기본</span>`
                : `<button class="btn btn-sm" style="font-size:.7rem;padding:2px 7px;border:1px solid rgba(239,68,68,.45);color:#dc2626;background:#fff;border-radius:5px;cursor:pointer;"
                        onclick="SettingsModule.removePhotoDir('${_jsEscape(p.subdir)}')">삭제</button>`;
            const browseUrl = ((typeof ApiClient !== 'undefined' && ApiClient.getBase && ApiClient.getBase()) || '')
                + '/api/photos/browse?subdir=' + encodeURIComponent(p.subdir);
            const openLink = exists
                ? `<a href="${_esc(browseUrl)}" target="_blank" rel="noopener" title="NAS 폴더 바로가기"
                        style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:5px;color:var(--accent-blue);text-decoration:none;">
                        <span class="material-symbols-outlined" style="font-size:16px;">folder_open</span></a>`
                : `<span style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;color:var(--text-muted);opacity:.4;" title="폴더 없음">
                        <span class="material-symbols-outlined" style="font-size:16px;">folder_open</span></span>`;
            return `<div style="display:grid;grid-template-columns:${cols};gap:0;border-bottom:1px solid var(--border-color);">
                <div style="padding:7px 10px;font-size:.78rem;font-weight:600;color:var(--text-primary);background:${p.builtin?'var(--bg-secondary)':'rgba(59,130,246,0.04)'};border-right:1px solid var(--border-color);">${_esc(p.name)}${p.builtin?'':'<span style=\"font-size:.6rem;color:#2563eb;margin-left:4px;\">추가</span>'}</div>
                <div style="padding:7px 10px;font-size:.76rem;font-family:monospace;color:var(--accent-blue);background:${p.builtin?'var(--bg-secondary)':'rgba(59,130,246,0.04)'};border-right:1px solid var(--border-color);">${_esc(p.subdir)}</div>
                <div style="padding:7px 10px;font-size:.74rem;font-family:monospace;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-right:1px solid var(--border-color);" title="${_esc(fullPath)}">${_esc(fullPath)}</div>
                <div style="padding:7px 10px;font-size:.75rem;color:var(--text-secondary);line-height:1.4;border-right:1px solid var(--border-color);">${_photoPageUsage(p.subdir)}</div>
                <div style="padding:7px 6px;text-align:center;border-right:1px solid var(--border-color);">${statusBadge}</div>
                <div style="padding:7px 6px;text-align:right;font-size:.76rem;font-family:monospace;border-right:1px solid var(--border-color);">${fileCount}</div>
                <div style="padding:7px 10px;text-align:right;font-size:.74rem;font-family:monospace;color:var(--text-secondary);border-right:1px solid var(--border-color);">${sizeText}</div>
                <div style="padding:7px 6px;display:flex;align-items:center;justify-content:center;gap:6px;">${openLink}${actionBtn}</div>
            </div>`;
        }).join('');

        // 새 폴더 추가 폼
        const addForm = `
            <div style="display:grid;grid-template-columns:minmax(110px,150px) minmax(120px,160px) 1fr 200px;gap:6px;padding:8px 10px;background:#fafafa;border-top:1px solid var(--border-color);">
                <input id="newPhotoDirName" type="text" class="form-input" placeholder="공정명 (예: 외관검사)"
                    style="font-size:.78rem;height:30px;padding:3px 8px;">
                <input id="newPhotoDirSubdir" type="text" class="form-input" placeholder="폴더명 (영문/숫자/-/_)"
                    style="font-family:monospace;font-size:.76rem;height:30px;padding:3px 8px;">
                <div style="font-size:.72rem;color:var(--text-muted);align-self:center;">폴더명은 영문/숫자/하이픈/언더바만 허용 · 추가 시 디렉토리 자동 생성</div>
                <button class="btn btn-sm btn-primary" onclick="SettingsModule.addPhotoDir()" style="font-size:.74rem;">
                    <span class="material-symbols-outlined" style="font-size:14px;vertical-align:middle;">add</span> 폴더 추가
                </button>
            </div>`;

        tableEl.innerHTML = gridHeader + rowsHtml + addForm;
    }
    function _jsEscape(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }

    async function addPhotoDir() {
        const nameEl = document.getElementById('newPhotoDirName');
        const subdirEl = document.getElementById('newPhotoDirSubdir');
        const name = (nameEl?.value || '').trim();
        const subdir = _sanitizeSubdir(subdirEl?.value || '');
        if (!name) { UIUtils.toast('공정명을 입력하세요.', 'warning'); return; }
        if (!subdir) { UIUtils.toast('폴더명은 영문/숫자/-/_ 만 사용 가능합니다.', 'warning'); return; }
        const userDirs = await _loadUserPhotoDirs();
        const allSub = [...PHOTO_PROCESSES.map(p => p.subdir), ...userDirs.map(p => p.subdir)];
        if (allSub.includes(subdir)) { UIUtils.toast('이미 존재하는 폴더명입니다.', 'warning'); return; }
        userDirs.push({ name, subdir });
        await _saveUserPhotoDirs(userDirs);
        // 디스크에 디렉토리 즉시 생성
        try {
            const result = await ApiClient.mkdirPhotos([subdir]);
            const ok = (result.results || []).some(r => r.ok);
            if (ok) UIUtils.toast(`"${name}" 폴더가 추가되고 디렉토리가 생성되었습니다.`, 'success');
            else UIUtils.toast(`"${name}" 항목은 추가됐지만 디렉토리 생성에 실패했습니다.`, 'warning');
        } catch (e) {
            UIUtils.toast(`"${name}" 항목은 추가됐지만 디렉토리 생성 실패: ${e.message}`, 'warning');
        }
        if (nameEl) nameEl.value = '';
        if (subdirEl) subdirEl.value = '';
        loadImageStoragePolicy();
    }

    async function removePhotoDir(subdir) {
        const list = await _loadUserPhotoDirs();
        const target = list.find(p => p.subdir === subdir);
        if (!target) return;
        UIUtils.confirm(`"${target.name}" (${subdir}) 폴더 항목을 삭제하시겠습니까? (디스크의 실제 파일은 삭제되지 않습니다)`, async () => {
            const next = list.filter(p => p.subdir !== subdir);
            await _saveUserPhotoDirs(next);
            UIUtils.toast('폴더 항목이 삭제되었습니다.', 'success');
            loadImageStoragePolicy();
        });
    }

    async function saveImageStoragePolicy() {
        const inputEl = document.getElementById('sysNasUploadDirInput');
        const nasUploadDir = (inputEl?.value || '').trim();
        try {
            const nasCfg = await ApiClient.getNasConfig();
            await ApiClient.saveNasConfig({
                nasDir: nasCfg.nasDir || '',
                keepCount: nasCfg.keepCount || 365,
                nasUploadDir
            });
            UIUtils.toast('사진 저장 경로가 저장되었습니다.', 'success');
            loadImageStoragePolicy();
        } catch (e) {
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    async function createAllPhotoDirs() {
        const userDirs = await _loadUserPhotoDirs();
        const subdirs = [...PHOTO_PROCESSES.map(p => p.subdir), ...userDirs.map(p => p.subdir)];
        try {
            UIUtils.toast('폴더 생성 중...', 'info');
            const result = await ApiClient.mkdirPhotos(subdirs);
            const msg = `${result.created}/${result.total}개 폴더 생성 완료 (기본경로: ${result.baseDir})`;
            UIUtils.toast(msg, result.created === result.total ? 'success' : 'warning');
            if (result.results) {
                const failed = result.results.filter(r => !r.ok);
                if (failed.length) {
                    console.warn('폴더 생성 실패:', failed);
                }
            }
            loadImageStoragePolicy();
        } catch (e) {
            UIUtils.toast('폴더 생성 실패: ' + e.message, 'error');
        }
    }

    async function refreshSystemInfo() {
        const area = document.getElementById('sysInfoArea');
        if (!area) return;

        // 로딩 스피너 표시
        area.innerHTML = `
            <div style="display:flex;align-items:center;gap:10px;padding:20px;
                        color:var(--text-muted);font-size:0.88rem;">
                <span class="material-symbols-outlined" style="animation:spin 1s linear infinite;font-size:20px;">sync</span>
                서버 상태를 가져오는 중…
            </div>
            <style>@keyframes spin{to{transform:rotate(360deg)}}</style>
        `;

        let d;
        try {
            d = await ApiClient.getSystemInfo();
        } catch(err) {
            area.innerHTML = `
                <div style="padding:16px;background:rgba(239,68,68,0.07);border:1px solid rgba(239,68,68,0.3);
                            border-radius:8px;color:#dc2626;font-size:0.85rem;margin-bottom:20px;">
                    <span class="material-symbols-outlined" style="vertical-align:middle;margin-right:6px;">error</span>
                    서버 상태 조회 실패: ${err.message || err}
                </div>`;
            return;
        }

        // ── 메모리 카드 ──────────────────────────────────────────────
        const memUsedPct = d.mem.total ? (d.mem.used / d.mem.total * 100) : 0;
        const memCard = _sysCard('memory', 'RAM',
            _row('전체', _fmtBytes(d.mem.total)) +
            _row('사용', _fmtBytes(d.mem.used)) +
            _row('여유', _fmtBytes(d.mem.free)) +
            _gauge(memUsedPct)
        );

        // ── CPU 카드 ─────────────────────────────────────────────────
        const la = d.cpu.loadAvg || [0, 0, 0];
        const cpuCard = _sysCard('developer_board', 'CPU',
            _row('모델', `<span style="font-size:0.75rem;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block;">${d.cpu.model}</span>`) +
            _row('코어 수', `${d.cpu.count}개`) +
            _row('부하 (1/5/15m)', `${la[0].toFixed(2)} / ${la[1].toFixed(2)} / ${la[2].toFixed(2)}`) +
            _gauge(d.cpu.usagePct)
        );

        // ── 디스크 카드 ──────────────────────────────────────────────
        const diskPct = d.disk ? parseFloat(d.disk.usePct) : 0;
        const diskCard = _sysCard('storage', '디스크 (/)',
            d.disk
                ? _row('전체', d.disk.total) +
                  _row('사용', d.disk.used) +
                  _row('여유', d.disk.avail) +
                  _gauge(diskPct)
                : '<span style="color:var(--text-muted);font-size:0.82rem;">정보 없음</span>'
        );

        let nas = d.nas || null;
        if (!nas && typeof ApiClient !== 'undefined' && ApiClient.getNasConfig) {
            try {
                const cfg = await ApiClient.getNasConfig();
                nas = {
                    configured: !!(cfg?.nasDir),
                    mounted: false,
                    writable: false,
                    path: cfg?.nasDir || '',
                    keepCount: cfg?.keepCount || '',
                    disk: null,
                    legacyOnly: true
                };
            } catch (_) {
                nas = { configured: false, mounted: false, writable: false, path: '', keepCount: '', disk: null, legacyOnly: true };
            }
        }
        nas = nas || {};
        const nasPct = nas.disk ? parseFloat(nas.disk.usePct) : 0;
        const nasStatusText = nas.legacyOnly ? '상태 조회 미지원' : !nas.configured ? '미설정' : nas.mounted ? (nas.writable ? '정상' : '쓰기 불가') : '마운트 안 됨';
        const nasStatusColor = nas.mounted && nas.writable ? '#22c55e' : '#ef4444';
        const nasCard = _sysCard('cloud_sync', 'NAS 저장소',
            `<div style="display:flex;align-items:center;padding:4px 0;border-bottom:1px solid var(--border-color);font-size:0.82rem;">
                 ${_statusDot(nas.mounted && nas.writable)}<span style="color:var(--text-muted);">상태</span>
                 <span style="margin-left:auto;font-weight:600;color:${nasStatusColor};">${nasStatusText}</span>
             </div>` +
            _row('경로', `<span style="font-size:0.72rem;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block;">${nas.path || '-'}</span>`) +
            (nas.disk
                ? _row('전체', nas.disk.total) +
                  _row('사용', nas.disk.used) +
                  _row('여유', nas.disk.avail) +
                  _gauge(nasPct)
                : _row('용량', nas.legacyOnly ? '서버 배포 후 표시' : '정보 없음')) +
            _row('보관 개수', `${nas.keepCount || '-'}개`)
        );

        // ── DB / API 카드 ─────────────────────────────────────────────
        const dbOk  = d.db?.ok;
        const apiOk = true; // 여기까지 왔으면 API는 정상
        const nodeRss = _fmtBytes(d.process?.rss);
        const dbCard = _sysCard('database', 'MariaDB / API',
            `<div style="display:flex;align-items:center;padding:4px 0;border-bottom:1px solid var(--border-color);font-size:0.82rem;">
                 ${_statusDot(apiOk)}<span style="color:var(--text-muted);">API 서버</span>
                 <span style="margin-left:auto;font-weight:600;color:#22c55e;">정상</span>
             </div>` +
            `<div style="display:flex;align-items:center;padding:4px 0;border-bottom:1px solid var(--border-color);font-size:0.82rem;">
                 ${_statusDot(dbOk)}<span style="color:var(--text-muted);">MariaDB</span>
                 <span style="margin-left:auto;font-weight:600;color:${dbOk ? '#22c55e' : '#ef4444'};">
                     ${dbOk ? '정상' : '오류'}${dbOk && d.db.latency != null ? ` (${d.db.latency}ms)` : ''}
                 </span>
             </div>` +
            (d.db?.version ? _row('DB 버전', d.db.version) : '') +
            _row('Node.js RSS', nodeRss) +
            _row('서버 업타임', _fmtUptime(d.uptime?.node)) +
            _row('OS 업타임', _fmtUptime(d.uptime?.system))
        );

        // ── OS 정보 배너 ─────────────────────────────────────────────
        const osBanner = `
            <div style="display:flex;gap:20px;flex-wrap:wrap;padding:10px 16px;
                        background:var(--bg-secondary);border-radius:8px;margin-bottom:16px;
                        font-size:0.8rem;color:var(--text-secondary);">
                <span><strong>호스트</strong>: ${d.os?.hostname || '-'}</span>
                <span><strong>OS</strong>: ${d.os?.platform || '-'} ${d.os?.release || ''}</span>
                <span><strong>아키텍처</strong>: ${d.os?.arch || '-'}</span>
                <span style="margin-left:auto;color:var(--text-muted);">
                    조회 시각: ${new Date(d.timestamp).toLocaleTimeString('ko-KR')}
                </span>
            </div>`;

        area.innerHTML = osBanner +
            `<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:20px;">
                ${memCard}${cpuCard}${diskCard}${nasCard}${dbCard}
             </div>`;
    }

    async function saveApiBase() {
        const inputEl = document.getElementById('sysApiBaseInput');
        const val = (inputEl ? inputEl.value : '').trim().replace(/\/$/, '');
        try {
            if (val) {
                localStorage.setItem(API_BASE_LS_KEY, val);
                window.__MES_API_BASE__ = val;
                UIUtils.toast(`API 서버 URL이 저장되었습니다. 새로고침합니다…`, 'success');
            } else {
                localStorage.removeItem(API_BASE_LS_KEY);
                delete window.__MES_API_BASE__;
                UIUtils.toast('API 서버 URL이 초기화되었습니다(자동). 새로고침합니다…', 'success');
            }
            setTimeout(() => location.reload(), 1200);
        } catch(e) {
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    function clearApiBase() {
        try { localStorage.removeItem(API_BASE_LS_KEY); } catch (e) {}
        delete window.__MES_API_BASE__;
        const inputEl = document.getElementById('sysApiBaseInput');
        if (inputEl) inputEl.value = '';
        const statusEl = document.getElementById('sysApiBaseStatus');
        if (statusEl) statusEl.textContent = 'API 서버 URL 초기화됨 — 저장 후 새로고침하세요.';
        UIUtils.toast('초기화되었습니다. "저장 후 새로고침"을 눌러 적용하세요.', 'info');
    }

    // ── 범용 일괄 수정 ────────────────────────────────────────────────
    const _BULK_TEXT_FIELDS = [
        'carModel','partName','color','customer','supplier','supplierName',
        'process1','process2','process3','process4','process5','process6',
        'lotNo','note','remark','name','type','status','unit','packUnit',
        'material','standard','spec','location','manager','inspector'
    ];

    const _STORE_LABEL = {
        products:'제품 마스터', defect_types:'불량유형', paint_materials:'도료 마스터',
        injection_materials:'사출자재', raw_materials:'원재료',
        production_plans:'생산계획', injection_inspections:'사출 수입검사',
        injection_inventory:'사출 창고', paint_incoming_inspections:'도료 수입검사',
        paint_inventory:'도료 창고', painting_incoming:'도장 입고',
        painting_work:'도장 작업', painting_inspections:'도장 검사',
        painting_outgoing:'도장 출고', shipping_standby:'출하대기',
        shipping_inspections:'출하검사', product_inventory:'제품 창고',
        product_outgoing:'제품 출고', sales_delivery:'납품관리',
        sales_delivery_plan:'납품계획', jig_master:'JIG 마스터',
        prod_conditions:'작업조건', prod_standards:'제조표준'
    };

    const _FIELD_LABEL = {
        carModel:'차종', partName:'품명', color:'컬러', customer:'납품처',
        supplier:'공급사', supplierName:'공급사명', process1:'공정1',
        process2:'공정2', process3:'공정3', process4:'공정4',
        process5:'공정5', process6:'공정6', lotNo:'LOT번호',
        note:'비고', remark:'비고2', name:'이름/품명', type:'유형',
        status:'상태', unit:'단위', packUnit:'포장단위',
        material:'재질', standard:'규격', spec:'사양',
        location:'위치', manager:'담당자', inspector:'검사자'
    };

    let _bulkHits = []; // 조회 결과 캐시

    function _getBulkInputs() {
        const from  = (document.getElementById('bulkReplaceFrom')?.value || '').trim();
        const to    = (document.getElementById('bulkReplaceTo')?.value  ?? '').trim();
        const field = document.getElementById('bulkReplaceField')?.value || '*';
        const mode  = document.getElementById('bulkReplaceMode')?.value  || 'exact';
        return { from, to, field, mode };
    }

    function _bulkScan({ from, field, mode }) {
        if (!from) return [];
        const allStores = Object.values(DB.STORES);
        const hits = [];
        for (const storeName of allStores) {
            try {
                const records = Storage.getAll(storeName) || [];
                for (const rec of records) {
                    const fields = field === '*' ? _BULK_TEXT_FIELDS : [field];
                    for (const f of fields) {
                        const val = rec[f];
                        if (val == null || typeof val !== 'string' || !val.trim()) continue;
                        const matched = mode === 'exact' ? val === from : val.includes(from);
                        if (matched) {
                            // 레코드 식별용 컨텍스트 수집
                            const ctx = [
                                rec.date || rec.inspDate || '',
                                rec.carModel && f !== 'carModel' ? rec.carModel : '',
                                rec.partName && f !== 'partName' ? rec.partName : '',
                                rec.color   && f !== 'color'    ? rec.color    : ''
                            ].filter(Boolean).join(' / ');
                            hits.push({ storeName, id: rec.id, field: f, oldVal: val, ctx });
                        }
                    }
                }
            } catch (_) {}
        }
        return hits;
    }

    function _calcNewVal(oldVal, from, to, mode) {
        return mode === 'exact' ? to : oldVal.replaceAll(from, to);
    }

    function previewBulkReplace() {
        const inputs = _getBulkInputs();
        const resultEl = document.getElementById('bulkReplaceResult');
        const barEl    = document.getElementById('bulkReplaceBar');
        if (!inputs.from) { UIUtils.toast('검색어를 입력하세요.', 'warning'); return; }

        _bulkHits = _bulkScan(inputs);

        if (!_bulkHits.length) {
            if (barEl) barEl.style.display = 'none';
            resultEl.innerHTML = `
                <div style="padding:12px 16px;background:var(--bg-secondary);border-radius:8px;
                            font-size:0.87rem;color:var(--text-muted);display:flex;align-items:center;gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;">search_off</span>
                    "<strong>${_esc(inputs.from)}</strong>" — 일치하는 데이터가 없습니다.
                </div>`;
            return;
        }

        // 변경 바 표시 (바꿀 값 초기화)
        if (barEl) { barEl.style.display = 'block'; }
        const toEl = document.getElementById('bulkReplaceTo');
        if (toEl) toEl.value = '';

        const rows = _bulkHits.map((h, i) => {
            const storeLabel = _STORE_LABEL[h.storeName] || h.storeName;
            const fieldLabel = _FIELD_LABEL[h.field]    || h.field;
            // 검색어 하이라이트
            const highlighted = _esc(h.oldVal).replace(
                new RegExp(_escRegex(_esc(inputs.from)), 'gi'),
                m => `<mark style="background:rgba(251,191,36,0.45);border-radius:2px;padding:0 1px;">${m}</mark>`
            );
            return `
                <tr id="bulkRow_${i}" style="border-bottom:1px solid var(--border-color);">
                    <td style="padding:7px 8px;text-align:center;">
                        <input type="checkbox" class="bulk-row-chk" data-idx="${i}" checked
                            style="width:15px;height:15px;cursor:pointer;accent-color:var(--accent-blue);">
                    </td>
                    <td style="padding:7px 8px;font-size:0.8rem;color:var(--text-muted);white-space:nowrap;">${_esc(storeLabel)}</td>
                    <td style="padding:7px 8px;font-size:0.8rem;white-space:nowrap;">
                        <span style="background:var(--bg-secondary);padding:2px 7px;border-radius:4px;font-size:0.75rem;">${_esc(fieldLabel)}</span>
                    </td>
                    <td style="padding:7px 8px;font-size:0.8rem;color:var(--text-muted);max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${_esc(h.ctx)}">${_esc(h.ctx) || '-'}</td>
                    <td style="padding:7px 8px;">${highlighted}</td>
                    <td style="padding:7px 4px;text-align:center;color:var(--text-muted);font-size:0.9rem;">→</td>
                    <td style="padding:5px 6px;">
                        <input type="text" class="form-input bulk-new-val" data-idx="${i}" data-old="${_esc(h.oldVal)}"
                            value=""
                            placeholder="바꿀 값"
                            style="font-size:0.85rem;padding:3px 8px;height:28px;min-width:110px;
                                   color:var(--accent-green);font-weight:600;border-color:rgba(16,185,129,0.35);">
                    </td>
                </tr>`;
        }).join('');

        resultEl.innerHTML = `
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
                <span class="material-symbols-outlined" style="font-size:17px;color:var(--accent-blue);">list_alt</span>
                <span style="font-size:0.88rem;font-weight:600;">
                    "<strong style="color:var(--accent-blue);">${_esc(inputs.from)}</strong>"
                    — 총 <strong style="color:var(--accent-blue);">${_bulkHits.length}건</strong> 발견
                </span>
                <span style="font-size:0.78rem;color:var(--text-muted);">(바꿀 값을 입력 후 변경하세요)</span>
            </div>
            <div style="border-radius:8px;border:1px solid var(--border-color);overflow:hidden;">
                <div style="max-height:420px;overflow-y:auto;">
                    <table style="width:100%;border-collapse:collapse;">
                        <thead style="background:linear-gradient(180deg,#f1f5f9,#e8ecf1);position:sticky;top:0;z-index:2;">
                            <tr>
                                <th style="padding:7px 8px;text-align:center;border-bottom:1px solid var(--border-color);width:34px;">
                                    <input type="checkbox" id="bulkChkAll" checked
                                        onchange="SettingsModule.bulkCheckAll(this.checked)"
                                        style="width:15px;height:15px;cursor:pointer;accent-color:var(--accent-blue);">
                                </th>
                                <th style="padding:7px 8px;font-size:0.78rem;text-align:left;border-bottom:1px solid var(--border-color);">스토어</th>
                                <th style="padding:7px 8px;font-size:0.78rem;text-align:left;border-bottom:1px solid var(--border-color);">필드</th>
                                <th style="padding:7px 8px;font-size:0.78rem;text-align:left;border-bottom:1px solid var(--border-color);">레코드 정보</th>
                                <th style="padding:7px 8px;font-size:0.78rem;text-align:left;border-bottom:1px solid var(--border-color);">현재 값 (검색어 강조)</th>
                                <th style="padding:7px 2px;border-bottom:1px solid var(--border-color);width:18px;"></th>
                                <th style="padding:7px 8px;font-size:0.78rem;text-align:left;border-bottom:1px solid var(--border-color);">바꿀 값 <span style="font-weight:400;color:var(--text-muted);">(행별 개별 수정 가능)</span></th>
                            </tr>
                        </thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </div>
            <div id="bulkApplyResult" style="margin-top:10px;"></div>`;
    }

    function _escRegex(s) {
        return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    // 상단 "바꿀 값" 입력 시 모든 행에 자동 반영
    function applyGlobalNewVal(val) {
        const from  = (document.getElementById('bulkReplaceFrom')?.value || '').trim();
        const mode  = document.getElementById('bulkReplaceMode')?.value || 'contains';
        document.querySelectorAll('.bulk-new-val').forEach(el => {
            const oldVal = el.dataset.old || '';
            el.value = mode === 'exact' ? val : oldVal.replaceAll(from, val);
        });
    }

    function bulkCheckAll(checked) {
        document.querySelectorAll('.bulk-row-chk').forEach(el => el.checked = checked);
        const all = document.getElementById('bulkChkAll');
        if (all) all.checked = checked;
    }

    async function executeBulkReplace() {
        const resultEl = document.getElementById('bulkApplyResult') || document.getElementById('bulkReplaceResult');

        // 체크된 행의 idx와 새 값 수집
        const selected = [];
        document.querySelectorAll('.bulk-row-chk:checked').forEach(chk => {
            const idx = parseInt(chk.dataset.idx, 10);
            const newValEl = document.querySelector(`.bulk-new-val[data-idx="${idx}"]`);
            const newVal = newValEl ? newValEl.value : '';
            // 바꿀 값이 비어있으면 변경 대상에서 제외
            if (_bulkHits[idx] && newVal.trim() !== '') selected.push({ hit: _bulkHits[idx], newVal });
            else if (_bulkHits[idx] && newVal.trim() === '') { /* 빈 값 경고를 위해 포함하지 않음 */ }
        });

        const emptyCount = document.querySelectorAll('.bulk-row-chk:checked').length - selected.length;
        if (emptyCount > 0 && selected.length === 0) {
            UIUtils.toast(`바꿀 값을 입력하세요. (${emptyCount}건 모두 비어 있음)`, 'warning'); return;
        }
        if (!selected.length) { UIUtils.toast('수정할 항목을 선택하거나 바꿀 값을 입력하세요.', 'warning'); return; }

        UIUtils.confirm(
            `선택한 ${selected.length}건을 수정합니다.\n계속하시겠습니까?`,
            async () => {
                let done = 0, fail = 0;
                // 같은 레코드에 여러 필드가 선택된 경우 묶기
                const recMap = {};
                for (const { hit, newVal } of selected) {
                    const key = `${hit.storeName}||${hit.id}`;
                    if (!recMap[key]) recMap[key] = { storeName: hit.storeName, id: hit.id, changes: {} };
                    recMap[key].changes[hit.field] = newVal;
                }
                for (const { storeName, id, changes } of Object.values(recMap)) {
                    try {
                        const rec = Storage.getById(storeName, id);
                        if (rec) {
                            await Storage.update(storeName, id, { ...rec, ...changes });
                            done++;
                        }
                    } catch (_) { fail++; }
                }
                const msg = `${done}건 수정 완료${fail ? ` / ${fail}건 실패` : ''}.`;
                const color = fail ? 'var(--accent-red)' : 'var(--accent-green)';
                const bg    = fail ? 'rgba(239,68,68,0.08)' : 'rgba(16,185,129,0.08)';
                const icon  = fail ? 'warning' : 'check_circle';
                if (resultEl) resultEl.innerHTML = `
                    <div style="padding:10px 14px;background:${bg};border-radius:8px;
                                font-size:0.88rem;font-weight:600;color:${color};
                                display:flex;align-items:center;gap:8px;">
                        <span class="material-symbols-outlined" style="font-size:18px;">${icon}</span>${msg}
                    </div>`;
                UIUtils.toast(msg, fail ? 'warning' : 'success');
                // 수정된 행 시각적 처리
                document.querySelectorAll('.bulk-row-chk:checked').forEach(chk => {
                    const row = document.getElementById(`bulkRow_${chk.dataset.idx}`);
                    if (row) row.style.background = 'rgba(16,185,129,0.07)';
                });
                _bulkHits = []; // 캐시 초기화
            }
        );
    }

    function migrateProcessNames() {
        UIUtils.confirm('기존 제품 정보의 공정명을 일괄 수정하시겠습니까?\n• 도장A → 도장-A, 도장B → 도장-B\n• 검사 / 외관검사 → 외관 검사\n• 외관+각인검사 → 외관+각인 검사', async () => {
            const products = Storage.getAll(PRODUCTS_STORE) || [];
            let updatedCount = 0;

            for (const product of products) {
                let hasChanges = false;

                // 모든 process 필드 확인 및 변경
                for (let i = 1; i <= 4; i++) {
                    const processKey = `process${i}`;
                    if (product[processKey]) {
                        const oldValue = product[processKey];
                        // 공정명 변경
                        let newValue = oldValue
                            .replace(/도장A\b/g, '도장-A')      // 도장A → 도장-A
                            .replace(/도장B\b/g, '도장-B')      // 도장B → 도장-B
                            .replace(/^검사$/g, '외관 검사')          // 검사 → 외관 검사
                            .replace(/^외관검사$/g, '외관 검사')      // 외관검사 → 외관 검사 (기존 데이터 호환)
                            .replace(/^외관\+각인검사$/g, '외관+각인 검사'); // 외관+각인검사 → 외관+각인 검사

                        if (newValue !== oldValue) {
                            product[processKey] = newValue;
                            hasChanges = true;
                        }
                    }
                }

                // 변경사항이 있으면 저장
                if (hasChanges) {
                    await Storage.update(PRODUCTS_STORE, product.id, product);
                    updatedCount++;
                }
            }

            // 메모리 캐시 새로고침
            await Storage.init();

            UIUtils.toast(`${updatedCount}개의 제품 정보가 업데이트되었습니다.`, 'success');
            renderTabContent();
        });
    }

    async function migrateSupplierName() {
        const FROM = '화인칼라테크';
        const TO   = '화인컬러테크';
        UIUtils.confirm(`"${FROM}" → "${TO}" 으로 일괄 수정합니까?\n도료 마스터 및 수입검사 기록이 모두 변경됩니다.`, async () => {
            let count = 0;

            // 도료 마스터
            const paints = Storage.getAll(DB.STORES.PAINT_MATERIALS) || [];
            for (const p of paints) {
                if (p.supplier === FROM) {
                    await Storage.update(DB.STORES.PAINT_MATERIALS, p.id, { ...p, supplier: TO });
                    count++;
                }
            }

            // 도료 수입검사 기록
            const inspections = Storage.getAll(DB.STORES.PAINT_INCOMING_INSPECTIONS) || [];
            for (const i of inspections) {
                if (i.supplier === FROM) {
                    await Storage.update(DB.STORES.PAINT_INCOMING_INSPECTIONS, i.id, { ...i, supplier: TO });
                    count++;
                }
            }

            UIUtils.toast(`완료 — ${count}건 수정 (${FROM} → ${TO})`, 'success');
            renderTabContent();
        });
    }

    async function migrateExpDates() {
        UIUtils.confirm('도료 수입검사 기록의 유효기간을 재계산합니까?\n제조일자 + 유효기한으로 유효기간을 다시 계산하고,\n도료 창고 재고의 유효기간도 함께 갱신됩니다.', async () => {
            // shelfLife 문자열 → 개월 수
            function _parseMonths(val) {
                if (!val) return 12;
                const s = String(val).trim();
                const y = s.match(/(\d+)\s*년/);
                const m = s.match(/(\d+)\s*개월/);
                const n = s.match(/^(\d+)$/);
                if (y) return parseInt(y[1]) * 12;
                if (m) return parseInt(m[1]);
                if (n) return parseInt(n[1]);
                return 12;
            }
            // 날짜 + 개월
            function _addMonths(dateStr, months) {
                const d = new Date(dateStr);
                d.setMonth(d.getMonth() + months);
                return d.toISOString().slice(0, 10);
            }

            const inspections = Storage.getAll(DB.STORES.PAINT_INCOMING_INSPECTIONS) || [];
            const inventory   = Storage.getAll(DB.STORES.PAINT_INVENTORY) || [];

            // inspectionId → correct expDate 맵
            const expMap = {};
            let inspCount = 0;

            for (const insp of inspections) {
                if (!insp.mfgDate || !insp.shelfLife) continue;
                const months  = _parseMonths(insp.shelfLife);
                const correct = _addMonths(insp.mfgDate, months);
                if (insp.expDate === correct) continue;
                expMap[insp.id] = correct;
                await Storage.update(DB.STORES.PAINT_INCOMING_INSPECTIONS, insp.id, { ...insp, expDate: correct });
                inspCount++;
            }

            // 도료 창고 재고도 갱신
            let invCount = 0;
            for (const row of inventory) {
                if (!row.sourceInspectionId) continue;
                const correct = expMap[row.sourceInspectionId];
                if (!correct || row.expDate === correct) continue;
                await Storage.update(DB.STORES.PAINT_INVENTORY, row.id, { ...row, expDate: correct });
                invCount++;
            }

            await Storage.init();
            UIUtils.toast(`유효기간 재계산 완료 — 수입검사 ${inspCount}건, 창고재고 ${invCount}건 수정`, 'success');
        });
    }

    // ══════════════════════════════════════════════════════════════════
    // 제조 공정 관리 탭
    // ══════════════════════════════════════════════════════════════════

    async function _loadProcessTypes() {
        try {
            const saved = await Storage.getConfigValue(PROCESS_CONFIG_KEY);
            if (Array.isArray(saved) && saved.length > 0) _processTypes = saved;
        } catch(e) {}
        // '도장(A)'/'도장(B)' 로 잘못 등록/수정된 항목을 '도장-A'/'도장-B' 로 자동 교정.
        // 도료 자동매핑·재공품 LOT 판정·PFMEA 그룹핑 등 다수 기능이 하이픈 표기에 의존한다.
        {
            const seen = new Set();
            const normalized = [];
            let changed = false;
            _processTypes.forEach(p => {
                const n = _normalizeProcessAlias(p);
                if (n !== p) changed = true;
                if (seen.has(n)) { changed = true; return; }
                seen.add(n);
                normalized.push(n);
            });
            if (changed) {
                _processTypes = normalized;
                try { await _saveProcessTypes(); } catch(e) {}
            }
        }
        try {
            const savedSub = await Storage.getConfigValue(SUB_PROCESS_CONFIG_KEY);
            if (savedSub && typeof savedSub === 'object' && !Array.isArray(savedSub)) {
                _subProcessTypes = savedSub;
            } else {
                // 기본값 복사 (새 설치 또는 첫 로드)
                _subProcessTypes = JSON.parse(JSON.stringify(DEFAULT_SUB_PROCESS_TYPES));
            }
        } catch(e) {
            _subProcessTypes = JSON.parse(JSON.stringify(DEFAULT_SUB_PROCESS_TYPES));
        }
        // '도장(A)'/'도장(B)' 세부 공정 키도 '도장-A'/'도장-B' 로 병합 (커스텀 세부공정 보존)
        ['도장(A)', '도장(B)'].forEach(alias => {
            if (!_subProcessTypes[alias]) return;
            const canonical = _normalizeProcessAlias(alias);
            if (!_subProcessTypes[canonical] || !_subProcessTypes[canonical].length) {
                _subProcessTypes[canonical] = _subProcessTypes[alias];
            }
            delete _subProcessTypes[alias];
        });
        // 현재 주공정 중 세부 공정 키가 없으면 빈 배열로 초기화
        _processTypes.forEach(p => {
            if (!_subProcessTypes[p]) _subProcessTypes[p] = [];
        });
        // 초기 선택 주공정
        if (!_selectedMainForSub || !_processTypes.includes(_selectedMainForSub)) {
            _selectedMainForSub = _processTypes[0] || '';
        }
    }

    async function _saveProcessTypes() {
        await Storage.setConfigValue(PROCESS_CONFIG_KEY, _processTypes);
    }

    async function _saveSubProcessTypes() {
        await Storage.setConfigValue(SUB_PROCESS_CONFIG_KEY, _subProcessTypes);
    }

    function renderProcessTab(el) {
        el.innerHTML = `
            <div style="display:grid;grid-template-columns:1fr 1.6fr;gap:20px;align-items:start;">

                <!-- ① 주공정 카드 -->
                <div class="card">
                    <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;">
                        <h4 style="margin:0;font-size:0.95rem;display:flex;align-items:center;gap:6px;">
                            <span class="material-symbols-outlined" style="font-size:18px;">account_tree</span>
                            주공정 관리
                        </h4>
                        <button class="btn btn-primary btn-sm" onclick="SettingsModule.openAddProcessModal()">
                            <span class="material-symbols-outlined">add</span> 추가
                        </button>
                    </div>
                    <div class="card-body">
                        <p style="font-size:0.8rem;color:var(--text-muted);margin-bottom:12px;">
                            제품 정보의 <strong>제조 공정</strong> 선택 항목을 관리합니다.
                        </p>
                        <div id="processTypeList">
                            ${_renderProcessList()}
                        </div>
                        <div style="margin-top:12px;padding:8px 12px;
                                    background:rgba(59,130,246,0.06);border-radius:8px;
                                    font-size:0.78rem;color:var(--text-muted);">
                            <span class="material-symbols-outlined" style="font-size:13px;vertical-align:middle;">info</span>
                            공정 변경 시 기존 저장된 값은 자동 변경되지 않습니다.
                        </div>
                    </div>
                </div>

                <!-- ② 세부 공정 카드 -->
                <div class="card">
                    <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;">
                        <h4 style="margin:0;font-size:0.95rem;display:flex;align-items:center;gap:6px;">
                            <span class="material-symbols-outlined" style="font-size:18px;">device_hub</span>
                            세부 공정 관리
                        </h4>
                        <button class="btn btn-primary btn-sm" onclick="SettingsModule.openAddSubProcessModal()">
                            <span class="material-symbols-outlined">add</span> 추가
                        </button>
                    </div>
                    <div class="card-body">
                        <p style="font-size:0.8rem;color:var(--text-muted);margin-bottom:12px;">
                            주공정별 <strong>세부 공정(스테이션)</strong>을 관리합니다.
                            CP 관리계획서의 공정 명칭과 일치해야 합니다.
                        </p>
                        <!-- 주공정 탭 선택 -->
                        <div id="subProcMainTabs" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px;">
                            ${_renderMainProcTabs()}
                        </div>
                        <!-- 세부 공정 목록 -->
                        <div id="subProcessList">
                            ${_renderSubProcessList()}
                        </div>
                        <div style="margin-top:12px;padding:8px 12px;
                                    background:rgba(16,185,129,0.06);border-radius:8px;
                                    font-size:0.78rem;color:var(--text-muted);">
                            <span class="material-symbols-outlined" style="font-size:13px;vertical-align:middle;">info</span>
                            세부 공정명은 관리계획서(CP)의 공정 스테이션 명칭과 일치시켜 주세요.
                        </div>
                    </div>
                </div>

            </div>
        `;
    }

    function _renderProcessList() {
        if (_processTypes.length === 0) {
            return `<p style="color:var(--text-muted);text-align:center;padding:30px;">
                        등록된 공정이 없습니다. 공정 추가 버튼으로 추가하세요.
                    </p>`;
        }
        return `
            <div style="display:flex;flex-direction:column;gap:6px;max-width:600px;">
                ${_processTypes.map((proc, idx) => `
                    <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;
                                background:var(--bg-secondary);border-radius:8px;
                                border:1px solid var(--border-color);">
                        <span style="display:flex;flex-direction:column;gap:1px;">
                            <button onclick="SettingsModule.moveProcess(${idx}, -1)"
                                    title="위로"
                                    style="background:none;border:none;cursor:pointer;
                                           color:${idx === 0 ? 'var(--border-color)' : 'var(--text-muted)'};
                                           padding:0;line-height:1;font-size:13px;"
                                    ${idx === 0 ? 'disabled' : ''}>▲</button>
                            <button onclick="SettingsModule.moveProcess(${idx}, 1)"
                                    title="아래로"
                                    style="background:none;border:none;cursor:pointer;
                                           color:${idx === _processTypes.length - 1 ? 'var(--border-color)' : 'var(--text-muted)'};
                                           padding:0;line-height:1;font-size:13px;"
                                    ${idx === _processTypes.length - 1 ? 'disabled' : ''}>▼</button>
                        </span>
                        <span style="font-size:0.8rem;color:var(--text-muted);width:22px;
                                     text-align:right;flex-shrink:0;">${idx + 1}</span>
                        <span style="flex:1;font-weight:600;font-size:0.92rem;
                                     color:var(--text-primary);">${proc}</span>
                        <button class="btn btn-sm btn-outline"
                                onclick="SettingsModule.editProcess(${idx})">수정</button>
                        <button class="btn btn-sm"
                                style="background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;"
                                onclick="SettingsModule.removeProcess(${idx})">삭제</button>
                    </div>
                `).join('')}
            </div>
        `;
    }

    function _refreshProcessList() {
        const el = document.getElementById('processTypeList');
        if (el) el.innerHTML = _renderProcessList();
        // 주공정 탭도 갱신
        const tabEl = document.getElementById('subProcMainTabs');
        if (tabEl) tabEl.innerHTML = _renderMainProcTabs();
        _refreshSubProcessList();
    }

    // ── 세부 공정 렌더링 ──────────────────────────────────────────────

    function _renderMainProcTabs() {
        if (_processTypes.length === 0) return '';
        // 선택된 주공정이 현재 목록에 없으면 첫 번째로 재설정
        if (!_processTypes.includes(_selectedMainForSub)) {
            _selectedMainForSub = _processTypes[0];
        }
        return _processTypes.map(p => {
            const isActive = p === _selectedMainForSub;
            const subCnt   = (_subProcessTypes[p] || []).length;
            return `
                <button onclick="SettingsModule.selectMainForSub('${p.replace(/'/g, "\\'")}')"
                        style="padding:5px 12px;border-radius:20px;border:1px solid;font-size:0.8rem;
                               cursor:pointer;display:flex;align-items:center;gap:5px;
                               background:${isActive ? 'var(--accent-blue)' : 'transparent'};
                               color:${isActive ? '#fff' : 'var(--text-primary)'};
                               border-color:${isActive ? 'var(--accent-blue)' : 'var(--border-color)'};">
                    ${p}
                    <span style="font-size:0.72rem;padding:1px 5px;border-radius:10px;
                                 background:${isActive ? 'rgba(255,255,255,0.25)' : 'var(--bg-secondary)'};
                                 color:${isActive ? '#fff' : 'var(--text-muted)'};">${subCnt}</span>
                </button>`;
        }).join('');
    }

    function _renderSubProcessList() {
        const main = _selectedMainForSub;
        if (!main) return `<p style="color:var(--text-muted);text-align:center;padding:20px;">주공정을 선택하세요.</p>`;
        const subs = _subProcessTypes[main] || [];
        if (subs.length === 0) {
            return `<p style="color:var(--text-muted);text-align:center;padding:20px;">
                        등록된 세부 공정이 없습니다. <strong>추가</strong> 버튼으로 등록하세요.
                    </p>`;
        }
        return `
            <div style="display:flex;flex-direction:column;gap:5px;">
                ${subs.map((sub, idx) => `
                    <div style="display:flex;align-items:center;gap:8px;padding:8px 12px;
                                background:var(--bg-secondary);border-radius:8px;
                                border:1px solid var(--border-color);">
                        <span style="display:flex;flex-direction:column;gap:1px;">
                            <button onclick="SettingsModule.moveSubProcess(${idx}, -1)"
                                    style="background:none;border:none;cursor:pointer;
                                           color:${idx === 0 ? 'var(--border-color)' : 'var(--text-muted)'};
                                           padding:0;line-height:1;font-size:12px;"
                                    ${idx === 0 ? 'disabled' : ''}>▲</button>
                            <button onclick="SettingsModule.moveSubProcess(${idx}, 1)"
                                    style="background:none;border:none;cursor:pointer;
                                           color:${idx === subs.length - 1 ? 'var(--border-color)' : 'var(--text-muted)'};
                                           padding:0;line-height:1;font-size:12px;"
                                    ${idx === subs.length - 1 ? 'disabled' : ''}>▼</button>
                        </span>
                        <span style="font-size:0.78rem;color:var(--text-muted);width:20px;
                                     text-align:right;flex-shrink:0;">${idx + 1}</span>
                        <span style="flex:1;font-weight:600;font-size:0.88rem;
                                     color:var(--text-primary);">${sub}</span>
                        <button class="btn btn-sm btn-outline"
                                onclick="SettingsModule.editSubProcess(${idx})">수정</button>
                        <button class="btn btn-sm"
                                style="background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;"
                                onclick="SettingsModule.removeSubProcess(${idx})">삭제</button>
                    </div>
                `).join('')}
            </div>`;
    }

    function _refreshSubProcessList() {
        const el = document.getElementById('subProcessList');
        if (el) el.innerHTML = _renderSubProcessList();
        const tabEl = document.getElementById('subProcMainTabs');
        if (tabEl) tabEl.innerHTML = _renderMainProcTabs();
    }

    function selectMainForSub(mainProc) {
        _selectedMainForSub = mainProc;
        _refreshSubProcessList();
    }

    function openAddSubProcessModal() {
        const main = _selectedMainForSub;
        if (!main) { UIUtils.toast('먼저 주공정을 선택하세요.', 'warning'); return; }
        UIUtils.showModal(`세부 공정 추가 — ${main}`, `
            <div class="form-group">
                <label class="form-label">세부 공정명 <span style="color:red;">*</span></label>
                <input id="newSubProcessName" class="form-control" type="text"
                       placeholder="예: 로딩, 세척, 상도 스프레이" style="font-size:1rem;">
                <p style="font-size:0.8rem;color:var(--text-muted);margin-top:6px;">
                    CP 관리계획서의 스테이션 명칭과 일치하게 입력하세요.
                </p>
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.addSubProcess()">추가</button>
        `, 'sm');
        setTimeout(() => { const el = document.getElementById('newSubProcessName'); if(el) el.focus(); }, 80);
    }

    async function addSubProcess() {
        const name = (document.getElementById('newSubProcessName')?.value || '').trim();
        if (!name) { UIUtils.toast('세부 공정명을 입력하세요.', 'warning'); return; }
        const main = _selectedMainForSub;
        if (!main) { UIUtils.toast('주공정이 선택되지 않았습니다.', 'warning'); return; }
        if (!_subProcessTypes[main]) _subProcessTypes[main] = [];
        if (_subProcessTypes[main].includes(name)) {
            UIUtils.toast('이미 존재하는 세부 공정명입니다.', 'warning'); return;
        }
        _subProcessTypes[main].push(name);
        await _saveSubProcessTypes();
        UIUtils.closeModal();
        UIUtils.toast(`"${name}" 세부 공정이 추가되었습니다.`, 'success');
        _refreshSubProcessList();
    }

    function editSubProcess(idx) {
        const main = _selectedMainForSub;
        const current = (_subProcessTypes[main] || [])[idx] || '';
        UIUtils.showModal('세부 공정 수정', `
            <div class="form-group">
                <label class="form-label">세부 공정명</label>
                <input id="editSubProcessName" class="form-control" type="text"
                       value="${current}" style="font-size:1rem;">
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.updateSubProcess(${idx})">수정</button>
        `, 'sm');
        setTimeout(() => { const el = document.getElementById('editSubProcessName'); if(el) el.focus(); }, 80);
    }

    async function updateSubProcess(idx) {
        const name = (document.getElementById('editSubProcessName')?.value || '').trim();
        if (!name) { UIUtils.toast('세부 공정명을 입력하세요.', 'warning'); return; }
        const main = _selectedMainForSub;
        const subs = _subProcessTypes[main] || [];
        if (subs.includes(name) && subs[idx] !== name) {
            UIUtils.toast('이미 존재하는 세부 공정명입니다.', 'warning'); return;
        }
        subs[idx] = name;
        _subProcessTypes[main] = subs;
        await _saveSubProcessTypes();
        UIUtils.closeModal();
        UIUtils.toast('수정되었습니다.', 'success');
        _refreshSubProcessList();
    }

    async function removeSubProcess(idx) {
        const main = _selectedMainForSub;
        const subs = _subProcessTypes[main] || [];
        const name = subs[idx];
        UIUtils.confirm(`"${name}" 세부 공정을 삭제하시겠습니까?`, async () => {
            subs.splice(idx, 1);
            _subProcessTypes[main] = subs;
            await _saveSubProcessTypes();
            UIUtils.toast(`"${name}" 세부 공정이 삭제되었습니다.`, 'success');
            _refreshSubProcessList();
        });
    }

    async function moveSubProcess(idx, dir) {
        const main = _selectedMainForSub;
        const subs = _subProcessTypes[main] || [];
        const newIdx = idx + dir;
        if (newIdx < 0 || newIdx >= subs.length) return;
        [subs[idx], subs[newIdx]] = [subs[newIdx], subs[idx]];
        _subProcessTypes[main] = subs;
        await _saveSubProcessTypes();
        _refreshSubProcessList();
    }

    function openAddProcessModal() {
        UIUtils.showModal('공정 추가', `
            <div class="form-group">
                <label class="form-label">공정명 <span style="color:red;">*</span></label>
                <input id="newProcessName" class="form-control" type="text"
                       placeholder="예: 도장-C, 조립" style="font-size:1rem;">
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.addProcess()">추가</button>
        `, 'sm');
        setTimeout(() => { const el = document.getElementById('newProcessName'); if(el) el.focus(); }, 80);
    }

    async function addProcess() {
        const name = (document.getElementById('newProcessName')?.value || '').trim();
        if (!name) { UIUtils.toast('공정명을 입력하세요.', 'warning'); return; }
        if (_processTypes.includes(name)) { UIUtils.toast('이미 존재하는 공정명입니다.', 'warning'); return; }
        _processTypes.push(name);
        await _saveProcessTypes();
        UIUtils.closeModal();
        UIUtils.toast(`"${name}" 공정이 추가되었습니다.`, 'success');
        _refreshProcessList();
    }

    function editProcess(idx) {
        const current = _processTypes[idx] || '';
        UIUtils.showModal('공정 수정', `
            <div class="form-group">
                <label class="form-label">공정명</label>
                <input id="editProcessName" class="form-control" type="text"
                       value="${current}" style="font-size:1rem;">
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.updateProcess(${idx})">저장</button>
        `, 'sm');
        setTimeout(() => { const el = document.getElementById('editProcessName'); if(el) el.focus(); }, 80);
    }

    async function updateProcess(idx) {
        const name = (document.getElementById('editProcessName')?.value || '').trim();
        if (!name) { UIUtils.toast('공정명을 입력하세요.', 'warning'); return; }
        if (_processTypes.includes(name) && _processTypes[idx] !== name) {
            UIUtils.toast('이미 존재하는 공정명입니다.', 'warning'); return;
        }
        _processTypes[idx] = name;
        await _saveProcessTypes();
        UIUtils.closeModal();
        UIUtils.toast('수정되었습니다.', 'success');
        _refreshProcessList();
    }

    async function removeProcess(idx) {
        const name = _processTypes[idx];
        UIUtils.confirm(`"${name}" 공정을 삭제하시겠습니까?\n기존 제품 정보에 저장된 값은 변경되지 않습니다.`, async () => {
            _processTypes.splice(idx, 1);
            await _saveProcessTypes();
            UIUtils.toast(`"${name}" 공정이 삭제되었습니다.`, 'success');
            _refreshProcessList();
        });
    }

    async function moveProcess(idx, dir) {
        const newIdx = idx + dir;
        if (newIdx < 0 || newIdx >= _processTypes.length) return;
        [_processTypes[idx], _processTypes[newIdx]] = [_processTypes[newIdx], _processTypes[idx]];
        await _saveProcessTypes();
        _refreshProcessList();
    }

    function clearAllData() {
        UIUtils.confirm('⚠️ 정말로 모든 데이터를 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.', async () => {
            const stores = Object.values(DB.STORES).filter(s => s !== 'config');
            for (const storeName of stores) {
                if (storeName === DEFECTS_STORE) {
                    await _mutateDefectTypes(() => Storage.saveAll(storeName, []));
                } else {
                    await Storage.saveAll(storeName, []);
                }
            }
            await Storage.refresh();
            UIUtils.toast('모든 데이터가 초기화되었습니다.', 'success');
            renderTabContent();
        });
    }

    // ══════════════════════════════════════════════════════════════════
    // 사출자재 제작품목 ↔ 생산계획 품명 매칭 검토
    // ══════════════════════════════════════════════════════════════════

    /**
     * 문자열 유사도 계산 (0~1)
     * 정확 일치 → 1.0 / 포함 관계 → 0.85 / 공통 문자 비율 → 0~0.8
     */
    /**
     * 사출자재 검증 모달 열기
     * — 사출자재의 productIds ↔ 제품 정보의 연결 상태를 양방향으로 검증
     */
    function openMfgMatchingReview() {
        const mats     = Storage.getAll(INJECT_MAT_STORE) || [];
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];

        if (mats.length === 0) { UIUtils.toast('등록된 사출자재가 없습니다.', 'warning'); return; }

        // 제품 ID → 제품 객체 맵
        const prodMap = {};
        products.forEach(p => { prodMap[p.id] = p; });

        // 사출자재 productIds에 포함된 제품 ID 집합 (역방향 체크용 — ID 연결만)
        const linkedProductIdSet = new Set();
        mats.forEach(m => (m.productIds || []).forEach(id => { if (id) linkedProductIdSet.add(id); }));

        // 텍스트 기반으로 연결된 제품 키 집합 (carModel||partName)
        const textLinkedKeySet = new Set();
        mats.forEach(m => {
            if (m.productIds && m.productIds.length > 0) return; // ID 연결 있으면 스킵
            const mc = m.carModel || '';
            if (m.mfgProductName)  textLinkedKeySet.add(`${mc}||${m.mfgProductName.trim()}`);
            if (m.mfgProductName2) textLinkedKeySet.add(`${mc}||${m.mfgProductName2.trim()}`);
        });

        // ── 슬롯 상태 판별 (ID 우선, 텍스트 fallback) ──────────────────
        // 'linked'     : productId 있고 제품도 존재 (ID 연결)
        // 'text'       : productId 없지만 텍스트 일치 제품 있음
        // 'textOrphan' : 텍스트는 있지만 일치하는 제품 없음
        // 'missing'    : productId 있지만 제품 삭제됨
        // 'empty'      : productId·텍스트 모두 없음
        function slotStatus(mat, slotIdx) {
            const pid      = (mat.productIds || [])[slotIdx] || '';
            const textName = slotIdx === 0
                ? (mat.mfgProductName  || '').trim()
                : (mat.mfgProductName2 || '').trim();

            if (pid) {
                const prod = prodMap[pid] || null;
                return prod ? { type: 'linked', prod, textName }
                            : { type: 'missing', prod: null, textName };
            }
            if (textName) {
                const mc = (mat.carModel || '').trim();
                const prod = products.find(p =>
                    (p.partName || '').trim() === textName &&
                    (!mc || p.carModel === mc)
                ) || products.find(p => (p.partName || '').trim() === textName) || null;
                return prod ? { type: 'text', prod, textName }
                            : { type: 'textOrphan', prod: null, textName };
            }
            return { type: 'empty', prod: null, textName: '' };
        }

        function slotCell(st) {
            if (st.type === 'linked') {
                const name  = st.prod.partName || '-';
                const color = st.prod.color ? ` / ${st.prod.color}` : ' / (-)';
                return `<td style="padding:5px 8px;font-size:0.78rem;
                                   background:rgba(52,211,153,0.1);border-left:3px solid #10b981;">
                    <span style="font-weight:600;">${name}${color}</span>
                    <span style="display:block;font-size:0.7rem;color:var(--text-muted);">
                        ${st.prod.carModel||''}
                        <span style="background:#10b981;color:#fff;border-radius:3px;padding:0 4px;font-size:0.65rem;margin-left:3px;">ID</span>
                    </span>
                </td>`;
            }
            if (st.type === 'text') {
                const name  = st.prod.partName || st.textName;
                const color = st.prod.color ? ` / ${st.prod.color}` : ' / (-)';
                return `<td style="padding:5px 8px;font-size:0.78rem;
                                   background:rgba(251,191,36,0.1);border-left:3px solid #f59e0b;">
                    <span style="font-weight:600;color:#92400e;">${name}${color}</span>
                    <span style="display:block;font-size:0.7rem;color:#b45309;">
                        ${st.prod.carModel||''}
                        <span style="background:#f59e0b;color:#fff;border-radius:3px;padding:0 4px;font-size:0.65rem;margin-left:3px;">텍스트</span>
                    </span>
                </td>`;
            }
            if (st.type === 'textOrphan') {
                return `<td style="padding:5px 8px;font-size:0.78rem;
                                   background:rgba(239,68,68,0.1);border-left:3px solid #ef4444;">
                    <span style="color:#ef4444;font-weight:600;">${st.textName}</span>
                    <span style="display:block;font-size:0.7rem;color:#ef4444;">제품마스터 없음</span>
                </td>`;
            }
            if (st.type === 'missing') {
                return `<td style="padding:5px 8px;font-size:0.78rem;
                                   background:rgba(239,68,68,0.1);border-left:3px solid #ef4444;">
                    <span style="color:#ef4444;font-weight:600;">⚠ 제품 없음</span>
                    <span style="display:block;font-size:0.7rem;color:var(--text-muted);">(삭제된 제품 ID)</span>
                </td>`;
            }
            return `<td style="padding:5px 8px;font-size:0.75rem;color:var(--text-muted);">—</td>`;
        }

        function rowStatus(st1, st2) {
            if (st1.type === 'missing'    || st2.type === 'missing' ||
                st1.type === 'textOrphan' || st2.type === 'textOrphan')
                return `<span style="color:#ef4444;font-size:0.75rem;font-weight:700;">✗ 오류</span>`;
            const hasId   = st1.type === 'linked' || st2.type === 'linked';
            const hasText = st1.type === 'text'   || st2.type === 'text';
            if (hasId)   return `<span style="color:#10b981;font-size:0.75rem;font-weight:700;">✓ ID 연결</span>`;
            if (hasText) return `<span style="color:#f59e0b;font-size:0.75rem;font-weight:700;">⚠ 텍스트만</span>`;
            return `<span style="color:#9ca3af;font-size:0.75rem;">— 미설정</span>`;
        }

        // 통계
        let cntOk = 0, cntText = 0, cntError = 0, cntEmpty = 0;
        const uniqueCars = UIUtils.sortCarModels(mats.map(m => m.carModel), mats);

        const rows = mats.map((m, idx) => {
            const st1 = slotStatus(m, 0);
            const st2 = slotStatus(m, 1);
            const hasError = st1.type === 'missing'    || st2.type === 'missing' ||
                             st1.type === 'textOrphan' || st2.type === 'textOrphan';
            const hasId    = st1.type === 'linked' || st2.type === 'linked';
            const hasText  = !hasError && !hasId && (st1.type === 'text' || st2.type === 'text');
            if (hasError)      cntError++;
            else if (hasId)    cntOk++;
            else if (hasText)  cntText++;
            else               cntEmpty++;

            return `<tr data-car="${(m.carModel||'').replace(/"/g,'&quot;')}"
                        data-idx="${idx}"
                        data-issue="${hasError}"
                        data-textonly="${hasText}"
                        style="border-bottom:1px solid var(--border-color);">
                <td style="padding:5px 6px;font-size:0.75rem;white-space:nowrap;width:72px;max-width:72px;overflow:hidden;text-overflow:ellipsis;">${m.carModel||'-'}</td>
                <td style="padding:5px 8px;font-size:0.78rem;font-weight:600;white-space:nowrap;">${m.injPartName||'-'}</td>
                <td style="padding:5px 6px;font-size:0.72rem;color:var(--text-muted);white-space:nowrap;width:56px;max-width:56px;overflow:hidden;text-overflow:ellipsis;">${m.injColor||'-'}</td>
                ${slotCell(st1)}
                ${slotCell(st2)}
                <td style="padding:5px 8px;text-align:center;white-space:nowrap;">${rowStatus(st1,st2)}</td>
            </tr>`;
        }).join('');

        // 역방향: 사출자재에 연결되지 않은 제품 (ID·텍스트 모두 고려)
        const unlinkedProds = products.filter(p => {
            if (linkedProductIdSet.has(p.id)) return false;
            const key1 = `${p.carModel||''}||${(p.partName||'').trim()}`;
            const key2 = `||${(p.partName||'').trim()}`;
            return !textLinkedKeySet.has(key1) && !textLinkedKeySet.has(key2);
        });
        const unlinkedHtml = unlinkedProds.length === 0
            ? `<p style="color:#10b981;font-size:0.82rem;margin:0;">✓ 모든 제품이 사출자재에 연결되어 있습니다.</p>`
            : `<div style="max-height:120px;overflow-y:auto;">
                <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
                    <thead><tr style="background:var(--bg-secondary);">
                        <th style="padding:5px 8px;text-align:left;">차종</th>
                        <th style="padding:5px 8px;text-align:left;">품명</th>
                        <th style="padding:5px 8px;text-align:left;">컬러</th>
                    </tr></thead>
                    <tbody>
                    ${unlinkedProds.map(p => `<tr style="border-bottom:1px solid var(--border-color);">
                        <td style="padding:4px 8px;">${p.carModel||'-'}</td>
                        <td style="padding:4px 8px;font-weight:600;">${p.partName||'-'}</td>
                        <td style="padding:4px 8px;">${p.color||'-'}</td>
                    </tr>`).join('')}
                    </tbody>
                </table>
              </div>`;

        const bodyHtml = `
        <!-- 범례 -->
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;font-size:0.75rem;">
            <span style="background:rgba(52,211,153,0.15);border:1px solid #10b981;border-radius:4px;padding:2px 8px;color:#065f46;">
                <strong>ID 연결</strong> — productIds로 직접 연결됨 (정상)</span>
            <span style="background:rgba(251,191,36,0.15);border:1px solid #f59e0b;border-radius:4px;padding:2px 8px;color:#92400e;">
                <strong>텍스트만</strong> — 이름 텍스트로만 연결, ID 미등록 (자동 연결 권장)</span>
            <span style="background:rgba(239,68,68,0.15);border:1px solid #ef4444;border-radius:4px;padding:2px 8px;color:#991b1b;">
                <strong>오류</strong> — 삭제된 제품 ID 또는 존재하지 않는 제품명</span>
        </div>
        <!-- 통계 -->
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:8px 14px;
                    background:var(--bg-secondary);border-radius:6px;margin-bottom:10px;font-size:0.8rem;">
            <span><span style="display:inline-block;width:10px;height:10px;border-radius:50%;
                               background:#10b981;margin-right:4px;vertical-align:middle;"></span>
                ID 연결 <strong>${cntOk}</strong></span>
            <span style="color:#92400e;"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;
                               background:#f59e0b;margin-right:4px;vertical-align:middle;"></span>
                텍스트만 <strong>${cntText}</strong></span>
            <span style="color:#9ca3af;"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;
                               background:#d1d5db;margin-right:4px;vertical-align:middle;"></span>
                미설정 <strong>${cntEmpty}</strong></span>
            <span style="color:#ef4444;"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;
                               background:#ef4444;margin-right:4px;vertical-align:middle;"></span>
                오류 <strong>${cntError}</strong></span>
            <span style="margin-left:auto;color:var(--text-muted);">
                사출자재 <strong>${mats.length}</strong>건 / 제품 <strong>${products.length}</strong>건
            </span>
        </div>
        <!-- 필터 -->
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap;">
            <select id="matchFiltCar" class="form-select" style="width:130px;font-size:0.82rem;padding:5px 8px;"
                    onchange="SettingsModule._filterMatchTable()">
                <option value="">전체 차종</option>
                ${uniqueCars.map(c => `<option value="${c}">${c}</option>`).join('')}
            </select>
            <label style="display:flex;align-items:center;gap:5px;font-size:0.82rem;cursor:pointer;user-select:none;">
                <input type="checkbox" id="matchFiltIssue" onchange="SettingsModule._filterMatchTable()">
                오류 항목만 보기
            </label>
            <label style="display:flex;align-items:center;gap:5px;font-size:0.82rem;cursor:pointer;user-select:none;">
                <input type="checkbox" id="matchFiltText" onchange="SettingsModule._filterMatchTable()">
                텍스트만 연결 보기
            </label>
            ${cntText > 0 ? `
            <button onclick="SettingsModule.autoLinkAllProductIds()"
                style="margin-left:auto;padding:5px 14px;font-size:0.8rem;background:#6366f1;color:#fff;
                       border:none;border-radius:6px;cursor:pointer;font-weight:600;">
                <span style="vertical-align:middle;">⚡</span> 텍스트→ID 일괄 자동 연결 (${cntText}건)
            </button>` : ''}
        </div>
        <!-- 사출자재 → 제품 연결 테이블 -->
        <div style="max-height:36vh;overflow-y:auto;overflow-x:auto;
                    border:1px solid var(--border-color);border-radius:6px;margin-bottom:14px;">
            <table style="width:100%;border-collapse:collapse;" id="mfgMatchTable">
                <thead style="position:sticky;top:0;z-index:3;background:var(--bg-secondary);">
                    <tr>
                        <th style="padding:7px 6px;text-align:left;border-bottom:2px solid var(--border-color);font-size:0.72rem;white-space:nowrap;width:72px;max-width:72px;">차종</th>
                        <th style="padding:7px 8px;text-align:left;border-bottom:2px solid var(--border-color);font-size:0.72rem;white-space:nowrap;">사출품명</th>
                        <th style="padding:7px 6px;text-align:left;border-bottom:2px solid var(--border-color);font-size:0.72rem;white-space:nowrap;width:56px;max-width:56px;">컬러</th>
                        <th style="padding:7px 8px;text-align:left;border-bottom:2px solid var(--border-color);font-size:0.72rem;white-space:nowrap;min-width:200px;">제작품목1</th>
                        <th style="padding:7px 8px;text-align:left;border-bottom:2px solid var(--border-color);font-size:0.72rem;white-space:nowrap;min-width:200px;">제작품목2</th>
                        <th style="padding:7px 8px;text-align:center;border-bottom:2px solid var(--border-color);font-size:0.72rem;white-space:nowrap;">연결 상태</th>
                    </tr>
                </thead>
                <tbody id="mfgMatchBody">${rows}</tbody>
            </table>
        </div>
        <!-- 역방향: 사출자재 미연결 제품 -->
        <div style="border:1px solid var(--border-color);border-radius:6px;padding:10px 14px;">
            <div style="font-size:0.8rem;font-weight:700;margin-bottom:8px;color:var(--text-secondary);">
                사출자재 미연결 제품 (ID·텍스트 모두 없음)
                <span style="font-weight:400;color:var(--text-muted);margin-left:6px;">${unlinkedProds.length}건</span>
            </div>
            ${unlinkedHtml}
        </div>`;

        UIUtils.showModal(
            '사출자재 검증 — 제작품목 ↔ 제품 연결 상태',
            bodyHtml,
            `<button class="btn btn-primary" onclick="UIUtils.closeModal()">닫기</button>`,
            'xxl'
        );
        setTimeout(() => {
            const c = document.querySelector('#modal .modal-container');
            if (c) {
                c.style.setProperty('width',      '78vw', 'important');
                c.style.setProperty('max-height', '72vh', 'important');
            }
            _initModalResize();
        }, 0);
    }

    /**
     * 모달 오른쪽 가장자리 드래그 리사이즈 핸들
     * ─ 핸들을 document.body에 position:fixed 로 붙임 (overflow/clip 완전 우회)
     * ─ CSS !important 를 이기기 위해 setProperty(..., 'important') 사용
     */
    function _initModalResize() {
        const container = document.querySelector('#modal .modal-container');
        if (!container) return;

        // ── 기존 핸들 제거 (중복 방지) ──
        const old = document.getElementById('_mfgResizeHandle');
        if (old) old.remove();

        // ── position:fixed 핸들 생성 (body 직속) ──
        const handle = document.createElement('div');
        handle.id    = '_mfgResizeHandle';
        handle.title = '← 드래그하여 창 너비 조절 →';

        function _placeHandle() {
            const r = container.getBoundingClientRect();
            handle.style.cssText = [
                'position:fixed',
                'top:'    + r.top    + 'px',
                'left:'   + (r.right - 14) + 'px',
                'width:14px',
                'height:' + r.height + 'px',
                'cursor:ew-resize',
                'z-index:99999',
                'background:linear-gradient(to right,transparent 0%,rgba(99,102,241,0.45) 100%)',
                'border-radius:0 8px 8px 0',
                'transition:background 0.15s',
            ].join(';');
        }

        _placeHandle();
        document.body.appendChild(handle);

        // ── 드래그 로직 ──
        handle.addEventListener('mousedown', function(e) {
            e.preventDefault();
            const startX = e.clientX;
            const startW = container.offsetWidth;

            document.body.style.userSelect = 'none';
            document.body.style.cursor     = 'ew-resize';

            function onMove(ev) {
                const newW = Math.max(640,
                    Math.min(startW + (ev.clientX - startX), window.innerWidth * 0.98));
                // setProperty 'important' → CSS !important 규칙도 덮어씀
                container.style.setProperty('width',     newW + 'px', 'important');
                container.style.setProperty('max-width', 'none',      'important');
                _placeHandle();   // 핸들 위치도 실시간 갱신
            }
            function onUp() {
                document.body.style.userSelect = '';
                document.body.style.cursor     = '';
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup',  onUp);
            }
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup',  onUp);
        });

        // ── 모달 닫힐 때 핸들 자동 제거 (MutationObserver) ──
        const modalEl = document.getElementById('modal');
        const obs = new MutationObserver(function() {
            if (!modalEl.classList.contains('active')) {
                handle.remove();
                obs.disconnect();
                // 인라인 width 초기화 (다음 모달 오픈 시 영향 방지)
                container.style.removeProperty('width');
                container.style.removeProperty('max-width');
            }
        });
        obs.observe(modalEl, { attributes: true, attributeFilter: ['class'] });
    }

    /** 입력값 변경 시 호출 — 사용자 수정 시 주황 음영으로 교체 */
    /** 사출자재 검증 테이블 필터 */
    function _filterMatchTable() {
        const carFilter  = ((document.getElementById('matchFiltCar')   || {}).value || '');
        const issueOnly  = !!(document.getElementById('matchFiltIssue') || {}).checked;
        const textOnly   = !!(document.getElementById('matchFiltText')  || {}).checked;
        const tbody = document.getElementById('mfgMatchBody');
        if (!tbody) return;
        tbody.querySelectorAll('tr[data-idx]').forEach(row => {
            const matchCar   = !carFilter || row.dataset.car      === carFilter;
            const matchIssue = !issueOnly || row.dataset.issue    === 'true';
            const matchText  = !textOnly  || row.dataset.textonly === 'true';
            row.style.display = (matchCar && matchIssue && matchText) ? '' : 'none';
        });
    }

    // 구버전 호환용 빈 함수 (외부에서 호출될 수 있으므로 유지)
    function _onMatchInput() {}
    async function applyMfgMatching() {}

    /**
     * 텍스트만 연결된 사출자재 1건에 대해 mfgProductName → productIds 자동 변환
     * @param {string} matId  - 사출자재 ID
     * @param {boolean} refresh - true 이면 완료 후 탭 재렌더링
     */
    async function autoLinkProductIds(matId, refresh) {
        const m = Storage.getById(INJECT_MAT_STORE, matId);
        if (!m) { UIUtils.toast('사출자재를 찾을 수 없습니다.', 'warning'); return; }

        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];
        function findProd(name) {
            if (!name) return null;
            const nm = name.trim();
            const mc = (m.carModel || '').trim();
            return products.find(p =>
                (p.partName || '').trim() === nm && (p.carModel === mc || !mc)
            ) || products.find(p => (p.partName || '').trim() === nm) || null;
        }

        const n1 = (m.mfgProductName  || '').trim();
        const n2 = (m.mfgProductName2 || '').trim();
        const p1 = findProd(n1);
        const p2 = findProd(n2);

        if (!p1 && !p2) {
            UIUtils.toast(`"${n1||n2}" — 일치하는 제품을 찾을 수 없습니다.`, 'warning');
            return;
        }

        const newProductIds = [];
        if (n1) newProductIds.push(p1 ? p1.id : ''); // 슬롯1: 못 찾으면 빈 문자열
        if (n2) newProductIds.push(p2 ? p2.id : ''); // 슬롯2

        await Storage.update(INJECT_MAT_STORE, matId, { ...m, productIds: newProductIds });
        await Storage.refresh(INJECT_MAT_STORE);

        const linked = [p1 && n1, p2 && n2].filter(Boolean).join(', ');
        UIUtils.toast(`ID 연결 완료: ${linked}`, 'success');

        if (refresh) renderTabContent();
    }

    /**
     * 텍스트만 연결된 사출자재 전체를 productIds로 일괄 변환
     */
    async function autoLinkAllProductIds() {
        const mats     = Storage.getAll(INJECT_MAT_STORE) || [];
        const products = Storage.getAll(DB.STORES.PRODUCTS) || [];

        function findProd(name, carModel) {
            if (!name) return null;
            const nm = name.trim();
            const mc = (carModel || '').trim();
            return products.find(p =>
                (p.partName || '').trim() === nm && (p.carModel === mc || !mc)
            ) || products.find(p => (p.partName || '').trim() === nm) || null;
        }

        const targets = mats.filter(m => {
            const n1 = (m.mfgProductName  || '').trim();
            const n2 = (m.mfgProductName2 || '').trim();
            return (n1 || n2) && !(m.productIds && m.productIds.length > 0);
        });

        if (targets.length === 0) {
            UIUtils.toast('텍스트만 연결된 사출자재가 없습니다.', 'info');
            return;
        }

        let updated = 0, skipped = 0;
        for (const m of targets) {
            const n1 = (m.mfgProductName  || '').trim();
            const n2 = (m.mfgProductName2 || '').trim();
            const p1 = findProd(n1, m.carModel);
            const p2 = findProd(n2, m.carModel);

            if (!p1 && !p2) { skipped++; continue; }

            const newProductIds = [];
            if (n1) newProductIds.push(p1 ? p1.id : '');
            if (n2) newProductIds.push(p2 ? p2.id : '');

            await Storage.update(INJECT_MAT_STORE, m.id, { ...m, productIds: newProductIds });
            updated++;
        }

        await Storage.refresh(INJECT_MAT_STORE);

        const msg = skipped > 0
            ? `${updated}건 ID 연결 완료, ${skipped}건 매칭 실패 (제품마스터 확인 필요)`
            : `${updated}건 사출자재 ID 연결 완료`;
        UIUtils.toast(msg, updated > 0 ? 'success' : 'warning');
        UIUtils.closeModal();
        renderTabContent();
    }

    // ── 품명 실시간 중복 체크 ───────────────────────────────────────────
    // idPrefix: 'addProd' | 'editProd'
    function checkPartNameDuplicate(idPrefix) {
        const hintEl = document.getElementById(`${idPrefix}PartNameHint`);
        if (!hintEl) return;

        const partName = (document.getElementById(`${idPrefix}PartName`) || {}).value.trim();
        const carModel = (document.getElementById(`${idPrefix}CarModel`) || {}).value.trim();
        const color    = (document.getElementById(`${idPrefix}Color`)    || {}).value.trim();
        // 현재 편집 중인 제품 ID (수정 모드에서는 자기 자신 제외)
        const selfId = idPrefix === 'editProd'
            ? (document.querySelector('[onclick*="updateProduct"]') || {}).onclick?.toString().match(/'([^']+)'/)?.[1] || ''
            : '';

        if (!partName) { hintEl.innerHTML = ''; return; }

        const all = Storage.getAll(PRODUCTS_STORE) || [];
        const sameName = all.filter(p => p.id !== selfId
            && (p.carModel || '') === carModel
            && (p.partName || '').trim() === partName);

        if (sameName.length === 0) {
            hintEl.innerHTML = `<span style="color:var(--accent-green);">✓ 사용 가능한 품명입니다.</span>`;
            return;
        }

        const exactDup = sameName.find(p => (p.color || '').trim() === color);
        if (exactDup) {
            hintEl.innerHTML = `<span style="color:var(--accent-red);font-weight:600;">⛔ 동일 제품(${carModel} / ${partName} / ${color})이 이미 존재합니다. 저장 불가.</span>`;
            return;
        }

        // 같은 차종·품명, 다른 컬러
        const colorList = sameName.map(p => p.color || '(-)').join(', ');
        hintEl.innerHTML = `<span style="color:#d97706;font-weight:600;">⚠ 동일 차종·품명이 이미 있습니다 (기존 컬러: ${colorList}).<br>
            사출 자재 등록 시 <strong>injColor</strong>로 컬러를 반드시 구분하세요.</span>`;
    }

    // ── 전체 품명 중복 진단 + 인라인 수정 UI ─────────────────────────────
    function showDuplicatePartNameReport() {
        const products = Storage.getAll(PRODUCTS_STORE) || [];
        const injMats  = Storage.getAll(INJECT_MAT_STORE) || [];

        // 1) 완전 중복 (carModel + partName + color 모두 동일)
        const exactDups = [];
        const seen = {};
        products.forEach(p => {
            const key = `${p.carModel||''}||${(p.partName||'').trim()}||${(p.color||'').trim()}`;
            if (!seen[key]) { seen[key] = []; }
            seen[key].push(p);
        });
        Object.entries(seen).forEach(([k, arr]) => {
            if (arr.length > 1) exactDups.push({ key: k, items: arr });
        });

        // 2) 같은 품명 그룹 (carModel + partName 동일, 컬러 다름) → 사출자재 injColor 미설정 위험
        const nameSeen = {};
        products.forEach(p => {
            const key = `${p.carModel||''}||${(p.partName||'').trim()}`;
            if (!nameSeen[key]) nameSeen[key] = [];
            nameSeen[key].push(p);
        });
        const sameNameGroups = Object.entries(nameSeen).filter(([, arr]) => arr.length > 1);

        // 3) 사출자재 injColor 미설정 (같은 injPartName이 여러 제품에 연결)
        const injPartCount = {};
        injMats.forEach(m => {
            const k = `${m.carModel||''}||${(m.injPartName||'').trim()}`;
            if (!injPartCount[k]) injPartCount[k] = { mat: m, count: 0 };
            injPartCount[k].count++;
        });

        // 모달 HTML 생성
        let html = '';

        // 완전 중복
        if (exactDups.length > 0) {
            html += `<div style="margin-bottom:16px;padding:10px 14px;background:rgba(220,38,38,0.07);
                        border:1px solid rgba(220,38,38,0.3);border-radius:8px;">
                <div style="font-weight:700;color:var(--accent-red);margin-bottom:6px;">
                    ⛔ 완전 중복 제품 (${exactDups.length}건) — 한 쪽을 삭제하세요
                </div>`;
            exactDups.forEach(({ key, items }) => {
                const [cm, pn, cl] = key.split('||');
                html += `<div style="font-size:0.83rem;padding:4px 0;border-bottom:1px solid var(--border-color);">
                <strong>${cm} / ${pn} / ${cl || '(-)'}</strong>
                    — ${items.length}개 중복
                    ${items.map(p =>
                        `<span style="margin-left:8px;font-size:0.75rem;color:var(--text-muted);">ID: ${p.id}
                        <button onclick="UIUtils.closeModal();SettingsModule.editProduct('${p.id}');"
                            style="margin-left:4px;padding:1px 6px;font-size:0.72rem;background:var(--accent-blue);
                            color:#fff;border:none;border-radius:3px;cursor:pointer;">수정</button>
                        </span>`
                    ).join('')}
                </div>`;
            });
            html += `</div>`;
        }

        // 동일 품명 그룹 (컬러 다름)
        if (sameNameGroups.length > 0) {
            html += `<div style="margin-bottom:16px;padding:10px 14px;background:rgba(217,119,6,0.07);
                        border:1px solid rgba(217,119,6,0.3);border-radius:8px;">
                <div style="font-weight:700;color:#d97706;margin-bottom:8px;">
                    ⚠ 동일 차종·품명 (컬러 다름) — 사출자재 injColor 구분 필요 (${sameNameGroups.length}그룹)
                </div>
                <div style="font-size:0.78rem;color:var(--text-secondary);margin-bottom:8px;">
                    아래 제품들은 같은 품명을 사용합니다.<br>
                    사출자재 마스터에서 각 색상별 <strong>injColor</strong>를 반드시 설정하세요.
                </div>`;
            sameNameGroups.forEach(([key, arr]) => {
                const [cm, pn] = key.split('||');
                html += `<div style="margin-bottom:10px;padding:8px 10px;background:var(--bg-primary);
                                border-radius:6px;border:1px solid var(--border-color);">
                    <div style="font-weight:600;font-size:0.85rem;margin-bottom:5px;">
                        ${cm} / ${pn} — ${arr.length}개 컬러
                    </div>`;
                arr.forEach(p => {
                    html += `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;
                                         border-bottom:1px solid var(--border-color);font-size:0.82rem;">
                        <span style="min-width:80px;color:var(--text-muted);">컬러: <strong>${p.color||'(-)'}</strong></span>
                        <span style="flex:1;color:var(--text-muted);">코드: ${p.code||'-'}</span>
                        <button onclick="UIUtils.closeModal();SettingsModule.editProduct('${p.id}');"
                            style="padding:2px 10px;font-size:0.75rem;background:var(--accent-blue);
                            color:#fff;border:none;border-radius:4px;cursor:pointer;">품명 수정</button>
                    </div>`;
                });
                html += `</div>`;
            });
            html += `</div>`;
        }

        if (exactDups.length === 0 && sameNameGroups.length === 0) {
            html = `<div style="text-align:center;padding:30px;color:var(--accent-green);font-size:1rem;font-weight:600;">
                ✅ 중복 품명 없음 — 모든 제품이 고유합니다.</div>`;
        }

        html += `<div style="font-size:0.75rem;color:var(--text-muted);margin-top:8px;">
            💡 <strong>품명 수정</strong> 버튼 클릭 → 수정 모달에서 품명 변경 후 저장하세요.<br>
            품명 변경 후에는 <strong>설정 → 사출자재</strong>에서 해당 자재의 <strong>제작품목1</strong>도 동일하게 변경해야 합니다.
        </div>`;

        UIUtils.showModal('품명 중복 진단', html,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`, 'lg');
    }

    // ── 전체 이력 품명 일괄 변경 (내부 헬퍼) ────────────────────────────
    // context: 'product' | 'inj' | 'mfg'
    // 레이져 잔량/대기·사출 작업·납품 등도 partName 텍스트로 묶이므로 반드시 포함.
    function _partNameHistoryStores() {
        const S = DB.STORES || {};
        return [
            [S.PRODUCTION_PLANS, '생산계획'],
            [S.INJECTION_INVENTORY, '사출창고 재고'],
            [S.INJECTION_INSPECTIONS, '사출 수입검사'],
            [S.INJECTION_WORK_LOG, '사출 작업일지'],
            [S.INJECTION_WIP, '사출 재공'],
            [S.PAINTING_INCOMING, '도장 입고'],
            [S.PAINTING_INPUT_INVENTORY, '도장 투입 자재'],
            [S.PAINTING_WORK, '도장 작업'],
            [S.PAINTING_INSPECTIONS, '도장 검사'],
            [S.PAINTING_OUTGOING, '도장 출고'],
            [S.REWORK_WIP, '리워크 재공'],
            [S.LASER_WORK_LOG, '레이져 작업/잔량'],
            [S.LASER_INSPECTIONS, '레이져 검사'],
            [S.SHIPPING_STANDBY, '출하 대기'],
            [S.SHIPPING_INSPECTIONS, '출하 검사'],
            [S.PRODUCT_INVENTORY, '제품창고 재고'],
            [S.PRODUCT_OUTGOING, '제품 출고'],
            [S.SALES_DELIVERY, '납품 관리'],
            [S.SALES_DELIVERY_PLAN, '납품 계획'],
            [S.JIG_USAGE_HISTORY, 'JIG 사용 이력'],
            [S.JIG_MASTER, 'JIG 마스터'],
            [S.PROD_STANDARDS, '제조 표준'],
            [S.PROD_CONDITIONS, '작업조건'],
            [S.PROD_QUALITY_CHECK, '초중종물'],
            [S.INJ_INSP_STANDARDS, '사출 검사기준'],
            [S.WORK_STANDARDS, '작업 표준서'],
            [S.INJ_INCOMING_STD, '사출 수입검사 기준서']
        ].filter(function(row) { return !!row[0]; });
    }

    function _recHasOldPartName(rec, nameMatch) {
        return nameMatch(rec.partName)
            || nameMatch(rec.standbySourcePartName)
            || nameMatch(rec.sourcePartName);
    }

    function _applyPartNameRename(rec, oldName, newName, nameMatch) {
        let changed = false;
        if (nameMatch(rec.partName)) { rec.partName = newName; changed = true; }
        if (nameMatch(rec.standbySourcePartName)) { rec.standbySourcePartName = newName; changed = true; }
        if (nameMatch(rec.sourcePartName)) { rec.sourcePartName = newName; changed = true; }
        if (typeof rec.displayName === 'string' && rec.displayName.indexOf(oldName) >= 0) {
            rec.displayName = rec.displayName.split(oldName).join(newName);
            changed = true;
        }
        return changed;
    }

    function _askCascadeRename(oldName, newName, colorHint, context) {
        context = context || 'product';
        const ctxLabel = context === 'inj'  ? '사출부품명(injPartName)'
                       : context === 'mfg'  ? '제작품목(mfgProductName)'
                       : '제품 품명(partName)';

        // 변경 대상 건수 미리 집계
        const cf = (colorHint || '').trim().toLowerCase();
        function nameMatch(val) { return (val || '').trim() === oldName; }
        function colorMatch(rec) {
            if (!cf) return true;
            return (rec.color || rec.injColor || '').toLowerCase().includes(cf);
        }
        const getAll = s => Storage.getAll(s) || [];

        const storesToCheck = _partNameHistoryStores().map(function(row) {
            return { store: row[0], label: row[1], field: 'partName' };
        });
        // 사출자재 관련
        if (context === 'product' || context === 'mfg') {
            storesToCheck.push(
                { store: DB.STORES.INJECTION_MATERIALS, label: '사출자재 제작품목', field: '_mfg' }
            );
        }
        if (context === 'inj') {
            storesToCheck.push(
                { store: DB.STORES.INJECTION_MATERIALS, label: '사출자재 부품명', field: '_inj' }
            );
        }

        let totalCount = 0;
        const counts = storesToCheck.map(({ store, label, field }) => {
            const recs = getAll(store);
            let cnt;
            if (field === '_mfg') {
                cnt = recs.filter(m => colorMatch(m) && (nameMatch(m.mfgProductName) || nameMatch(m.mfgProductName2))).length;
            } else if (field === '_inj') {
                cnt = recs.filter(m => colorMatch(m) && nameMatch(m.injPartName)).length;
            } else {
                cnt = recs.filter(r => colorMatch(r) && _recHasOldPartName(r, nameMatch)).length;
            }
            totalCount += cnt;
            return { label, cnt };
        });

        if (totalCount === 0) return; // 변경할 이력 없으면 질의 안 함

        const countRows = counts.filter(c => c.cnt > 0).map(c =>
            `<div style="display:flex;justify-content:space-between;padding:3px 8px;
                         background:var(--bg-primary);border-radius:4px;font-size:0.82rem;">
                <span style="color:var(--text-secondary);">${c.label}</span>
                <strong style="color:var(--accent-blue);">${c.cnt}건</strong>
            </div>`
        ).join('');

        const colorNote = colorHint
            ? `<div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;">
                색상 필터: <strong>${colorHint}</strong> 포함 레코드만 변경</div>`
            : '';

        const html = `
        <div style="display:flex;flex-direction:column;gap:12px;">
            <div style="padding:10px 14px;background:rgba(124,58,237,0.07);
                        border:1px solid rgba(124,58,237,0.3);border-radius:8px;font-size:0.85rem;">
                <div style="font-weight:700;color:#7c3aed;margin-bottom:6px;">
                    📋 ${ctxLabel} 변경 감지
                </div>
                <div style="display:flex;align-items:center;gap:10px;font-size:0.9rem;">
                    <span style="background:rgba(220,38,38,0.1);color:var(--accent-red);padding:2px 10px;
                                 border-radius:4px;font-weight:600;">${oldName}</span>
                    <span class="material-symbols-outlined" style="font-size:1.1rem;color:var(--text-muted);">arrow_forward</span>
                    <span style="background:rgba(52,211,153,0.1);color:var(--accent-green);padding:2px 10px;
                                 border-radius:4px;font-weight:600;">${newName}</span>
                </div>
                ${colorNote}
            </div>
            <div>
                <div style="font-size:0.85rem;font-weight:600;color:var(--text-secondary);margin-bottom:6px;">
                    아래 <strong style="color:#7c3aed;">${totalCount}건</strong>의 이력 데이터도 함께 변경하시겠습니까?
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
                    ${countRows}
                </div>
            </div>
            <div style="font-size:0.78rem;color:var(--text-muted);">
                ⚠ "예, 전체 변경"을 선택하면 위 이력 데이터의 품명이 모두 바뀝니다. 되돌릴 수 없습니다.
            </div>
        </div>`;

        UIUtils.showModal('전체 이력 품명 변경', html,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">아니요, 제품만 변경</button>
             <button class="btn btn-danger" onclick="UIUtils.closeModal();SettingsModule._doCascadeRename('${encodeURIComponent(oldName)}','${encodeURIComponent(newName)}','${encodeURIComponent(colorHint)}','${context||'product'}')">
                <span class="material-symbols-outlined" style="font-size:1rem;">find_replace</span> 예, 전체 변경
             </button>`, 'md');
    }

    // 실제 일괄 변경 실행
    async function _doCascadeRename(encOld, encNew, encColor, context) {
        const oldName    = decodeURIComponent(encOld);
        const newName    = decodeURIComponent(encNew);
        const colorHint  = decodeURIComponent(encColor).trim().toLowerCase();

        function nameMatch(val) { return (val || '').trim() === oldName; }
        function colorMatch(rec) {
            if (!colorHint) return true;
            return (rec.color || rec.injColor || '').toLowerCase().includes(colorHint);
        }

        const getAll = s => Storage.getAll(s) || [];
        let total = 0;
        const report = [];

        async function processStore(storeName, label, updateFn) {
            const recs = getAll(storeName);
            let cnt = 0;
            for (const rec of recs) {
                if (updateFn(rec)) {
                    try { await Storage.update(storeName, rec.id, rec); cnt++; } catch(e) {}
                }
            }
            if (cnt > 0) { report.push({ label, cnt }); total += cnt; }
        }

        // 공통 partName 스토어 (레이져 잔량/대기 포함)
        for (const [storeName, label] of _partNameHistoryStores()) {
            await processStore(storeName, label, rec => {
                if (!colorMatch(rec)) return false;
                return _applyPartNameRename(rec, oldName, newName, nameMatch);
            });
        }

        // 제품 마스터 partName (context === 'product' 시만 — 같은 옛 품명·컬러의 다른 제품도 맞춤)
        if (context === 'product') {
            await processStore(DB.STORES.PRODUCTS, '제품 마스터', rec => {
                if (!colorMatch(rec) || !nameMatch(rec.partName)) return false;
                rec.partName = newName;
                if ((rec.displayName || '').includes(oldName)) rec.displayName = rec.displayName.replace(oldName, newName);
                return true;
            });
        }

        // 사출자재 (context별 분기)
        if (context === 'inj') {
            await processStore(DB.STORES.INJECTION_MATERIALS, '사출자재 부품명', rec => {
                if (!colorMatch(rec) || !nameMatch(rec.injPartName)) return false;
                rec.injPartName = newName; return true;
            });
        } else {
            await processStore(DB.STORES.INJECTION_MATERIALS, '사출자재 제작품목', rec => {
                if (!colorMatch(rec)) return false;
                let changed = false;
                if (nameMatch(rec.mfgProductName))  { rec.mfgProductName  = newName; changed = true; }
                if (nameMatch(rec.mfgProductName2)) { rec.mfgProductName2 = newName; changed = true; }
                return changed;
            });
        }

        // 완료 토스트
        UIUtils.toast(`총 ${total}건 이력 변경 완료`, total > 0 ? 'success' : 'info');
        renderTabContent();
    }

    // ── 사출창고 품명 수정 모달 (검증 패널 [7]에서 호출) ──────────────────
    function openInvPartNameEditModal(oldName) {
        const invStore = DB.STORES.INJECTION_INVENTORY;
        const injMats  = Storage.getAll(DB.STORES.INJECTION_MATERIALS) || [];
        const cnt      = (Storage.getAll(invStore) || []).filter(r => (r.partName || '').trim() === oldName).length;

        // 사출자재 사출품명 목록으로 선택지 제공
        const matNames = [...new Set(injMats.map(m => (m.injPartName || '').trim()).filter(Boolean))].sort();
        const opts = matNames.map(n => `<option value="${n}" ${n === oldName ? 'selected' : ''}>${n}</option>`).join('');

        UIUtils.showModal('사출창고 품명 수정', `
            <div style="margin-bottom:12px;font-size:0.85rem;color:var(--text-secondary);">
                사출창고 재고 <strong>${cnt}건</strong>의 품명을 수정합니다.
            </div>
            <div class="form-group">
                <label class="form-label">현재 품명</label>
                <input type="text" class="form-input" value="${oldName}" disabled
                    style="background:var(--bg-tertiary);color:var(--text-muted);">
            </div>
            <div class="form-group">
                <label class="form-label">변경할 품명 <span style="color:var(--accent-red)">*</span></label>
                <select class="form-input" id="invPartNameSelect" onchange="document.getElementById('invPartNameCustom').value=this.value">
                    <option value="">-- 사출자재 품명 선택 --</option>
                    ${opts}
                </select>
                <input type="text" class="form-input" id="invPartNameCustom" placeholder="직접 입력도 가능"
                    style="margin-top:6px;">
            </div>
            <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;">
                ⚠ 변경 시 해당 창고 재고 <strong>${cnt}건</strong>의 품명이 모두 변경됩니다.
            </div>
        `, `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="SettingsModule.applyInvPartNameEdit('${encodeURIComponent(oldName)}')">변경 저장</button>
        `);
    }

    async function applyInvPartNameEdit(encOldName) {
        const oldName  = decodeURIComponent(encOldName);
        const newName  = (document.getElementById('invPartNameCustom') || {}).value || '';
        if (!newName.trim()) {
            UIUtils.toast('변경할 품명을 입력하세요.', 'warning'); return;
        }
        if (newName.trim() === oldName.trim()) {
            UIUtils.toast('현재 품명과 동일합니다.', 'warning'); return;
        }
        const invStore = DB.STORES.INJECTION_INVENTORY;
        const recs     = (Storage.getAll(invStore) || []).filter(r => (r.partName || '').trim() === oldName);
        for (const rec of recs) {
            await Storage.update(invStore, rec.id, { ...rec, partName: newName.trim() });
        }
        UIUtils.closeModal();
        UIUtils.toast(`사출창고 품명 ${recs.length}건 → "${newName.trim()}" 변경 완료`, 'success');
        SettingsModule.switchTab('products');
    }

    /* ════════════════════════════════════════════════════════════
       사용자 관리 탭
    ════════════════════════════════════════════════════════════ */
    const _esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    let _selectedPermRole = null; /* 권한 패널에서 현재 선택된 역할 키 */
    const _expandedPermGroups = new Set(); /* 페이지별 설정이 펼쳐진 그룹 키 */

    // '관리/설정' 페이지 접근은 역할별 권한 매트릭스로 다른 역할에도 열어줄 수 있게 됐지만,
    // 사용자 계정·역할·권한 매트릭스 자체를 바꾸는 것까지 열리면 그 역할이 스스로에게
    // admin 권한을 부여하는 등 권한 상승이 가능해진다. 그래서 이 조작들만은 매트릭스와 무관하게
    // 항상 진짜 admin 계정만 할 수 있게 막는다. (아래 목록은 사용자 관리 화면에도 그대로 표시)
    // 전수 조사(2026-07-15) 결과: 접근/입력 매트릭스와는 별도로 "삭제·초기화" 같은
    // 되돌리기 어려운 동작은 대부분 모듈에서 의도적으로 admin 전용으로 하드코딩돼 있었다.
    // 이건 버그가 아니라 파괴적 동작에 대한 별도 안전장치이므로 그대로 유지하고, 목록으로만 표시한다.
    const ADMIN_ONLY_CAPABILITIES = [
        '사용자 계정 추가 · 수정 · 삭제',
        '역할 추가 · 수정 · 삭제',
        '역할별 접근 권한(그룹/페이지) 매트릭스 변경',
        '사출/도료 수입검사 기록 삭제 (관리자 인증 필요)',
        '도장/레이저/품질 등 각 공정 기록·이력 삭제 및 이력 초기화(리셋)',
        '재고 오류(음수재고 등) 리셋, 컬러 별칭 이력 일괄 삭제·마이그레이션',
        'JIG 마스터 폐기·삭제·초기화, 설비 점검/수리 이력 삭제',
        'C/S 품질검사 양식 템플릿 구조 편집',
        '결재 서명 취소/초기화',
        '도료 창고 작성 담당자 지정',
        '도료 창고 입출고 이력 삭제 (오류 출고 등, 재고는 남은 이력으로 재계산)'
    ];
    function _requireTrueAdmin(message) {
        if (typeof AuthModule !== 'undefined' && typeof AuthModule.isAdminUser === 'function' && AuthModule.isAdminUser()) {
            return true;
        }
        UIUtils.toast(message || '이 작업은 관리자 계정만 할 수 있습니다.', 'warning');
        return false;
    }

    function _roleBadgeHtml(userOrRole, roles) {
        const keys = Array.isArray(userOrRole?.roles)
            ? userOrRole.roles
            : (userOrRole && typeof userOrRole === 'object' ? [userOrRole.role] : [userOrRole]);
        const uniqueKeys = [...new Set(keys.map(String).filter(Boolean))];
        return `<div style="display:flex;gap:4px;flex-wrap:wrap;">${uniqueKeys.map(r => {
            const role = roles.find(x => x.key === r);
            return role
                ? `<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:700;background:${role.bg};color:${role.color};">${_esc(role.label)}</span>`
                : `<span style="color:var(--text-muted);">${_esc(r)}</span>`;
        }).join('') || '<span style="color:var(--text-muted);">-</span>'}</div>`;
    }

    function _renderGroupPermsPanel(roleKey) {
        if (!roleKey) return '<div style="padding:20px;color:var(--text-muted);">왼쪽에서 역할을 선택하세요.</div>';
        const groups = AuthModule.PAGE_GROUPS || [];
        const roles = AuthModule.getRoles();
        const role = roles.find(r => r.key === roleKey);
        if (!role) return '';
        return `
        <div style="padding:14px;">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
                <span style="padding:3px 12px;border-radius:12px;font-size:0.82rem;font-weight:700;background:${role.bg};color:${role.color};">${_esc(role.label)}</span>
                <span style="font-size:0.8rem;color:var(--text-muted);">의 그룹별 접근 권한</span>
                <div style="margin-left:auto;display:flex;gap:6px;">
                    <button class="btn btn-sm" onclick="SettingsModule.toggleAllGroupPerm('${roleKey}','access')">전체 접근 허용</button>
                    <button class="btn btn-sm" onclick="SettingsModule.toggleAllGroupPerm('${roleKey}','write')">전체 입력 허용</button>
                    <button class="btn btn-sm" onclick="SettingsModule.toggleAllGroupPerm('${roleKey}','adjust')">전체 수정 허용</button>
                    <button class="btn btn-sm" style="background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;" onclick="SettingsModule.toggleAllGroupPerm('${roleKey}','clear')">전체 해제</button>
                </div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px;">
                ${groups.map(g => {
                    const pids = g.pages;
                    const tabCount = pids.reduce((n, pid) => n + (AuthModule.TAB_PAGES[pid] || []).length, 0);
                    // 탭 일부가 막혀 있으면 "전체"가 아니다
                    const tabsAll = (pid, t) => (AuthModule.TAB_PAGES[pid] || [])
                        .filter(x => t === 'access' || x[t])
                        .every(x => AuthModule.isTabGranted(roleKey, pid, x.key, t));
                    const accessAll = pids.every(pid => AuthModule.isPageAccessGranted(roleKey, pid) && tabsAll(pid, 'access'));
                    const writeAll  = pids.every(pid => AuthModule.isPageWriteGranted(roleKey, pid) && tabsAll(pid, 'write'));
                    const adjustAll = pids.every(pid => AuthModule.isPageAdjustGranted(roleKey, pid) && tabsAll(pid, 'adjust'));
                    const accessAny = pids.some(pid => AuthModule.isPageAccessGranted(roleKey, pid));
                    const writeAny  = pids.some(pid => AuthModule.isPageWriteGranted(roleKey, pid));
                    const adjustAny = pids.some(pid => AuthModule.isPageAdjustGranted(roleKey, pid));
                    return `
                    <div style="border:1px solid var(--border-color);border-radius:8px;padding:10px 12px;background:var(--bg-primary);">
                        <div style="font-weight:700;font-size:0.82rem;margin-bottom:8px;color:var(--text-primary);">${_esc(g.label)}</div>
                        <div style="display:flex;gap:12px;flex-wrap:wrap;">
                            <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:0.8rem;">
                                <input type="checkbox" data-role="${roleKey}" data-group="${g.key}" data-type="access"
                                    ${accessAll ? 'checked' : ''}
                                    onchange="SettingsModule.onGroupPermChange(this)"
                                    style="width:15px;height:15px;cursor:pointer;accent-color:${role.color};">
                                <span style="color:${role.color};font-weight:600;">접근</span>
                            </label>
                            <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:0.8rem;">
                                <input type="checkbox" data-role="${roleKey}" data-group="${g.key}" data-type="write"
                                    ${writeAll ? 'checked' : ''}
                                    onchange="SettingsModule.onGroupPermChange(this)"
                                    style="width:15px;height:15px;cursor:pointer;accent-color:#dc2626;">
                                <span style="color:#dc2626;font-weight:600;">입력</span>
                            </label>
                            <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:0.8rem;" title="등록된 기록의 수정·삭제·수량 보정 권한 (신규 등록은 '입력')">
                                <input type="checkbox" data-role="${roleKey}" data-group="${g.key}" data-type="adjust"
                                    ${adjustAll ? 'checked' : ''}
                                    onchange="SettingsModule.onGroupPermChange(this)"
                                    style="width:15px;height:15px;cursor:pointer;accent-color:#7c3aed;">
                                <span style="color:#7c3aed;font-weight:600;">수정</span>
                            </label>
                        </div>
                        <div style="margin-top:5px;font-size:0.68rem;color:var(--text-muted);">${pids.length}개 페이지${tabCount ? ` · 탭 ${tabCount}개` : ''}${accessAny && !accessAll ? ' (일부 접근)' : ''}${writeAny && !writeAll ? ' (일부 입력)' : ''}${adjustAny && !adjustAll ? ' (일부 수정)' : ''}</div>
                        ${pids.length > 1 || tabCount ? `<button type="button" onclick="SettingsModule.togglePermGroupExpand('${g.key}')"
                            style="margin-top:6px;background:none;border:none;padding:0;cursor:pointer;font-size:0.7rem;font-weight:600;color:${role.color};">
                            ${_expandedPermGroups.has(g.key) ? '▲ 페이지별 설정 접기' : '▼ 페이지별 설정 펼치기'}
                        </button>` : ''}
                        ${_expandedPermGroups.has(g.key) ? `
                        <div style="margin-top:8px;border-top:1px dashed var(--border-color);padding-top:8px;display:flex;flex-direction:column;gap:8px;">
                            ${pids.map(pid => {
                                const p = (AuthModule.ALL_PAGES || []).find(x => x.id === pid);
                                const pLabel = p ? p.label : pid;
                                const tabs = AuthModule.TAB_PAGES[pid] || [];
                                const pAccess = AuthModule.isPageAccessGranted(roleKey, pid) && tabsAll(pid, 'access');
                                const pWrite  = AuthModule.isPageWriteGranted(roleKey, pid) && tabsAll(pid, 'write');
                                const pAdjust = AuthModule.isPageAdjustGranted(roleKey, pid) && tabsAll(pid, 'adjust');
                                const pcb = (t, on, ac, tabKey) => `<label style="display:flex;align-items:center;gap:4px;cursor:pointer;font-size:0.74rem;white-space:nowrap;">
                                    <input type="checkbox" data-role="${roleKey}" data-page="${pid}" data-type="${t}" ${tabKey ? `data-tab="${tabKey}"` : ''} ${on ? 'checked' : ''}
                                        onchange="SettingsModule.onPagePermChange(this)"
                                        style="width:13px;height:13px;cursor:pointer;accent-color:${ac};">
                                    <span style="color:${ac};font-weight:600;">${t === 'access' ? '접근' : t === 'write' ? '입력' : '수정'}</span>
                                </label>`;
                                return `<div style="border:1px solid var(--border-color);border-radius:6px;padding:6px 8px;background:var(--bg-secondary);">
                                    <div style="font-size:0.76rem;font-weight:600;color:var(--text-primary);margin-bottom:5px;">${_esc(pLabel)}</div>
                                    <div style="display:flex;gap:10px;flex-wrap:wrap;">
                                        ${pcb('access', pAccess, role.color)}
                                        ${pcb('write', pWrite, '#dc2626')}
                                        ${pcb('adjust', pAdjust, '#7c3aed')}
                                    </div>
                                    ${tabs.length ? `<div style="margin-top:6px;border-top:1px dashed var(--border-color);padding-top:6px;display:flex;flex-direction:column;gap:6px;">
                                        ${tabs.map(x => `<div style="padding-left:8px;border-left:2px solid var(--border-color);">
                                            <div style="font-size:0.74rem;color:var(--text-secondary);margin-bottom:3px;">${_esc(x.label)}</div>
                                            <div style="display:flex;gap:10px;flex-wrap:wrap;">
                                                ${['access', 'write', 'adjust'].filter(t => t === 'access' || x[t]).map(t =>
                                                    pcb(t, AuthModule.isTabGranted(roleKey, pid, x.key, t),
                                                        t === 'access' ? role.color : t === 'write' ? '#dc2626' : '#7c3aed', x.key)).join('')}
                                            </div>
                                        </div>`).join('')}
                                    </div>` : ''}
                                </div>`;
                            }).join('')}
                        </div>` : ''}
                    </div>`;
                }).join('')}
            </div>
        </div>`;
    }

    function renderUsersTab(el) {
        const users = AuthModule.getUsers();
        const roles = AuthModule.getRoles();
        const nonAdminRoles = roles.filter(r => r.key !== 'admin');
        const passwordMask = u => u.password ? '••••••' : '-';
        if (!_selectedPermRole || !nonAdminRoles.find(r => r.key === _selectedPermRole)) {
            _selectedPermRole = nonAdminRoles[0]?.key || null;
        }

        const COLOR_PRESETS = [
            { color:'#dc2626', bg:'#fee2e2' }, { color:'#2563eb', bg:'#dbeafe' },
            { color:'#d97706', bg:'#fef3c7' }, { color:'#16a34a', bg:'#dcfce7' },
            { color:'#7c3aed', bg:'#ede9fe' }, { color:'#0369a1', bg:'#e0f2fe' },
            { color:'#059669', bg:'#d1fae5' }, { color:'#9333ea', bg:'#fae8ff' },
            { color:'#c2410c', bg:'#ffedd5' }, { color:'#0f766e', bg:'#ccfbf1' },
        ];

        const isTrueAdmin = typeof AuthModule.isAdminUser === 'function' && AuthModule.isAdminUser();

        el.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:16px;">

            <!-- 관리자 전용 기능 안내 -->
            <div style="border:1px solid rgba(220,38,38,0.3);background:rgba(220,38,38,0.05);border-radius:10px;padding:12px 16px;">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">
                    <span class="material-symbols-outlined" style="font-size:1.1rem;color:#dc2626;">admin_panel_settings</span>
                    <strong style="font-size:0.88rem;color:#dc2626;">관리자(admin) 전용 기능</strong>
                    <span style="font-size:0.75rem;color:var(--text-muted);">— 아래 항목은 역할별 접근 권한을 아무리 허용해도 admin 계정만 할 수 있습니다.</span>
                </div>
                <ul style="margin:0;padding-left:20px;font-size:0.8rem;color:var(--text-secondary);line-height:1.9;">
                    ${ADMIN_ONLY_CAPABILITIES.map(c => `<li>${_esc(c)}</li>`).join('')}
                </ul>
                ${!isTrueAdmin ? `<div style="margin-top:8px;font-size:0.78rem;color:#dc2626;">
                    현재 로그인 계정은 admin이 아닙니다 — 위 항목은 화면에는 보이지만 저장을 시도하면 차단됩니다.
                </div>` : ''}
            </div>

            <!-- 상단: 사용자 목록 + 역할 관리 -->
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start;">

                <!-- 사용자 목록 -->
                <div class="card">
                    <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;">
                        <h4><span class="material-symbols-outlined">group</span> 사용자 목록</h4>
                        <button class="btn btn-primary btn-sm" onclick="SettingsModule.openUserModal()">
                            <span class="material-symbols-outlined">person_add</span> 사용자 추가
                        </button>
                    </div>
                    <div class="card-body" style="padding:0;">
                        <table class="data-table">
                            <thead><tr>
                                <th>ID</th><th>사진</th><th>이름</th><th>비밀번호</th><th>역할</th><th>상태</th><th>작업</th>
                            </tr></thead>
                            <tbody>
                            ${users.length === 0
                                ? `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px;">등록된 사용자가 없습니다.</td></tr>`
                                : users.map(u => `
                                <tr>
                                    <td style="font-weight:600;">${_esc(u.username)}</td>
                                    <td style="padding:6px 10px;">${_avatarHtml(u, 38)}</td>
                                    <td>${_esc(u.displayName)}</td>
                                    <td style="font-family:monospace;color:var(--text-muted);">${passwordMask(u)}</td>
                                    <td>${_roleBadgeHtml(u, roles)}</td>
                                    <td>
                                        <span style="color:${u.active !== false ? '#16a34a' : '#dc2626'};font-size:12px;font-weight:600;">
                                            ${u.active !== false ? '● 활성' : '○ 비활성'}
                                        </span>
                                    </td>
                                    <td style="white-space:nowrap;">
                                        <button class="btn btn-outline btn-sm" onclick="SettingsModule.openUserModal('${_esc(u.id)}')">수정</button>
                                        <button class="btn btn-sm" style="background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;"
                                            onclick="SettingsModule.deleteUser('${_esc(u.id)}')">삭제</button>
                                    </td>
                                </tr>`).join('')
                            }
                            </tbody>
                        </table>
                    </div>
                </div>

                <!-- 역할 관리 -->
                <div class="card">
                    <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;">
                        <h4><span class="material-symbols-outlined">badge</span> 역할 관리</h4>
                        <button class="btn btn-primary btn-sm" onclick="SettingsModule.openRoleModal()">
                            <span class="material-symbols-outlined">add</span> 역할 추가
                        </button>
                    </div>
                    <div class="card-body" style="padding:10px;">
                        <div style="display:flex;flex-direction:column;gap:6px;">
                            ${roles.map(r => `
                            <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;
                                        border:1px solid var(--border-color);border-radius:8px;background:var(--bg-primary);">
                                <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${r.color};flex-shrink:0;"></span>
                                <span style="padding:2px 10px;border-radius:10px;font-size:0.75rem;font-weight:700;background:${r.bg};color:${r.color};white-space:nowrap;">${_esc(r.label)}</span>
                                <span style="flex:1;font-size:0.78rem;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${_esc(r.description||'')}</span>
                                ${r.key !== 'admin' ? `
                                <button class="btn btn-sm btn-outline" style="flex-shrink:0;" onclick="SettingsModule.openRoleModal('${_esc(r.key)}')">수정</button>
                                <button class="btn btn-sm" style="flex-shrink:0;background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;" onclick="SettingsModule.deleteRole('${_esc(r.key)}')">삭제</button>
                                ` : `<span style="font-size:0.72rem;color:var(--text-muted);flex-shrink:0;">시스템</span>`}
                            </div>`).join('')}
                        </div>
                    </div>
                </div>
            </div>

            <!-- 하단: 역할별 접근 권한 (2-패널) -->
            <div class="card">
                <div class="card-header" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <h4 style="margin:0;"><span class="material-symbols-outlined">security</span> 역할별 접근 권한</h4>
                    <button type="button" class="btn btn-outline btn-sm" onclick="SettingsModule.fixShippingWritePermsNow()"
                        title="레이져운영자·레이져검사자에게 잘못 부여된 출하검사 그룹 입력 권한을 즉시 제거합니다.">
                        <span class="material-symbols-outlined" style="font-size:15px;vertical-align:middle;">cleaning_services</span>
                        출하검사 입력권한 정리
                    </button>
                </div>
                <div class="card-body" style="padding:0;">
                    <div style="display:grid;grid-template-columns:190px 1fr;min-height:280px;">
                        <!-- 역할 선택 사이드바 -->
                        <div style="border-right:1px solid var(--border-color);padding:10px;background:var(--bg-secondary);">
                            <div style="font-size:0.72rem;color:var(--text-muted);font-weight:700;margin-bottom:8px;letter-spacing:0.5px;">역할 선택</div>
                            <div style="display:flex;flex-direction:column;gap:3px;">
                                ${nonAdminRoles.map(r => `
                                <button id="rpBtn_${r.key}" onclick="SettingsModule.onRolePermSelect('${r.key}')"
                                    style="text-align:left;padding:8px 10px;border-radius:6px;cursor:pointer;font-size:0.82rem;font-weight:600;
                                           background:${_selectedPermRole === r.key ? r.bg : 'transparent'};
                                           color:${_selectedPermRole === r.key ? r.color : 'var(--text-secondary)'};
                                           border:none;border-left:3px solid ${_selectedPermRole === r.key ? r.color : 'transparent'};
                                           transition:all 0.15s;">
                                    ${_esc(r.label)}
                                </button>`).join('')}
                            </div>
                        </div>
                        <!-- 그룹 권한 패널 -->
                        <div id="umGroupPermsPanel">
                            ${_renderGroupPermsPanel(_selectedPermRole)}
                        </div>
                    </div>
                </div>
            </div>
        </div>`;
    }

    /* 사용자 추가/수정 모달 */
    function openUserModal(userId) {
        const users = AuthModule.getUsers();
        const u = userId ? users.find(x => x.id === userId) : null;
        const roles = AuthModule.getRoles();
        const selectedRoles = [...new Set((Array.isArray(u?.roles) ? u.roles : [u?.role || 'admin']).map(String).filter(Boolean))];
        const roleOptions = selected => roles.map(r => `<option value="${r.key}" ${selected === r.key ? 'selected' : ''}>${_esc(r.label)}</option>`).join('');
        const roleRow = (selected, canRemove) => `
            <div class="um-role-row" style="display:flex;gap:8px;align-items:center;margin-bottom:8px;">
                <select class="form-select um-role-select" style="flex:1;">
                    ${roleOptions(selected)}
                </select>
                <button type="button" class="btn btn-sm btn-outline" onclick="SettingsModule.addUserRoleRow()" title="역할 추가">
                    <span class="material-symbols-outlined" style="font-size:16px;">add</span>
                </button>
                ${canRemove ? `<button type="button" class="btn btn-sm" style="background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;" onclick="SettingsModule.removeUserRoleRow(this)" title="역할 삭제">
                    <span class="material-symbols-outlined" style="font-size:16px;">close</span>
                </button>` : ''}
            </div>`;
        _pendingPhoto = u ? undefined : null;
        _pendingSeal = u ? undefined : null;
        UIUtils.showModal(
            `<span class="material-symbols-outlined" style="vertical-align:middle;margin-right:6px;">manage_accounts</span> ${u ? '사용자 수정' : '사용자 추가'}`,
            `${_photoUploadHtml(u ? (u.photo || null) : null)}
            <div class="form-group"><label class="form-label">사용자 ID</label>
                <input type="text" class="form-input" id="umUsername" value="${_esc(u ? u.username : '')}" ${u ? 'readonly style="background:var(--bg-secondary);"' : ''} placeholder="영문/숫자">
            </div>
            <div class="form-group"><label class="form-label">이름</label>
                <input type="text" class="form-input" id="umDisplayName" value="${_esc(u ? u.displayName : '')}" placeholder="표시 이름">
            </div>
            ${_sealPreviewHtml(u ? (u.seal || null) : null, u ? (u.sealFont || 'gothic') : 'gothic')}
            <div class="form-group"><label class="form-label">비밀번호 ${u ? '(변경 시만 입력)' : ''}</label>
                <input type="password" class="form-input" id="umPassword" placeholder="${u ? '변경할 비밀번호' : '비밀번호'}">
            </div>
            <div class="form-group"><label class="form-label">전화번호</label>
                <input type="text" class="form-input" id="umPhone" value="${_esc(u ? (u.phone || '') : '')}" placeholder="010-0000-0000">
            </div>
            <div class="form-group"><label class="form-label">텔레그램 Chat ID <span style="font-size:.75rem;color:var(--text-muted);font-weight:400;">(@userinfobot 으로 확인)</span></label>
                <input type="text" class="form-input" id="umChatId" value="${_esc(u ? (u.chatId || '') : '')}" placeholder="예: 123456789">
            </div>
            <div class="form-group"><label class="form-label">Slack 멤버 ID <span style="font-size:.75rem;color:var(--text-muted);font-weight:400;">(Slack 프로필 ⋮ → 멤버 ID 복사)</span></label>
                <div style="display:flex;gap:8px;align-items:center;">
                    <input type="text" class="form-input" id="umSlackId" value="${_esc(u ? (u.slackId || '') : '')}" placeholder="예: U01ABCD2EFG" style="flex:1;min-width:0;">
                    <button type="button" class="btn btn-outline" style="white-space:nowrap;flex-shrink:0;" onclick="SettingsModule.testUserSlackDm()">DM 테스트</button>
                </div>
                <div id="umSlackTestStatus" style="font-size:0.82rem;margin-top:4px;"></div>
            </div>
            <div class="form-group"><label class="form-label">역할</label>
                <div id="umRoleRows">
                    ${selectedRoles.map((role, index) => roleRow(role, index > 0)).join('')}
                </div>
            </div>
            <div class="form-group"><label class="form-label">상태</label>
                <select class="form-select" id="umActive">
                    <option value="true" ${!u || u.active !== false ? 'selected' : ''}>활성</option>
                    <option value="false" ${u && u.active === false ? 'selected' : ''}>비활성</option>
                </select>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="SettingsModule.saveUser('${userId || ''}')">저장</button>`
        );
    }

    function addUserRoleRow() {
        const wrap = document.getElementById('umRoleRows');
        if (!wrap) return;
        const roles = AuthModule.getRoles() || [];
        const row = document.createElement('div');
        row.className = 'um-role-row';
        row.style.cssText = 'display:flex;gap:8px;align-items:center;margin-bottom:8px;';
        row.innerHTML = `
            <select class="form-select um-role-select" style="flex:1;">
                ${roles.map(r => `<option value="${r.key}">${_esc(r.label)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-sm btn-outline" onclick="SettingsModule.addUserRoleRow()" title="역할 추가">
                <span class="material-symbols-outlined" style="font-size:16px;">add</span>
            </button>
            <button type="button" class="btn btn-sm" style="background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;" onclick="SettingsModule.removeUserRoleRow(this)" title="역할 삭제">
                <span class="material-symbols-outlined" style="font-size:16px;">close</span>
            </button>`;
        wrap.appendChild(row);
    }

    function removeUserRoleRow(button) {
        const wrap = document.getElementById('umRoleRows');
        const rows = wrap ? Array.from(wrap.querySelectorAll('.um-role-row')) : [];
        if (rows.length <= 1) {
            UIUtils.toast('역할은 최소 1개 이상 필요합니다.', 'warning');
            return;
        }
        const row = button ? button.closest('.um-role-row') : null;
        if (row) row.remove();
    }

    function saveUser(userId) {
        if (!_requireTrueAdmin('사용자 계정 관리는 관리자 계정만 할 수 있습니다.')) return;
        const username    = (document.getElementById('umUsername')    || {}).value || '';
        const displayName = (document.getElementById('umDisplayName') || {}).value || '';
        const password    = (document.getElementById('umPassword')    || {}).value || '';
        const phone       = (document.getElementById('umPhone')       || {}).value || '';
        const chatId      = (document.getElementById('umChatId')      || {}).value || '';
        const slackId     = String((document.getElementById('umSlackId') || {}).value || '').trim().toUpperCase();
        const sealFont    = (document.getElementById('umSealFont')    || {}).value || 'gothic';
        const selectedRoles = Array.from(document.querySelectorAll('.um-role-select'))
            .map(select => String(select.value || '').trim())
            .filter(Boolean);
        const roles = [...new Set(selectedRoles)];
        const role = roles[0] || 'operator';
        const active      = (document.getElementById('umActive')      || {}).value !== 'false';

        if (!username.trim()) { UIUtils.toast('사용자 ID를 입력하세요.', 'warning'); return; }
        if (!displayName.trim()) { UIUtils.toast('이름을 입력하세요.', 'warning'); return; }
        if (slackId && !/^[UW][A-Z0-9]{6,}$/.test(slackId)) {
            UIUtils.toast('Slack 멤버 ID는 U 또는 W로 시작하는 영문·숫자입니다.', 'warning'); return;
        }

        const users = AuthModule.getUsers();
        if (userId) {
            /* 수정 */
            const idx = users.findIndex(u => u.id === userId);
            if (idx < 0) return;
            const photo = _pendingPhoto !== undefined ? (_pendingPhoto || null) : (users[idx].photo || null);
            const seal = _pendingSeal !== undefined ? (_pendingSeal || null) : (users[idx].seal || null);
            users[idx] = { ...users[idx], displayName: displayName.trim(), phone: phone.trim(), chatId: chatId.trim(), slackId, photo, seal, sealFont, role, roles, active,
                           ...(password ? { password } : {}) };
        } else {
            /* 추가 */
            if (!password) { UIUtils.toast('비밀번호를 입력하세요.', 'warning'); return; }
            if (users.find(u => u.username === username.trim())) {
                UIUtils.toast('이미 존재하는 사용자 ID입니다.', 'warning'); return;
            }
            users.push({ id: 'user_' + Date.now(), username: username.trim(),
                         displayName: displayName.trim(), password, phone: phone.trim(), chatId: chatId.trim(), slackId, photo: _pendingPhoto || null, seal: _pendingSeal || null, sealFont, role, roles, active, createdAt: new Date().toISOString() });
        }
        _pendingPhoto = null;
        _pendingSeal = null;
        AuthModule.saveUsers(users);
        UIUtils.closeModal();
        UIUtils.toast('저장되었습니다.', 'success');
        SettingsModule.switchTab('users');
    }

    function deleteUser(userId) {
        if (!_requireTrueAdmin('사용자 계정 관리는 관리자 계정만 할 수 있습니다.')) return;
        const users = AuthModule.getUsers();
        const target = users.find(u => u.id === userId);
        if (!target) return;
        const hasAdminRole = user => (Array.isArray(user?.roles) ? user.roles : [user?.role]).some(role => String(role || '') === 'admin');
        const admins = users.filter(u => hasAdminRole(u) && u.active !== false);
        if (hasAdminRole(target) && admins.length <= 1) {
            UIUtils.toast('마지막 관리자 계정은 삭제할 수 없습니다.', 'warning'); return;
        }
        if (!confirm(`'${target.displayName}' 사용자를 삭제하시겠습니까?`)) return;
        AuthModule.saveUsers(users.filter(u => u.id !== userId));
        UIUtils.toast('삭제되었습니다.', 'success');
        SettingsModule.switchTab('users');
    }

    /* 권한 체크박스 변경 (data-type="access"|"write") */
    /* 역할 사이드바에서 역할 선택 */
    function onRolePermSelect(roleKey) {
        _selectedPermRole = roleKey;
        const roles = AuthModule.getRoles();
        roles.filter(r => r.key !== 'admin').forEach(r => {
            const btn = document.getElementById(`rpBtn_${r.key}`);
            if (!btn) return;
            const active = r.key === roleKey;
            btn.style.background = active ? r.bg : 'transparent';
            btn.style.color = active ? r.color : 'var(--text-secondary)';
            btn.style.borderLeft = `3px solid ${active ? r.color : 'transparent'}`;
        });
        const panel = document.getElementById('umGroupPermsPanel');
        if (panel) panel.innerHTML = _renderGroupPermsPanel(roleKey);
    }

    /** 레이져운영자·레이져검사자에게 잘못 부여된 "출하검사" 그룹 입력 권한을 즉시 정리한다.
     *  앱 로드 시 자동으로 한 번 실행되지만, 배포 시점에 이미 로그인돼 있던 세션에는 반영되지
     *  않을 수 있어 관리자가 이 화면에서 바로 다시 실행할 수 있게 둔다. */
    function fixShippingWritePermsNow() {
        if (typeof AuthModule === 'undefined' || !AuthModule.fixShippingWritePermsNow) {
            UIUtils.toast('정리 기능을 사용할 수 없습니다.', 'error');
            return;
        }
        const result = AuthModule.fixShippingWritePermsNow();
        if (result.skippedNullRoles && result.skippedNullRoles.length) {
            UIUtils.toast(
                result.skippedNullRoles.map(k => k === 'laser_op' ? '레이져운영자' : '레이져검사자').join(', ') +
                '가 "전체 접근" 상태라 이 정리로는 못 건드립니다. 역할 화면에서 개별 권한으로 먼저 바꿔주세요.',
                'warning'
            );
        } else if (result.changedCount > 0) {
            UIUtils.toast(result.changedCount + '건 정리했습니다.', 'success');
        } else {
            UIUtils.toast('이미 정리되어 있습니다.', 'info');
        }
        onRolePermSelect(_selectedPermRole);
    }

    async function _saveAndRefreshRolePerms(roleKey, perms, toastMessage) {
        await AuthModule.savePermissions(perms);
        _selectedPermRole = roleKey;
        const panel = document.getElementById('umGroupPermsPanel');
        if (panel) {
            panel.innerHTML = _renderGroupPermsPanel(roleKey);
        } else if (currentTab === 'users') {
            const content = document.getElementById('settingsContent');
            if (content) renderUsersTab(content);
        }
        if (toastMessage) UIUtils.toast(toastMessage, 'success');
    }

    let _permSaving = false;

    /* 그룹 체크박스 변경 → 그룹 내 전체 페이지에 적용 */
    async function onGroupPermChange(el) {
        if (_permSaving) return;
        _permSaving = true;
        try { await _onGroupPermChangeInner(el); } finally { _permSaving = false; }
    }
    async function _onGroupPermChangeInner(el) {
        if (!_requireTrueAdmin('권한 매트릭스 변경은 관리자 계정만 할 수 있습니다.')) {
            el.checked = !el.checked; // 클릭으로 이미 바뀐 체크 표시를 원래대로 되돌린다.
            return;
        }
        const roleKey  = el.dataset.role;
        const groupKey = el.dataset.group;
        const type     = el.dataset.type;
        const checked  = el.checked;
        const groups   = AuthModule.PAGE_GROUPS || [];
        const group    = groups.find(g => g.key === groupKey);
        if (!group) return;

        const raw = AuthModule.getPermissions();
        const perms = JSON.parse(JSON.stringify(raw));
        let rp = perms[roleKey];
        if (rp === null) {
            const all = AuthModule.ALL_PAGES.map(p => p.id);
            rp = { access: [...all], write: [...all], adjust: [...all] };
        } else if (!rp || typeof rp !== 'object') {
            rp = { access: [], write: [], adjust: [] };
        } else {
            rp = { access: [...(rp.access||[])], write: [...(rp.write||[])], adjust: [...(rp.adjust||rp.write||[])], tabDeny: rp.tabDeny };
        }

        const pids = group.pages;
        AuthModule.clearTabDeny(rp, pids, type === 'access' ? (checked ? ['access'] : null)
            : type === 'write' ? (checked ? ['access', 'write'] : ['write'])
            : (checked ? ['access', 'adjust'] : ['adjust']));
        if (type === 'access') {
            if (checked) {
                pids.forEach(pid => { if (!rp.access.includes(pid)) rp.access.push(pid); });
            } else {
                rp.access = rp.access.filter(pid => !pids.includes(pid));
                rp.write  = rp.write.filter(pid => !pids.includes(pid));
                rp.adjust = rp.adjust.filter(pid => !pids.includes(pid));
                const writeCb = document.querySelector(`input[data-role="${roleKey}"][data-group="${groupKey}"][data-type="write"]`);
                if (writeCb) writeCb.checked = false;
                const adjustCb = document.querySelector(`input[data-role="${roleKey}"][data-group="${groupKey}"][data-type="adjust"]`);
                if (adjustCb) adjustCb.checked = false;
            }
        } else if (type === 'write') {
            if (checked) {
                pids.forEach(pid => {
                    if (!rp.access.includes(pid)) rp.access.push(pid);
                    if (!rp.write.includes(pid)) rp.write.push(pid);
                });
                const accessCb = document.querySelector(`input[data-role="${roleKey}"][data-group="${groupKey}"][data-type="access"]`);
                if (accessCb) accessCb.checked = true;
            } else {
                rp.write = rp.write.filter(pid => !pids.includes(pid));
            }
        } else if (type === 'adjust') {
            if (checked) {
                pids.forEach(pid => {
                    if (!rp.access.includes(pid)) rp.access.push(pid);
                    if (!rp.adjust.includes(pid)) rp.adjust.push(pid);
                });
                const accessCb = document.querySelector(`input[data-role="${roleKey}"][data-group="${groupKey}"][data-type="access"]`);
                if (accessCb) accessCb.checked = true;
            } else {
                rp.adjust = rp.adjust.filter(pid => !pids.includes(pid));
            }
        }
        perms[roleKey] = rp;
        await _saveAndRefreshRolePerms(roleKey, perms, '권한이 저장되었습니다.');
    }

    /* 그룹 카드 안에서 "페이지별 설정" 펼침/접힘 토글 */
    function togglePermGroupExpand(groupKey) {
        if (_expandedPermGroups.has(groupKey)) _expandedPermGroups.delete(groupKey);
        else _expandedPermGroups.add(groupKey);
        const panel = document.getElementById('umGroupPermsPanel');
        if (panel) panel.innerHTML = _renderGroupPermsPanel(_selectedPermRole);
    }

    /* 개별 페이지 권한 체크박스 변경 (그룹 펼침 상태에서) */
    async function onPagePermChange(el) {
        if (_permSaving) return;
        _permSaving = true;
        try { await _onPagePermChangeInner(el); } finally { _permSaving = false; }
    }
    async function _onPagePermChangeInner(el) {
        if (!_requireTrueAdmin('권한 매트릭스 변경은 관리자 계정만 할 수 있습니다.')) {
            el.checked = !el.checked;
            return;
        }
        const roleKey = el.dataset.role;
        const pageId  = el.dataset.page;
        const type    = el.dataset.type;
        const checked = el.checked;

        const raw = AuthModule.getPermissions();
        const perms = JSON.parse(JSON.stringify(raw));
        let rp = perms[roleKey];
        if (rp === null) {
            const all = AuthModule.ALL_PAGES.map(p => p.id);
            rp = { access: [...all], write: [...all], adjust: [...all] };
        } else if (!rp || typeof rp !== 'object') {
            rp = { access: [], write: [], adjust: [] };
        } else {
            rp = { access: [...(rp.access||[])], write: [...(rp.write||[])], adjust: [...(rp.adjust||rp.write||[])], tabDeny: rp.tabDeny };
        }
        const add = (list, id) => { if (!list.includes(id)) list.push(id); };
        const del = (list, id) => { const i = list.indexOf(id); if (i >= 0) list.splice(i, 1); };
        const tabKey = el.dataset.tab;
        if (tabKey) {
            perms[roleKey] = AuthModule.setTabPerm(rp, pageId, tabKey, type, checked);
            await _saveAndRefreshRolePerms(roleKey, perms, '탭 권한이 저장되었습니다.');
            return;
        }
        AuthModule.clearTabDeny(rp, [pageId], type === 'access' ? (checked ? ['access'] : null)
            : type === 'write' ? (checked ? ['access', 'write'] : ['write'])
            : (checked ? ['access', 'adjust'] : ['adjust']));

        if (type === 'access') {
            if (checked) { add(rp.access, pageId); }
            else { del(rp.access, pageId); del(rp.write, pageId); del(rp.adjust, pageId); }
        } else if (type === 'write') {
            if (checked) { add(rp.access, pageId); add(rp.write, pageId); }
            else { del(rp.write, pageId); }
        } else if (type === 'adjust') {
            if (checked) { add(rp.access, pageId); add(rp.adjust, pageId); }
            else { del(rp.adjust, pageId); }
        }
        perms[roleKey] = rp;
        await _saveAndRefreshRolePerms(roleKey, perms, '페이지 권한이 저장되었습니다.');
    }

    /* 전체 접근 허용 / 전체 입력 허용 / 전체 해제 */
    async function toggleAllGroupPerm(roleKey, mode) {
        if (!_requireTrueAdmin('권한 매트릭스 변경은 관리자 계정만 할 수 있습니다.')) return;
        if (_permSaving) return;
        _permSaving = true;
        try {
            const raw = AuthModule.getPermissions();
            /* 참조 복사 방지: 깊은 복사 */
            const perms = JSON.parse(JSON.stringify(raw));
            const all = AuthModule.ALL_PAGES.map(p => p.id);
            const cur = perms[roleKey] && typeof perms[roleKey] === 'object' && !Array.isArray(perms[roleKey]) ? perms[roleKey] : {};
            if (mode === 'access') {
                perms[roleKey] = { access: [...all], write: cur.write || [], adjust: cur.adjust || [] };
            } else if (mode === 'write') {
                perms[roleKey] = { access: [...all], write: [...all], adjust: cur.adjust || [] };
            } else if (mode === 'adjust') {
                perms[roleKey] = { access: [...all], write: cur.write || [], adjust: [...all] };
            } else {
                perms[roleKey] = { access: [], write: [], adjust: [] };
            }
            // 전체 허용/해제한 종류의 탭 제한은 지우고, 건드리지 않은 종류는 그대로 둔다
            const clearedTypes = mode === 'access' ? ['access'] : mode === 'write' ? ['access', 'write'] : mode === 'adjust' ? ['access', 'adjust'] : ['access', 'write', 'adjust'];
            if (cur.tabDeny) {
                perms[roleKey].tabDeny = cur.tabDeny;
                AuthModule.clearTabDeny(perms[roleKey], all, clearedTypes);
            }
            const message = mode === 'access'
                ? '전체 접근 권한이 허용되었습니다.'
                : mode === 'write'
                    ? '전체 입력 권한이 허용되었습니다.'
                    : mode === 'adjust'
                        ? '전체 수정 권한이 허용되었습니다.'
                        : '전체 권한이 해제되었습니다.';
            await _saveAndRefreshRolePerms(roleKey, perms, message);
        } finally {
            _permSaving = false;
        }
    }

    /* 역할 추가/수정 모달 */
    function openRoleModal(roleKey) {
        const roles = AuthModule.getRoles();
        const r = roleKey ? roles.find(x => x.key === roleKey) : null;
        const COLOR_PRESETS = [
            { color:'#dc2626', bg:'#fee2e2' }, { color:'#2563eb', bg:'#dbeafe' },
            { color:'#d97706', bg:'#fef3c7' }, { color:'#16a34a', bg:'#dcfce7' },
            { color:'#7c3aed', bg:'#ede9fe' }, { color:'#0369a1', bg:'#e0f2fe' },
            { color:'#059669', bg:'#d1fae5' }, { color:'#9333ea', bg:'#fae8ff' },
            { color:'#c2410c', bg:'#ffedd5' }, { color:'#0f766e', bg:'#ccfbf1' },
        ];
        UIUtils.showModal(
            r ? '역할 수정' : '역할 추가',
            `<div class="form-group">
                <label class="form-label">역할 키 <span style="color:var(--text-muted);font-size:0.78rem;">(영문/숫자/_)</span></label>
                <input type="text" class="form-input" id="rmKey" value="${_esc(r?.key||'')}"
                    ${r ? 'readonly style="background:var(--bg-secondary);"' : ''}
                    placeholder="예: paint_inspector">
            </div>
            <div class="form-group">
                <label class="form-label">역할 이름</label>
                <input type="text" class="form-input" id="rmLabel" value="${_esc(r?.label||'')}" placeholder="예: 도장검사자">
            </div>
            <div class="form-group">
                <label class="form-label">설명 <span style="color:var(--text-muted);font-size:0.78rem;">(선택)</span></label>
                <input type="text" class="form-input" id="rmDesc" value="${_esc(r?.description||'')}" placeholder="역할 설명">
            </div>
            <div class="form-group">
                <label class="form-label">색상 프리셋</label>
                <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
                    ${COLOR_PRESETS.map(cp => `
                    <div onclick="document.getElementById('rmColor').value='${cp.color}';document.getElementById('rmBg').value='${cp.bg}';"
                        style="width:28px;height:28px;border-radius:50%;background:${cp.bg};border:2px solid ${cp.color};cursor:pointer;"></div>`).join('')}
                </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                <div class="form-group">
                    <label class="form-label">글자색</label>
                    <input type="color" class="form-input" id="rmColor" value="${r?.color||'#2563eb'}" style="height:38px;padding:2px 4px;">
                </div>
                <div class="form-group">
                    <label class="form-label">배경색</label>
                    <input type="color" class="form-input" id="rmBg" value="${r?.bg||'#dbeafe'}" style="height:38px;padding:2px 4px;">
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="SettingsModule.saveRole(${r ? `'${_esc(r.key)}'` : 'null'})">저장</button>`
        );
    }

    /* 역할 저장 */
    async function saveRole(editKey) {
        if (!_requireTrueAdmin('역할 관리는 관리자 계정만 할 수 있습니다.')) return;
        const key   = editKey || (document.getElementById('rmKey')?.value||'').trim().replace(/[^a-z0-9_]/gi,'_').toLowerCase();
        const label = (document.getElementById('rmLabel')?.value||'').trim();
        const desc  = (document.getElementById('rmDesc')?.value||'').trim();
        const color = document.getElementById('rmColor')?.value || '#2563eb';
        const bg    = document.getElementById('rmBg')?.value || '#dbeafe';
        if (!key || !label) { UIUtils.toast('역할 키와 이름은 필수입니다.', 'error'); return; }
        const roles = AuthModule.getRoles();
        if (!editKey && roles.some(r => r.key === key)) { UIUtils.toast('이미 존재하는 역할 키입니다.', 'error'); return; }
        const newRole = { key, label, color, bg, description: desc, canWrite: true };
        const newRoles = editKey
            ? roles.map(r => r.key === editKey ? { ...r, ...newRole } : r)
            : [...roles, newRole];
        await AuthModule.saveRoles(newRoles);
        UIUtils.closeModal();
        UIUtils.toast(editKey ? '역할이 수정되었습니다.' : '역할이 추가되었습니다.', 'success');
        SettingsModule.switchTab('users');
    }

    /* 역할 삭제 */
    function deleteRole(roleKey) {
        if (!_requireTrueAdmin('역할 관리는 관리자 계정만 할 수 있습니다.')) return;
        const roles = AuthModule.getRoles();
        const r = roles.find(x => x.key === roleKey);
        UIUtils.confirm(`"${r?.label || roleKey}" 역할을 삭제하시겠습니까?`, async () => {
            const newRoles = roles.filter(x => x.key !== roleKey);
            await AuthModule.saveRoles(newRoles);
            if (_selectedPermRole === roleKey) _selectedPermRole = null;
            UIUtils.toast('역할이 삭제되었습니다.', 'success');
            SettingsModule.switchTab('users');
        });
    }

    /* 하위 호환: 구형 onPermChange (개별 페이지 직접 변경) */
    function onPermChange(checkbox) {
        if (!_requireTrueAdmin('권한 매트릭스 변경은 관리자 계정만 할 수 있습니다.')) {
            checkbox.checked = !checkbox.checked;
            return;
        }
        const role   = checkbox.dataset.role;
        const pageId = checkbox.dataset.page;
        const type   = checkbox.dataset.type || 'access';
        const perms  = AuthModule.getPermissions();
        let rp = perms[role];
        if (rp === null) { const all = AuthModule.ALL_PAGES.map(p => p.id); rp = { access:[...all], write:[...all] }; }
        else if (Array.isArray(rp)) { rp = { access:[...rp], write:[...rp] }; }
        else if (!rp || typeof rp !== 'object') { rp = { access:[], write:[] }; }
        else { rp = { access:[...(rp.access||[])], write:[...(rp.write||[])] }; }
        const list = [...(rp[type]||[])];
        if (checkbox.checked) {
            if (!list.includes(pageId)) list.push(pageId);
            if (type === 'write' && !rp.access.includes(pageId)) rp.access.push(pageId);
        } else {
            const idx = list.indexOf(pageId); if (idx >= 0) list.splice(idx, 1);
            if (type === 'access') { const wi = rp.write.indexOf(pageId); if (wi >= 0) rp.write.splice(wi, 1); }
        }
        rp[type] = list; perms[role] = rp;
        AuthModule.savePermissions(perms);
    }
    function toggleAllPerm(role, grant) {
        if (!_requireTrueAdmin('권한 매트릭스 변경은 관리자 계정만 할 수 있습니다.')) return;
        const perms = AuthModule.getPermissions();
        const all = AuthModule.ALL_PAGES.map(p => p.id);
        perms[role] = grant ? { access:[...all], write:[...all] } : { access:[], write:[] };
        AuthModule.savePermissions(perms);
        SettingsModule.switchTab('users');
    }

    return {
        render,
        saveTelegramConfig, testAlimtalk, saveSlackConfig, testSlackNotify, testUserSlackDm,
        openUserModal, addUserRoleRow, removeUserRoleRow, saveUser, deleteUser, onPermChange, toggleAllPerm,
        onRolePermSelect, onGroupPermChange, togglePermGroupExpand, onPagePermChange, toggleAllGroupPerm, openRoleModal, saveRole, deleteRole,
        fixShippingWritePermsNow,
        switchTab,
        openProductMasterAdd,
        openAddProductModal,
        loadProductTemplate,
        onTemplateCarModelChange,
        saveProduct,
        viewProduct,
        editProduct,
        updateProduct,
        onProductProcessChange,
        onLaserCtSplitInput,
        removeProcessRow,
        cleanupEmptyProcessRows,
        migrateInspectionTypes,
        applyLaserCtDefaults,
        removeProduct,
        addProductPaintRow,
        removeProductPaintRow,
        onProductPaintSpecChange,
        onProductPaintMainSelect,
        onProductPaintSupplierFilter,
        onProductPaintSupplierChange,
        migrateOnePaintTag,
        migrateAllPaintTags,
        openBulkPaintModal,
        confirmBulkPaintApply,
        migrateInjPriceToUnitPrice,
        fixProcessWordCarModels,
        _applyProdPriceToMat,
        _onInjectMatPriceHint,
        _syncInjMatPriceFromProduct,
        updateProductInjInfo,
        updateLinkedProductOptions,
        onProdInjFiltCarChange,
        onProdInjFiltPartChange,
        onProdInjFiltChange,
        resetProdInjFilter,
        downloadProductCSV,
        openProductUploadModal,
        handleProductUploadFile,
        handleProductUploadText,
        confirmProductUpload,
        openAddInjectMatModal,
        saveInjectMat,
        viewInjectMat,
        editInjectMat,
        updateInjectMat,
        removeInjectMat,
        downloadInjectMatCSV,
        openInjectMatUploadModal,
        handleInjectMatUploadFile,
        handleInjectMatUploadText,
        confirmInjectMatUpload,
        _onRawMatSelect,
        _onInjectMatCarModelChange,
        addInjMatProductSlot,
        removeInjMatProductSlot,
        switchDefectSubTab,
        loadDefaultInjectionDefects,
        cleanupDuplicateDefects,
        openAddDefectModal,
        saveDefect,
        viewDefect,
        editDefect,
        updateDefect,
        removeDefect,
        _defectDragStart,
        _defectDragOver,
        _defectDragLeave,
        _defectDragEnd,
        _defectDrop,
        openBulkFixPaintRefModal,
        _onBulkFixSupplierChange,
        _paintInlineAdd,
        _paintInlineConfirm,
        _confirmBulkFixPaintRef,
        _removeDefectImage,
        _initDefectImagePaste,
        openAddPaintModal,
        savePaint,
        viewPaint,
        viewPaintProducts,
        editPaint,
        updatePaint,
        autoFillPaintItemTypes,
        bulkSetSharedPaintItemType,
        openPaintValidationModal,
        clearMissingPaintRef,
        deleteUnlinkedPaintFromValidation,
        removePaint,
        downloadPaintCSV,
        openPaintUploadModal,
        handlePaintUploadFile,
        handlePaintUploadText,
        confirmPaintUpload,
        onPaintUploadModeChange,
        backupAll,
        restoreFromFile,
        previewBulkReplace,
        applyGlobalNewVal,
        bulkCheckAll,
        executeBulkReplace,
        migrateProcessNames,
        migrateSupplierName,
        migrateExpDates,
        clearAllData,
        filterProductList,
        filterPaintList,
        filterInjectMatList,
        previewPersonPhoto,
        clearPersonPhoto,
        generateUserSeal,
        clearUserSeal,
        renderInspectorsTab,
        openAddInspectorModal,
        saveInspector,
        editInspector,
        updateInspector,
        removeInspector,
        renderCertificationTab,
        openCertificationModal,
        saveCertification,
        removeCertification,
        showCertificationSheet,
        exportCertificationData,
        renderOperatorsTab,
        openAddOperatorModal,
        saveOperator,
        editOperator,
        updateOperator,
        removeOperator,
        // 원재료 관리
        renderRawMatTab,
        filterRawMatList,
        openAddRawMatModal,
        saveRawMat,
        viewRawMat,
        editRawMat,
        updateRawMat,
        removeRawMat,
        downloadRawMatCSV,
        openUploadRawMatModal,
        uploadRawMatCSV,
        _syncRawMatUsedFor,
        _filterRawMatOptions,
        seedTestData: async function() {
            if (typeof DevSeed === 'undefined') {
                UIUtils.toast('dev-seed.js가 로드되지 않았습니다.', 'error');
                return;
            }
            await DevSeed.run();
        },
        scanInjLotNumbers,
        scanInjLotErrorsData,
        repairInjLotNumbers,
        // 생산계획 매칭 검토
        openMfgMatchingReview,
        autoLinkProductIds,
        autoLinkAllProductIds,
        _onMatchInput,
        _filterMatchTable,
        applyMfgMatching,
        checkPartNameDuplicate,
        showDuplicatePartNameReport,
        buildProductValidationPanel,
        _filterInjPickList,
        _applyInjPickMat,
        saveApiBase,
        clearApiBase,
        refreshSystemInfo,
        saveImageStoragePolicy,
        migrateSubMaterialPhotos,
        createAllPhotoDirs,
        addPhotoDir,
        removePhotoDir,
        _askCascadeRename,
        _doCascadeRename,
        deleteRecordsByPartNames,
        openInvPartNameEditModal,
        applyInvPartNameEdit,
        // 제조 공정 관리 — 주공정
        renderProcessTab,
        openAddProcessModal,
        addProcess,
        editProcess,
        updateProcess,
        removeProcess,
        moveProcess,
        // 세부 공정 관리
        selectMainForSub,
        openAddSubProcessModal,
        addSubProcess,
        editSubProcess,
        updateSubProcess,
        removeSubProcess,
        moveSubProcess,
        renderDocumentDesignTab,
        selectDocumentDesign,
        createDocumentDesign,
        createDocumentDesignFromUpload,
        updateDocumentDesignMeta,
        addDocumentElement,
        selectDocumentElement,
        updateDocumentElement,
        removeDocumentElement,
        saveActiveDocumentDesign,
        removeDocumentDesign,
        resetDocumentDesigns,
        handleDocumentDesignReferenceUpload,
        clearDocumentDesignReference,
        resetDocumentReferenceView,
        startDocumentReferenceDrag,
        startDocumentElementDrag,
    };

    // ── 제작품목 연결 (제품 마스터에서 선택) ─────────────────────────────
    function openMfgProductMapping(matId) {
        const mat = Storage.getById(INJECT_MAT_STORE, matId);
        if (!mat) { UIUtils.toast('사출자재를 찾을 수 없습니다.', 'error'); return; }

        const allProducts = Storage.getAll(PRODUCTS_STORE) || [];
        // 같은 차종 제품 우선, 없으면 전체
        const sameModel = allProducts.filter(p => p.carModel === mat.carModel);
        const targetProds = sameModel.length > 0 ? sameModel : allProducts;

        // 제품 선택 옵션 생성 (품명 + 컬러)
        const makeOptions = (selectedVal) => {
            const blank = `<option value="">-- 선택 안함 --</option>`;
            return blank + targetProds
                .sort((a, b) => (a.partName||'').localeCompare(b.partName||'', 'ko'))
                .map(p => {
                    const label = `${p.partName}${p.color ? ' / '+p.color : ' / (-)'}`;
                    const sel   = selectedVal && selectedVal.trim() === (p.partName||'').trim() ? 'selected' : '';
                    return `<option value="${p.partName}" ${sel}>${label}</option>`;
                }).join('');
        };

        const pNameSet = new Set(allProducts.map(p => (p.partName||'').trim()));
        const cur1 = (mat.mfgProductName  || '').trim();
        const cur2 = (mat.mfgProductName2 || '').trim();
        const isBad1 = cur1 && !pNameSet.has(cur1);
        const isBad2 = cur2 && !pNameSet.has(cur2);

        const html = `
        <div style="display:flex;flex-direction:column;gap:14px;">
            <!-- 자재 정보 요약 -->
            <div style="padding:10px 14px;background:var(--bg-secondary);border:1px solid var(--border-color);
                        border-radius:8px;font-size:0.85rem;">
                <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;">
                    <span style="color:var(--text-muted);">차종</span>
                    <strong>${mat.carModel||'-'}</strong>
                    <span style="color:var(--text-muted);">사출부품명</span>
                    <strong>${mat.injPartName||'-'}</strong>
                    <span style="color:var(--text-muted);">컬러</span>
                    <span>${mat.injColor||'-'}</span>
                </div>
            </div>

            <div style="font-size:0.8rem;color:var(--text-secondary);background:rgba(59,130,246,0.06);
                        border:1px solid rgba(59,130,246,0.2);border-radius:6px;padding:8px 12px;">
                💡 제품 마스터에 등록된 품명 중에서 선택하세요.<br>
                제작품목1은 주 생산품, 제작품목2는 동일 금형으로 만드는 추가 품목입니다.
            </div>

            <!-- 제작품목1 -->
            <div>
                <label style="font-size:0.83rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:5px;">
                    제작품목1 (mfgProductName)
                    ${isBad1 ? `<span style="margin-left:6px;font-size:0.72rem;color:var(--accent-red);">
                        현재값 "${cur1}" — 제품마스터에 없음</span>` : ''}
                </label>
                <select id="mfgMapSel1" class="form-select" style="width:100%;">
                    ${makeOptions(cur1)}
                </select>
            </div>

            <!-- 제작품목2 -->
            <div>
                <label style="font-size:0.83rem;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:5px;">
                    제작품목2 (mfgProductName2)
                    <span style="font-weight:400;font-size:0.75rem;">(선택사항)</span>
                    ${isBad2 ? `<span style="margin-left:6px;font-size:0.72rem;color:var(--accent-red);">
                        현재값 "${cur2}" — 제품마스터에 없음</span>` : ''}
                </label>
                <select id="mfgMapSel2" class="form-select" style="width:100%;">
                    ${makeOptions(cur2)}
                </select>
            </div>
        </div>`;

        UIUtils.showModal('제작품목 연결',  html,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="SettingsModule.saveMfgProductMapping('${matId}')">
                <span class="material-symbols-outlined" style="font-size:1rem;">link</span> 연결 저장
             </button>`, 'md');
    }

    async function saveMfgProductMapping(matId) {
        const mfg1 = (document.getElementById('mfgMapSel1') || {}).value || '';
        const mfg2 = (document.getElementById('mfgMapSel2') || {}).value || '';

        if (!mfg1) {
            UIUtils.toast('제작품목1은 필수입니다.', 'warning');
            return;
        }

        const mat = Storage.getById(INJECT_MAT_STORE, matId);
        if (!mat) { UIUtils.toast('자재를 찾을 수 없습니다.', 'error'); return; }

        await Storage.update(INJECT_MAT_STORE, matId, {
            ...mat,
            mfgProductName:  mfg1,
            mfgProductName2: mfg2
        });

        UIUtils.closeModal();
        UIUtils.toast(`제작품목 연결 완료: "${mfg1}"${mfg2 ? ' / "'+mfg2+'"' : ''}`, 'success');
        renderTabContent();
    }

    // ── 특정 품명+컬러 레코드 전체 삭제 유틸 (테스트/정리용) ─────────────
    // 사용법: await SettingsModule.deleteRecordsByPartNames([{partName:'HOUSING-1PH',color:'BLACK'}, ...])
    async function deleteRecordsByPartNames(targets) {
        if (!Array.isArray(targets) || targets.length === 0) {
            console.warn('[deleteRecordsByPartNames] targets 배열을 전달하세요.'); return;
        }
        function matches(rec) {
            return targets.some(t => {
                const pnMatch = !t.partName || (rec.partName || '').trim() === t.partName.trim();
                const clMatch = !t.color   || (rec.color  || '').trim().toUpperCase() === t.color.trim().toUpperCase();
                return pnMatch && clMatch;
            });
        }
        const stores = [
            DB.STORES.INJECTION_INVENTORY,
            DB.STORES.INJECTION_INSPECTIONS,
            DB.STORES.PRODUCTION_PLANS,
            DB.STORES.PAINTING_INCOMING,
            DB.STORES.PAINTING_WORK,
            DB.STORES.PAINTING_INSPECTIONS,
            DB.STORES.PAINTING_OUTGOING,
            DB.STORES.SHIPPING_STANDBY,
            DB.STORES.SHIPPING_INSPECTIONS,
            DB.STORES.PRODUCT_INVENTORY,
            DB.STORES.PRODUCT_OUTGOING,
        ];
        let total = 0;
        for (const storeName of stores) {
            const recs = Storage.getAll(storeName) || [];
            const toDelete = recs.filter(matches);
            for (const rec of toDelete) {
                await Storage.remove(storeName, rec.id);
                total++;
            }
            if (toDelete.length > 0) console.log(`[삭제] ${storeName}: ${toDelete.length}건`);
        }
        console.log(`✅ 총 ${total}건 삭제 완료`);
        UIUtils.toast(`총 ${total}건 삭제 완료`, total > 0 ? 'success' : 'info');
        return total;
    }
})();
