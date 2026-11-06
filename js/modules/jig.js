/**
 * 도장 JIG 수명 관리 모듈
 * - 도장 공정 제품만 JIG 등록 대상으로 표시
 * - 제품 정보의 도장-A / 도장-B 공정으로 라인 자동 구분
 * - 색상/품명 변형이 같은 JIG를 쓰는 경우 partAliases로 병합 관리
 */
var JigModule = (function () {
    const STORE = DB.STORES.JIG_MASTER;
    const LOG_STORE = DB.STORES.JIG_LOG;
    const DISPOSAL_KEY = 'painting_jig_disposal_v1';
    const CLEANING_KEY = 'painting_jig_cleaning_v1';
    const REPAIR_KEY = 'painting_jig_repair_v1';
    const LIFE_STANDARD_KEY = 'painting_jig_life_standard_v1';
    const LIFE_STANDARD_IMAGE_KEY = 'painting_jig_life_standard_image_v1';
    const A_LINE_CYCLE = 1092;
    const A_HANGER_CYCLE = 364; // 도장-A 행거: 1,092 스핀들을 1/3(칸 띄움)만 사용
    const B_LINE_CYCLE = 175;
    const LINE_ORDER_RATE = 1.01; // 101%
    const DEFAULT_PRODUCTION_MARGIN_PCT = 5; // 생산 필요수량 여유분 기본값(%) — 지그별 입력 가능
    const THICKNESS_JIG_COUNT = 3;
    const THICKNESS_STAGE_COUNT = 3;
    const THICKNESS_POINT_PHOTO_COUNT = 3;
    const THICKNESS_MM_COUNT = THICKNESS_JIG_COUNT * THICKNESS_STAGE_COUNT;
    const THICKNESS_STAGE_META = [
        { label: '초기', desc: '도장 전 지그 두께 측정' },
        { label: '1회 도장', desc: '스프레이 1회 후 측정' },
        { label: '2회 도장', desc: '스프레이 2회 후 측정' }
    ];
    const STANDARD_UPLOAD_ROLES = ['admin', 'prod_manager', 'quality_manager', 'paint_line_op'];

    let _currentLine = '';
    let _currentStatus = '';
    let _batchMergeRows = [];
    let _activeView = 'life';
    let _masterCarFilter = '';
    let _lifeCarFilter = '';
    let _preMesBulkCarFilter = '';
    let _showAsItems = false;
    let _jigPasteTargetId = '';
    let _jigPasteListenerReady = false;
    let _lifeStandardPasteArmed = false;
    let _lifeStandardImage = null;
    let _jigLifeFitBound = false;
    let _jigLifeFitRaf = 0;

    const _today = () => (UIUtils.today ? UIUtils.today() : new Date().toISOString().split('T')[0]);
    const _monthAgo = () => {
        if (UIUtils.monthAgo) return UIUtils.monthAgo();
        const d = new Date();
        d.setMonth(d.getMonth() - 1);
        return d.toISOString().split('T')[0];
    };
    const _fmt = n => (UIUtils.formatNumber ? UIUtils.formatNumber(n) : Number(n || 0).toLocaleString('ko-KR'));
    const _esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const _js = s => String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
    // "YYMMDD" / "YYYYMMDD" / "YYYY-MM-DD" → 저장용 "YYYY-MM-DD". 유효하지 않으면 '' 반환.
    const _normalizeYmd8 = v => {
        let s = String(v || '').replace(/[^0-9]/g, '');
        if (s.length === 6) s = '20' + s;          // YYMMDD → 20YYMMDD
        if (s.length !== 8) return '';
        const y = +s.slice(0, 4), m = +s.slice(4, 6), d = +s.slice(6, 8);
        if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return '';
        const dt = new Date(y, m - 1, d);
        if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return '';
        return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
    };
    // 저장값("YYYY-MM-DD" 등) → 화면 표시용 "YYMMDD" (6자리). 없으면 ''.
    const _ymd6 = v => {
        const s = String(v || '').replace(/[^0-9]/g, '');
        if (s.length === 8) return s.slice(2);
        if (s.length === 6) return s;
        return '';
    };

    function _calcOneJigFilm(pointMms) {
        const p0 = _numMm(pointMms[0]);
        const p1 = _numMm(pointMms[1]);
        const p2 = _numMm(pointMms[2]);
        if (!p0 || !p1 || !p2) {
            return { avg: 0, film1: 0, film2: 0 };
        }
        const film1 = Math.round((p1 - p0) * 1000) / 1000;
        const film2 = Math.round((p2 - p1) * 1000) / 1000;
        // 2회 측정이 1회보다 낮아도(캘리퍼스·도막 편차) 계산을 버리지 않는다.
        // 수명용 평균은 늘어난 도막만 쓴다. 둘 다 증가하면 (1회+2회)/2, 2회가 감소면 1회만.
        const pos = [];
        if (film1 > 0) pos.push(film1);
        if (film2 > 0) pos.push(film2);
        const avg = pos.length
            ? Math.round((pos.reduce(function (s, n) { return s + n; }, 0) / pos.length) * 100000) / 100000
            : 0;
        return { avg: avg, film1: film1, film2: film2 };
    }

    function _jigThicknessSlice(pointMms, jigIndex) {
        const base = jigIndex * THICKNESS_STAGE_COUNT;
        const arr = Array.isArray(pointMms) ? pointMms : [];
        return [arr[base], arr[base + 1], arr[base + 2]];
    }

    function _calcAvgFilmThickness(pointMms) {
        const avgs = [];
        for (let j = 0; j < THICKNESS_JIG_COUNT; j++) {
            const one = _calcOneJigFilm(_jigThicknessSlice(pointMms, j));
            if (one.avg > 0) avgs.push(one.avg);
        }
        if (!avgs.length) return 0;
        return Math.round((avgs.reduce(function (s, n) { return s + n; }, 0) / avgs.length) * 100000) / 100000;
    }

    function _calcFilmThicknessDetail(pointMms) {
        const parts = [];
        const avgs = [];
        for (let j = 0; j < THICKNESS_JIG_COUNT; j++) {
            const one = _calcOneJigFilm(_jigThicknessSlice(pointMms, j));
            if (one.avg > 0) {
                avgs.push(one.avg);
                parts.push('지그 ' + (j + 1) + ' ' + _fmtMm(one.avg) + ' mm');
            }
        }
        if (!avgs.length) {
            return {
                avg: 0,
                text: '지그별로 초기·1회·2회 두께를 입력하면 1회 평균 도막두께가 자동 계산됩니다.'
            };
        }
        const avg = Math.round((avgs.reduce(function (s, n) { return s + n; }, 0) / avgs.length) * 100000) / 100000;
        return {
            avg: avg,
            text: parts.join(' · ') + ' → 평균 ' + _fmtMm(avg) + ' mm'
        };
    }

    function _getThicknessPointMm(d, index) {
        const arr = Array.isArray(d.thicknessPointMm) ? d.thicknessPointMm : [];
        if (arr[index] != null && arr[index] !== '') return arr[index];
        if (index === 0 && d.initialThicknessMm) return d.initialThicknessMm;
        return '';
    }

    function _readThicknessPointsFromForm() {
        return Array.from({ length: THICKNESS_MM_COUNT }, function (_, i) {
            return document.getElementById('thicknessPointMm' + i)?.value || '';
        });
    }

    /** 수명 근거 계산: 제한두께 ÷ 1회 도막두께 = 도달 횟수, 관리 횟수 = 도달 × 90% */
    function _numMm(v) {
        const n = Number(String(v == null ? '' : v).replace(/,/g, ''));
        return Number.isFinite(n) && n > 0 ? n : 0;
    }
    function _calcLifeFromThickness(limitMm, filmMm) {
        const limit = _numMm(limitMm);
        const film = _numMm(filmMm);
        if (!limit || !film) return { limitCoatCount: 0, manageCount: 0 };
        // 도달 횟수를 정수로 먼저 내려버리면(예: 43.6→43) 관리횟수 계산에도 오차가 누적된다.
        // 소수 1자리까지 남겨 표시하고, 관리횟수(90%)는 그 값 기준으로 내림한다.
        const limitCoatCount = Math.round((limit / film) * 10) / 10;
        const manageCount = Math.floor(limitCoatCount * 0.9);
        return { limitCoatCount: limitCoatCount, manageCount: manageCount };
    }

    /** 측정 포인트가 있으면 저장값(옛 도막·관리횟수)보다 지금 계산을 우선한다. */
    function _derivedJigLife(j) {
        const filmFromPts = _calcAvgFilmThickness(j && j.thicknessPointMm);
        const film = filmFromPts || _numMm(j && j.filmThicknessMm);
        const calc = _calcLifeFromThickness(j && j.limitThicknessMm, film);
        return {
            film: film,
            limitCoat: calc.limitCoatCount || Number(j && j.limitCoatCount) || 0,
            manage: calc.manageCount || Number(j && j.maxCount) || 0,
            fromPoints: filmFromPts > 0
        };
    }

    let _jigLifeHealBusy = false;
    async function _healStaleJigLife() {
        if (_jigLifeHealBusy) return 0;
        const all = Storage.getAll(STORE) || [];
        const stale = [];
        all.forEach(function (j) {
            const life = _derivedJigLife(j);
            if (!life.fromPoints || !life.manage) return;
            const filmDiff = Math.abs(_numMm(j.filmThicknessMm) - life.film) > 0.00051;
            const coatDiff = Number(j.limitCoatCount) !== life.limitCoat;
            const maxDiff = Number(j.maxCount) !== life.manage;
            if (filmDiff || coatDiff || maxDiff) stale.push({ j: j, life: life });
        });
        if (!stale.length) return 0;
        _jigLifeHealBusy = true;
        try {
            for (let i = 0; i < stale.length; i++) {
                const item = stale[i];
                await Storage.update(STORE, item.j.id, {
                    filmThicknessMm: item.life.film,
                    limitCoatCount: item.life.limitCoat,
                    maxCount: item.life.manage
                });
            }
            return stale.length;
        } finally {
            _jigLifeHealBusy = false;
        }
    }
    function _fmtMm(v) {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) return '—';
        return (Math.round(n * 1000) / 1000).toString();
    }
    function _fmtMmDelta(v) {
        const n = Number(v);
        if (!Number.isFinite(n)) return '—';
        const abs = (Math.round(Math.abs(n) * 1000) / 1000).toString();
        if (n > 0) return '+' + abs;
        if (n < 0) return '−' + abs;
        return '0';
    }

    function _jigAvgIncreaseInner(one) {
        const ok = !!(one && one.avg > 0);
        const film2Down = ok && Number(one.film2) < 0;
        return '<div style="font-size:0.8rem;font-weight:800;color:var(--text-primary);white-space:nowrap;">평균 증가량</div>' +
            '<div style="font-size:0.68rem;color:var(--text-muted);margin:4px 0 10px;line-height:1.35;">1회·2회 도막 평균</div>' +
            '<div style="font-size:1.28rem;font-weight:800;color:' + (ok ? 'var(--accent-blue)' : 'var(--text-muted)') + ';white-space:nowrap;">' +
                // 평균 증가량: mm 는 소수 둘째 자리(0.00), ㎛ 는 정수(00㎛)
                (ok ? (Math.round(Number(one.avg) * 100) / 100).toFixed(2) + ' <span style="font-size:0.78rem;font-weight:700;">mm</span>' +
                    ' <span style="font-size:0.74rem;font-weight:600;color:var(--text-secondary);">(' +
                    Math.round(Number(one.avg) * 1000) + '㎛)</span>' : '—') +
            '</div>' +
            (ok
                ? '<div style="font-size:0.72rem;color:var(--text-secondary);margin-top:8px;white-space:nowrap;">1회 ' + _fmtMmDelta(one.film1) + ' · 2회 ' + _fmtMmDelta(one.film2) + '</div>' +
                  (film2Down ? '<div style="font-size:0.68rem;color:var(--text-muted);margin-top:4px;line-height:1.35;">2회가 1회보다 낮아 1회 도막으로 평균</div>' : '')
                : '<div style="font-size:0.68rem;color:var(--text-muted);margin-top:8px;">초기·1회·2회 입력 시 표시</div>');
    }

    function _jigAvgIncreaseCard(jigIndex, one) {
        return '<div id="jigAvgIncrease' + jigIndex + '" style="border:1px solid rgba(37,99,235,0.28);border-radius:8px;padding:10px 12px;background:rgba(37,99,235,0.05);display:flex;flex-direction:column;justify-content:center;min-width:0;">' +
            _jigAvgIncreaseInner(one) +
            '</div>';
    }

    function _updateJigAvgIncreaseDisplays(pointMms) {
        for (let j = 0; j < THICKNESS_JIG_COUNT; j++) {
            const el = document.getElementById('jigAvgIncrease' + j);
            if (!el) continue;
            el.innerHTML = _jigAvgIncreaseInner(_calcOneJigFilm(_jigThicknessSlice(pointMms, j)));
        }
    }
    function _fmtCountOrDash(v) {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) return '—';
        return _fmt(n);
    }
    const _isAdminUser = () => {
        // 앱 전역 관리자 판정(대표 role + roles 배열 모두 확인)과 일치시킨다.
        if (typeof AuthModule !== 'undefined' && typeof AuthModule.isAdminUser === 'function') {
            try { return !!AuthModule.isAdminUser(); } catch (e) { /* fall through */ }
        }
        const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser)
            ? AuthModule.getCurrentUser()
            : null;
        const roles = user ? [].concat(user.roles || [], user.role || []) : [];
        return roles.indexOf('admin') >= 0;
    };
    const _currentUser = () => {
        try {
            return (typeof AuthModule !== 'undefined' && typeof AuthModule.getCurrentUser === 'function')
                ? AuthModule.getCurrentUser()
                : null;
        } catch (e) {
            return null;
        }
    };
    // 현재 로그인 사용자의 표시 이름 (작업자 자동 입력용)
    const _currentUserName = () => {
        const u = _currentUser();
        return u ? String(u.name || u.displayName || u.username || '').trim() : '';
    };
    const _canUploadLifeStandard = () => {
        const user = _currentUser();
        return !!(user && STANDARD_UPLOAD_ROLES.includes(String(user.role || '')));
    };

    const JIG_MENUS = [
        { id: 'painting-jig', label: '메인', icon: 'dashboard' },
        { id: 'jig-management', label: '수명관리', icon: 'monitor_heart' },
        { id: 'jig-master', label: '도장 지그대장', icon: 'fact_check' },
        { id: 'jig-layout', label: '지그창고 레이아웃', icon: 'map' },
        { id: 'jig-disposal', label: '지그 폐기 대장', icon: 'delete_sweep' },
        { id: 'jig-ordering', label: '지그 발주 관리', icon: 'shopping_cart' },
        { id: 'jig-change-history', label: '조치 이력', icon: 'sync_alt' },
        { id: 'jig-repair-history', label: '지그수리 개선 이력', icon: 'build_circle' },
        { id: 'jig-life-standard', label: '지그수명기준서', icon: 'description' }
    ];

    function renderMenu(activePage) {
        return `
            <div class="mes-apple-menu-hero" style="padding:16px 20px;margin-bottom:20px;display:flex;gap:10px;flex-wrap:wrap;">
                ${JIG_MENUS.map(menu => {
                    const active = menu.id === activePage;
                    return `<button type="button" onclick="Router.navigate('${menu.id}')"
                        style="display:flex;align-items:center;gap:12px;padding:12px 18px;border-radius:14px;
                               border:${active ? '2px solid var(--accent-blue)' : '1.5px solid var(--border-color)'};
                               background:var(--bg-primary);color:var(--text-primary);
                               cursor:pointer;min-width:130px;text-align:left;box-shadow:0 1px 4px rgba(0,0,0,.06);">
                        <span style="display:inline-flex;align-items:center;justify-content:center;
                                     width:42px;height:42px;border-radius:10px;flex-shrink:0;
                                     background:${active ? 'var(--accent-blue)' : 'var(--bg-secondary)'};">
                            <span class="material-symbols-outlined" style="font-size:24px;color:${active ? '#fff' : 'var(--text-muted)'};">${menu.icon}</span>
                        </span>
                        <span style="display:flex;flex-direction:column;gap:2px;">
                            <span style="font-size:0.88rem;font-weight:700;white-space:nowrap;">${menu.label}</span>
                        </span>
                    </button>`;
                }).join('')}
            </div>`;
    }

    async function _loadConfigList(key) {
        try {
            const rows = await Storage.getConfigValue(key);
            return Array.isArray(rows) ? rows : [];
        } catch (e) {
            console.warn('[JigModule] config load failed:', key, e);
            return [];
        }
    }

    async function _saveConfigList(key, rows) {
        await Storage.setConfigValue(key, Array.isArray(rows) ? rows : []);
    }
    function _getLifeStandardDefaults() {
        return {
            companyKo: 'KC 케미칼 주식회사',
            companyEn: 'KOREA CHEMITECH CHEMICAL CO., LTD.',
            title: '도장 지그 수명 관리 기준서',
            revisionLabel: '결재',
            writerTitle: '작성',
            reviewerTitle: '검토',
            approverTitle: '승인',
            writerSign: '',
            reviewerSign: '',
            approverSign: '',
            section1Title: '1. 목적  Purpose',
            section1DescKo: '도장 지그의 적절한 수명 관리 및 교체 주기 설정을 통해 품질 문제 및 생산성 저하를 방지한다.',
            section1DescEn: 'Prevent quality problems and productivity declines by setting appropriate life management and replacement cycles for painting jigs.',
            section1LifeKo: '수명: 최초 사용 시점부터 품질 또는 안전 기준을 만족하지 않을 때까지의 사용 기간',
            section1LifeEn: 'Shelf life: The period of use from the time of first use until the quality or safety standards are no longer met.',
            section2Title: '2. 적용 범위  Scope of application',
            section2DescKo: '도장 공정에 사용되는 모든 차종의 JIG의 수명 한도의 주기를 설정하고 교체한다.',
            section2DescEn: 'Set and replace the life limit cycle of the JIG for all types of vehicles used in the painting process.',
            section3Title: '3. 수명 관리 기준  Life management standards',
            table1Head1: '항목',
            table1Head2: '내용',
            table1Head3: '기준',
            table1Head4: '관리',
            row1ItemKo: '사용 횟수 기준',
            row1ItemEn: 'Standard for number of uses',
            row1DescKo: '제품 생산 수량 또는 도장 횟수 기준으로 관리',
            row1DescEn: 'Managed by production quantity or number of paints',
            row1Std: '제한 두께:\n단면 2 mm\n양면 4 mm',
            row1Mgmt: '제한두께 ÷ 1회 증가두께\n= 제한횟수',
            row2ItemKo: '변형 기준',
            row2ItemEn: 'Transformation criteria',
            row2DescKo: '지그의 변형, 파손, 마모/부식 등 육안으로 확인 시 교체 또는 수리',
            row2DescEn: 'Replace or repair the jig if it is visually confirmed to be deformed, damaged, worn/corroded, etc.',
            row2Std: '제품과 결합불량\n지그간 간섭발생\n연 제품간 간섭\n제품 위치 틀어짐',
            row2Mgmt: '공정조건C/Sheet\n(로딩)',
            section5Title: '5. 지그 수명 이력 증감 방식  Jig life history management',
            section5Bullet: '- 이력관리는 자동으로 기록 관리된다.',
            historyHead1: '라인',
            historyHead2: '1 CYCLE 기준',
            historyHead3: '환산 방식',
            historyRow1Line: 'A라인',
            historyRow1Cycle: '1,092 spindle',
            historyRow1Rule: 'SPINDLE ≤ 1,092 → 1회 / 초과 시 → round(SPINDLE ÷ 1,092)',
            historyRow2Line: 'B라인',
            historyRow2Cycle: '175 spindle',
            historyRow2Rule: 'SPINDLE ≤ 175 → 1회 / 초과 시 → round(SPINDLE ÷ 175)',
            section6Title: '6. 교체 기준',
            replaceLine1: '1) 도장 사용 기준 횟수시  - 전체 교체',
            replaceLine1En: 'When the number of times used is reached - replace the entire seal',
            replaceLine2: '2) 구조적 손상 확인 시 (파손 및 변형) - 해당 JIG 교체',
            replaceLine2En: 'When structural damage is confirmed (weld joint breakage, frame bending, etc.)',
            footerDocNo: '문서번호 : KC-IT-009'
        };
    }

    async function _loadLifeStandard() {
        try {
            const saved = await Storage.getConfigValue(LIFE_STANDARD_KEY);
            return { ..._getLifeStandardDefaults(), ...(saved && typeof saved === 'object' ? saved : {}) };
        } catch (e) {
            console.warn('[JigModule] life standard load failed:', e);
            return _getLifeStandardDefaults();
        }
    }

    async function _saveLifeStandard(data) {
        await Storage.setConfigValue(LIFE_STANDARD_KEY, data || _getLifeStandardDefaults());
    }

    function _lifeField(name, value, tag, extraClass) {
        const fieldTag = tag || 'div';
        return `<${fieldTag} class="jig-life-edit ${extraClass || ''}" contenteditable="true" data-field="${name}">${_esc(String(value || '')).replace(/\n/g, '<br>')}</${fieldTag}>`;
    }

    function _collectLifeStandard() {
        const root = document.getElementById('jigLifeStandardDoc');
        if (!root) return _getLifeStandardDefaults();
        const data = _getLifeStandardDefaults();
        root.querySelectorAll('[data-field]').forEach(node => {
            const key = node.getAttribute('data-field');
            if (!key) return;
            const text = String(node.innerText || '')
                .replace(/\r/g, '')
                .replace(/\u00a0/g, ' ')
                .split('\n')
                .map(line => line.trimEnd())
                .join('\n')
                .trim();
            data[key] = text;
        });
        return data;
    }

    async function saveLifeStandard() {
        await _saveLifeStandard(_collectLifeStandard());
        UIUtils.toast('도장지그 수명관리 기준서를 저장했습니다.', 'success');
    }

    async function _loadLifeStandardImage() {
        try {
            return await Storage.getConfigValue(LIFE_STANDARD_IMAGE_KEY) || null;
        } catch (e) {
            console.warn('[JigModule] life standard image load failed:', e);
            return null;
        }
    }

    async function _saveLifeStandardImage(dataUrl) {
        await Storage.setConfigValue(LIFE_STANDARD_IMAGE_KEY, dataUrl || null);
    }

    function _homeCard(title, desc, icon, countText, route, tone) {
        const color = {
            blue: '#3b82f6',
            green: '#10b981',
            purple: '#8b5cf6',
            orange: '#f97316',
            red: '#ef4444',
            cyan: '#06b6d4'
        }[tone || 'blue'] || '#3b82f6';
        return `
            <button type="button" onclick="Router.navigate('${route}')"
                style="text-align:left;border:1px solid var(--border-color);border-top:3px solid ${color};background:#fff;border-radius:12px;
                       padding:18px;box-shadow:0 2px 8px rgba(15,23,42,.06);cursor:pointer;display:flex;flex-direction:column;gap:12px;min-height:142px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
                    <span class="material-symbols-outlined" style="width:40px;height:40px;border-radius:11px;display:flex;align-items:center;justify-content:center;background:#eff6ff;color:${color};font-size:22px;">${icon}</span>
                    <span style="font-size:.78rem;color:var(--text-muted);font-weight:700;">${countText || ''}</span>
                </div>
                <div>
                    <div style="font-size:1rem;font-weight:800;color:var(--text-primary);margin-bottom:6px;">${title}</div>
                    <div style="font-size:.84rem;line-height:1.45;color:var(--text-muted);">${desc}</div>
                </div>
            </button>`;
    }

    function render(container) {
        container.innerHTML = `
        <div class="fade-in-up jig-page">
            ${renderMenu('jig-management', '수명관리', '도장 지그의 사용 횟수와 수명 임박/초과 상태를 확인합니다.')}
            <div class="page-header">
                <div class="page-actions">
                    <button id="jigFilterAll" class="btn btn-primary btn-sm" onclick="JigModule.filterLine('')">전체</button>
                    <button id="jigFilterA" class="btn btn-outline btn-sm" onclick="JigModule.filterLine('A라인')">A라인</button>
                    <button id="jigFilterB" class="btn btn-outline btn-sm" onclick="JigModule.filterLine('B라인')">B라인</button>
                    ${_asShowCheckboxHtml()}
                    ${_laserJigNotifyButtonHtml()}
                    ${_isAdminUser() ? `
                        <button class="btn btn-outline btn-sm" onclick="JigModule.syncFromPaintingWork()"
                            title="자동 생성된 JIG 사용 이력을 삭제 후 도장 작업 실적 기준으로 다시 계산합니다.">
                            <span class="material-symbols-outlined">sync</span> 데이터 보정/재계산
                        </button>
                        <button class="btn btn-outline btn-sm" onclick="JigModule.openPreMesBaselineBulkModal()"
                            title="품목별 현재 누적횟수를 입력값으로 덮어씁니다. MES 실적에 더하지 않습니다.">
                            <span class="material-symbols-outlined">tune</span> 현재 누적 보정
                        </button>
                    ` : ''}
                </div>
            </div>

            <div id="jigLifeView">

            <div id="jigBlocks"></div>

            <div class="card" style="margin-top:20px;">
                <div class="card-body">
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
                        <h4 style="margin:0;">사용 이력</h4>
                        <button class="btn btn-outline btn-sm" onclick="JigModule.openAddLogModal()">
                            <span class="material-symbols-outlined">add</span> 사용 등록
                        </button>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:10px 12px;background:var(--bg-secondary);border-radius:8px;margin-bottom:12px;">
                        <input type="date" id="jigLogStart" class="form-input" style="width:130px;" value="${_monthAgo()}">
                        <span style="color:var(--text-muted);font-size:0.85rem;">~</span>
                        <input type="date" id="jigLogEnd" class="form-input" style="width:130px;" value="${_today()}">
                        <select id="jigLogCarFilter" class="form-select" style="width:120px;" onchange="JigModule.onLogCarChange()">
                            <option value="">전체 차종</option>
                        </select>
                        <select id="jigLogPartFilter" class="form-select" style="width:180px;">
                            <option value="">전체 품목</option>
                        </select>
                        <button class="btn btn-primary btn-sm" onclick="JigModule.renderLog()">
                            <span class="material-symbols-outlined">search</span> 조회
                        </button>
                        <button class="btn btn-outline btn-sm" onclick="JigModule.resetLogFilter()">초기화</button>
                    </div>
                    <div id="jigLogTable"></div>
                </div>
            </div>
            </div>

            <div id="jigMasterView" style="display:none;"></div>
        </div>`;

        _currentLine = '';
        _currentStatus = '';
        _activeView = 'life';
        loadAll();
        switchView(_activeView);
    }

    function switchView(view) {
        _activeView = view || 'life';
        const life = document.getElementById('jigLifeView');
        const master = document.getElementById('jigMasterView');
        const lifeBtn = document.getElementById('jigViewLife');
        const masterBtn = document.getElementById('jigViewMaster');
        if (life) life.style.display = _activeView === 'life' ? '' : 'none';
        if (master) master.style.display = _activeView === 'master' ? '' : 'none';
        if (lifeBtn) lifeBtn.className = `btn btn-sm ${_activeView === 'life' ? 'btn-primary' : 'btn-outline'}`;
        if (masterBtn) masterBtn.className = `btn btn-sm ${_activeView === 'master' ? 'btn-primary' : 'btn-outline'}`;
        if (_activeView === 'master') renderJigMaster();
    }

    // 제품의 공정별 사양(process1~4)에 도장 공정이 있는지 검사
    function _hasPaintingProcess(product) {
        return ['process1', 'process2', 'process3', 'process4'].some(key => {
            const v = String(product[key] || '').replace(/\s+/g, '');
            return v.includes('도장') || v.toUpperCase().includes('PAINT');
        });
    }

    // 도장 공정 제품만 추출
    function _paintingProducts() {
        return (Storage.getAll(DB.STORES.PRODUCTS) || []).filter(_hasPaintingProcess);
    }

    function _lineFromProcessValue(value) {
        const s = String(value || '').replace(/\s+/g, '').toUpperCase();
        if (!s) return null;
        if ((s.includes('도장') || s.includes('PAINT')) && s.includes('B')) return 'B라인';
        if ((s.includes('도장') || s.includes('PAINT')) && s.includes('A')) return 'A라인';
        if (s === 'A라인' || s === 'ALINE' || s === 'A-LINE') return 'A라인';
        if (s === 'B라인' || s === 'BLINE' || s === 'B-LINE') return 'B라인';
        return null;
    }

    function _getProductPaintingLines(product) {
        const lines = [];
        ['process1', 'process2', 'process3', 'process4'].forEach(key => {
            const line = _lineFromProcessValue(product && product[key]);
            if (line && !lines.includes(line)) lines.push(line);
        });
        return lines;
    }

    const JIG_PART_NAME_RENAMES = {
        'P702 PRNDM Button-M': 'P702 Button-M'
    };

    function _normalizeJigPartName(partName) {
        const name = String(partName || '').trim();
        return JIG_PART_NAME_RENAMES[name] || name;
    }

    function _jigPartNames(jig) {
        return [jig && jig.partName, ...((jig && jig.partAliases) || [])]
            .map(_normalizeJigPartName)
            .filter(Boolean);
    }

    function _escRe(s) {
        return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function _productColorMap() {
        const map = {};
        (Storage.getAll(DB.STORES.PRODUCTS) || []).forEach(function (p) {
            const car = String(p.carModel || '').trim();
            const part = String(p.partName || '').trim();
            if (!car || !part) return;
            map[car.toUpperCase() + '||' + part.toUpperCase()] = String(p.color || '').trim();
        });
        return map;
    }

    function _productColorsByCar() {
        const map = {};
        (Storage.getAll(DB.STORES.PRODUCTS) || []).forEach(function (p) {
            const car = String(p.carModel || '').trim();
            const c = String(p.color || '').trim();
            if (!car || !c) return;
            if (!map[car]) map[car] = {};
            map[car][c] = true;
        });
        return map;
    }

    function _colorsOfCar(colorsByCar, carModel) {
        const set = (colorsByCar && colorsByCar[String(carModel || '').trim()]) || {};
        return Object.keys(set).sort(function (a, b) { return b.length - a.length; });
    }

    /** 품명에서 컬러(6PS, BC5 등)만 떼 같은 지그 묶음 기준명을 만든다.
     *  컬러 뒤에 오는 부가 표기(1spot / SEESAW 등 측정포인트 구분)는 서로 다른 지그이므로 남긴다.
     *  (예: "KNOB [LED] BK 1spot" vs "KNOB [LED] BK SEESAW" → 각각 "KNOB [LED] 1spot" / "KNOB [LED] SEESAW"). */
    function _partFamilyName(carModel, partName, colorMap, colorsByCar) {
        const part = String(partName || '').trim();
        if (!part) return '';
        const car = String(carModel || '').trim();
        function stripColor(color) {
            if (!color) return '';
            const reG = new RegExp('\\b' + _escRe(color) + '\\b', 'ig');
            const out = part.replace(reG, ' ');
            if (out === part) return '';
            return out
                .replace(/\(\s*\)|\[\s*\]/g, '')
                .replace(/\s{2,}/g, ' ')
                .replace(/\s*[-_/]\s*$/, '')
                .replace(/[-_/(\[]\s*$/, '')
                .trim();
        }
        const mapped = (colorMap && colorMap[car.toUpperCase() + '||' + part.toUpperCase()]) || '';
        const fromMapped = stripColor(mapped);
        if (fromMapped) return fromMapped;
        const colors = _colorsOfCar(colorsByCar, car);
        for (let i = 0; i < colors.length; i++) {
            const t = stripColor(colors[i]);
            if (t) return t;
        }
        return part.replace(/\s+/g, ' ');
    }

    function _jigFamilyKey(j, colorMap, colorsByCar) {
        const names = _jigPartNames(j);
        const family = _partFamilyName(j.carModel, names[0] || j.partName, colorMap, colorsByCar);
        return [_jigCarKey(j), j.line || '', String(family || '').toUpperCase().replace(/\s+/g, ' ')].join('||');
    }

    /** 컬러만 다른 품목(HIGH B-CALL 6PS / BC5)을 한 지그로 묶는다. */
    function _groupJigsByFamily(jigs) {
        const colorMap = _productColorMap();
        const colorsByCar = _productColorsByCar();
        const map = {};
        const order = [];
        (jigs || []).forEach(function (j) {
            const key = _jigFamilyKey(j, colorMap, colorsByCar);
            if (!map[key]) {
                map[key] = {
                    key: key,
                    members: [],
                    carModel: j.carModel,
                    line: j.line,
                    familyName: _partFamilyName(j.carModel, j.partName, colorMap, colorsByCar)
                };
                order.push(key);
            }
            map[key].members.push(j);
        });
        return order.map(function (k) {
            const g = map[k];
            const names = [];
            const nameSeen = {};
            const colorLabels = [];
            g.members.forEach(function (j) {
                _jigPartNames(j).forEach(function (n) {
                    if (nameSeen[n]) return;
                    nameSeen[n] = true;
                    names.push(n);
                    const c = colorMap[(g.carModel || '').toUpperCase() + '||' + n.toUpperCase()];
                    if (c && colorLabels.indexOf(c) < 0) colorLabels.push(c);
                });
            });
            const preVals = g.members.map(function (j) { return Number(j.preMesUsedCount) || 0; }).filter(function (n) { return n > 0; });
            const preSame = preVals.length <= 1 || preVals.every(function (n) { return n === preVals[0]; });
            g.partNames = names;
            g.colorLabels = colorLabels;
            g.usedCount = g.members.reduce(function (s, j) { return s + (Number(j.usedCount) || 0); }, 0);
            g.preMesUsedCount = preSame ? (preVals[0] || 0) : 0;
            g.primaryId = g.members[0].id;
            // 각 패밀리 멤버의 대표 ID. (공용 _coUseIds 는 대표 1개에만 반영 — 현재 누적이 합계로 표시되므로)
            g.memberIds = g.members.map(function (j) { return j.id; });
            return g;
        });
    }

    // 대표 지그ID → 함께 묶인(공용) 지그ID 목록. _collapseCoUseJigs 가 갱신한다.
    let _coUseGroups = {};

    function _coUseIdsFor(id) {
        return (_coUseGroups && _coUseGroups[id]) ? _coUseGroups[id].slice() : [id];
    }

    // 같은 차종군·같은 라인에서 품명 집합이 같거나 포함관계인 지그 레코드를 한 줄로 합친다.
    // (예: J34A knob LH / knob Rh 를 각각 공용 지그로 만들어 두 레코드가 생긴 경우 → 목록엔 1건)
    function _collapseCoUseJigs(jigs) {
        _coUseGroups = {};
        const byGroup = {};
        (jigs || []).forEach(function (j) {
            const gk = _jigCarKeys(j).slice().sort().join('&') + '::' + (j.line || '');
            (byGroup[gk] = byGroup[gk] || []).push(j);
        });
        const out = [];
        Object.keys(byGroup).forEach(function (gk) {
            const list = byGroup[gk].slice().sort(function (a, b) {
                return _jigPartNames(b).length - _jigPartNames(a).length;
            });
            const buckets = [];
            list.forEach(function (j) {
                const nm = new Set(_jigPartNames(j).map(function (n) { return String(n || '').trim(); }).filter(Boolean));
                let placed = null;
                for (let i = 0; i < buckets.length; i++) {
                    const b = buckets[i];
                    if (!nm.size || !b.names.size) continue;
                    const jInB = [...nm].every(function (n) { return b.names.has(n); });
                    const bInJ = [...b.names].every(function (n) { return nm.has(n); });
                    if (jInB || bInJ) { placed = b; break; }
                }
                if (placed) { placed.members.push(j); nm.forEach(function (n) { placed.names.add(n); }); }
                else buckets.push({ names: nm, members: [j] });
            });
            buckets.forEach(function (b) {
                if (b.members.length === 1) { out.push(b.members[0]); return; }
                const primary = b.members.slice().sort(function (x, y) { return _lifePct(y) - _lifePct(x); })[0];
                const ids = b.members.map(function (m) { return m.id; });
                _coUseGroups[primary.id] = ids;
                out.push(Object.assign({}, primary, {
                    usedCount: b.members.reduce(function (s, m) { return s + (Number(m.usedCount) || 0); }, 0),
                    todayUsedCount: b.members.reduce(function (s, m) { return s + (Number(m.todayUsedCount) || 0); }, 0),
                    todayPlanUseDay: Math.max.apply(null, b.members.map(function (m) { return Number(m.todayPlanUseDay) || 0; })),
                    todayPlanUseNow: Math.max.apply(null, b.members.map(function (m) { return Number(m.todayPlanUseNow) || 0; })),
                    preMesUsedCount: b.members.reduce(function (s, m) { return s + (Number(m.preMesUsedCount) || 0); }, 0),
                    partAliases: [...new Set(b.members.reduce(function (acc, m) { return acc.concat(_jigPartNames(m)); }, []))],
                    _coUseIds: ids,
                    _coUseCount: b.members.length
                }));
            });
        });
        return out;
    }

    // 같은 지그를 공용으로 쓸 수 있는 차종군 (A3 / A3 PA)
    const CAR_ALIAS_GROUPS = [['A3', 'A3 PA', 'A3(PA)']];
    function _carAliasGroup(carModel) {
        const c = String(carModel || '').trim();
        for (let i = 0; i < CAR_ALIAS_GROUPS.length; i++) {
            if (CAR_ALIAS_GROUPS[i].indexOf(c) >= 0) return CAR_ALIAS_GROUPS[i].slice();
        }
        return c ? [c] : [];
    }
    // 이 지그가 커버하는 차종 목록 (대표 차종 + carAliases). carAliases는 대장 수정에서 명시적으로 선택된 것만.
    function _jigCarKeys(jig) {
        const base = _jigCarKey(jig);
        const extra = Array.isArray(jig && jig.carAliases) ? jig.carAliases.map(function (c) { return String(c || '').trim(); }).filter(Boolean) : [];
        return [...new Set([base].concat(extra).filter(Boolean))];
    }

    function _jigMatchesPart(jig, partName) {
        const target = String(partName || '').trim();
        return !!target && _jigPartNames(jig).includes(target);
    }

    // 실적 → 지그 찾기. 대표 라인이 같은 지그 → 적용 라인이 같은 지그 → (A/B 둘 다 도장하는 품목) 같은 차종·품명 지그 순.
    // 라인별 지그가 따로 있으면 그 지그로, 하나뿐이면 어느 라인 실적이든 그 지그에 누적된다.
    function _findJigForProduct(jigs, carModel, partName, line) {
        const car = String(carModel || '').trim();
        const list = jigs || [];
        return list.find(j =>
            _jigCarKeys(j).indexOf(car) >= 0 && j.line === line && _jigMatchesPart(j, partName)
        ) || list.find(j => _jigMatchesWorkJob(j, { car: car, part: partName, line: line }))
          || list.find(j => _jigMatchesWorkJob(j, { car: car, part: partName, line: null }));
    }

    function _jigMatchesWorkJob(jig, job) {
        if (!jig || !job) return false;
        if (_jigCarKeys(jig).indexOf(String(job.car || '').trim()) < 0) return false;
        if (!_jigMatchesPart(jig, job.part)) return false;
        if (!job.line) return true;
        if ((jig.line || '') === job.line) return true;
        const applied = Array.isArray(jig.appliedLines) ? jig.appliedLines : [];
        return applied.some(function (line) { return _normalizeLine(_baseProcessLine(line)) === job.line; });
    }

    function _isPaintingLineValue(lineVal) {
        const s = String(lineVal || '').replace(/\s+/g, '');
        return /도장|PAINT/i.test(s);
    }

    function _todayPaintingJobs() {
        const today = _today();
        const jobs = [];
        function pushJob(car, part, lineRaw) {
            if (!car && !part) return;
            jobs.push({
                car: String(car || '').trim(),
                part: String(part || '').trim(),
                line: _normalizeLine(lineRaw)
            });
        }
        (Storage.getAll(DB.STORES.PRODUCTION_PLANS) || []).forEach(function (p) {
            if (String(p.date || '').slice(0, 10) !== today) return;
            if (!_isPaintingLineValue(p.line)) return;
            pushJob(p.carModel, p.partName, p.line);
        });
        (Storage.getAll(DB.STORES.PAINTING_WORK) || []).forEach(function (w) {
            if (String(w.date || '').slice(0, 10) !== today) return;
            pushJob(w.carModel, w.partName, w.line);
        });
        return jobs;
    }

    function _parseHmToMin(hm) {
        const m = String(hm || '').match(/^(\d{1,2}):(\d{2})/);
        if (!m) return -1;
        return Number(m[1]) * 60 + Number(m[2]);
    }

    function _minToHm(min) {
        const n = Math.max(0, Math.round(Number(min) || 0));
        const h = Math.floor(n / 60);
        const m = n % 60;
        return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
    }

    function _nowMin() {
        const n = new Date();
        return n.getHours() * 60 + n.getMinutes();
    }

    function _elapsedRatio(start, end, nowMin) {
        if (!(start >= 0) || end <= start) return nowMin >= 0 ? 1 : 0;
        if (nowMin <= start) return 0;
        if (nowMin >= end) return 1;
        return (nowMin - start) / (end - start);
    }

    function _planWindow(plan) {
        const start = _parseHmToMin(plan && (plan.startTime || plan.slot));
        let end = _parseHmToMin(plan && plan.endTime);
        if (start < 0) return { start: -1, end: -1 };
        if (end <= start) end = start + 30;
        return { start: start, end: end };
    }

    function _sumHourlyPlanQty(plan) {
        const hp = plan && plan.hourlyPlans;
        if (!hp || typeof hp !== 'object') return 0;
        return Object.keys(hp).reduce(function (s, k) { return s + (Number(hp[k]) || 0); }, 0);
    }

    function _cvtForPart(carModel, partName, jig, line) {
        let cvt = _getProductCvt(carModel, partName, line);
        if (cvt) return cvt;
        const names = _jigPartNames(jig);
        for (let i = 0; i < names.length; i++) {
            cvt = _getProductCvt(carModel, names[i], line);
            if (cvt) return cvt;
        }
        return 0;
    }

    function _qtyToJigUse(qty, carModel, partName, line, jig) {
        const q = Number(qty) || 0;
        const cvt = _cvtForPart(carModel, partName, jig, line);
        if (!line || !cvt || q <= 0) return 0;
        return _calcUseCount(Math.ceil(q / cvt), line);
    }

    function _fmtJigUse(n) {
        const x = Number(n) || 0;
        if (x <= 0) return '0';
        if (Math.abs(x - Math.round(x)) < 0.05) return _fmt(Math.round(x));
        return String(Math.round(x * 10) / 10);
    }

    function _planHourSlices(plan, dayUse, nowMin) {
        const qty = Number(plan.planQty) || _sumHourlyPlanQty(plan) || 0;
        const hp = plan.hourlyPlans;
        if (hp && typeof hp === 'object' && Object.keys(hp).length) {
            const slots = Object.keys(hp).sort();
            const totalQty = slots.reduce(function (s, k) { return s + (Number(hp[k]) || 0); }, 0) || 1;
            return slots.map(function (slot) {
                const q = Number(hp[slot]) || 0;
                const start = _parseHmToMin(slot);
                const end = start >= 0 ? start + 30 : -1;
                const use = dayUse * (q / totalQty);
                const ratio = start < 0 ? 1 : _elapsedRatio(start, end, nowMin);
                return {
                    slot: end >= 0 ? (slot + '~' + _minToHm(end)) : slot,
                    qty: q,
                    use: use,
                    expected: use * ratio,
                    reached: ratio >= 1
                };
            });
        }
        const w = _planWindow(plan);
        if (w.start < 0) {
            return [{ slot: '금일', qty: qty, use: dayUse, expected: dayUse, reached: true }];
        }
        const hours = [];
        const span = w.end - w.start;
        for (let t = w.start; t < w.end; t += 60) {
            const end = Math.min(t + 60, w.end);
            const share = (end - t) / span;
            const ratio = _elapsedRatio(t, end, nowMin);
            hours.push({
                slot: _minToHm(t) + '~' + _minToHm(end),
                qty: Math.round(qty * share),
                use: dayUse * share,
                expected: dayUse * share * ratio,
                reached: ratio >= 1
            });
        }
        return hours;
    }

    function _todayPlanForecastMap(jigs) {
        const today = _today();
        const nowMin = _nowMin();
        const map = {};
        function ensure(id) {
            if (!map[id]) map[id] = { day: 0, now: 0, hours: [], hints: [] };
            return map[id];
        }
        (Storage.getAll(DB.STORES.PRODUCTION_PLANS) || []).forEach(function (plan) {
            if (String(plan.date || '').slice(0, 10) !== today) return;
            if (!_isPaintingLineValue(plan.line)) return;
            const line = _normalizeLine(plan.line);
            const qty = Number(plan.planQty) || _sumHourlyPlanQty(plan);
            if (!qty) return;
            const jig = _findJigForProduct(jigs, plan.carModel, plan.partName, line);
            if (!jig) return;
            const dayUse = _qtyToJigUse(qty, plan.carModel, plan.partName, line, jig);
            if (!dayUse) return;
            const hours = _planHourSlices(plan, dayUse, nowMin);
            const w = _planWindow(plan);
            const nowUse = w.start >= 0
                ? dayUse * _elapsedRatio(w.start, w.end, nowMin)
                : hours.reduce(function (s, h) { return s + (Number(h.expected) || 0); }, 0);
            const rec = ensure(jig.id);
            rec.day += dayUse;
            rec.now += nowUse;
            rec.hours = rec.hours.concat(hours);
            const timeStr = w.start >= 0 ? (_minToHm(w.start) + '~' + _minToHm(w.end)) : '금일';
            rec.hints.push(timeStr + ' 계획 ' + _fmt(qty) + 'EA → 지그 ' + _fmtJigUse(dayUse) + '회');
        });
        return map;
    }

    function _lifePct(j) {
        const max = _derivedJigLife(j).manage || Number(j.maxCount) || 0;
        return max ? ((Number(j.usedCount) || 0) / max) * 100 : 0;
    }

    function _resetActionForJig(jig) {
        const material = String(jig && jig.material || '').toUpperCase().replace(/\s+/g, '');
        if (material.includes('STEEL') || material.includes('스틸') || material.includes('SUS') || material.includes('STS')) {
            return '박리 세척';
        }
        return '교체';
    }

    function _isResetWorkType(workType) {
        return ['교체', '박리 세척'].includes(String(workType || ''));
    }

    function _latestReplacementDate(logs, jigId) {
        return (logs || []).reduce((latest, log) => {
            if (log.jigId !== jigId || !_isResetWorkType(log.workType)) return latest;
            const date = String(log.date || '');
            return date && (!latest || date > latest) ? date : latest;
        }, null);
    }

    function _isOnOrAfterReplacement(date, replacementDate) {
        if (!replacementDate) return true;
        const targetDate = String(date || '');
        return !!targetDate && targetDate >= replacementDate;
    }

    function _enrichedJigs() {
        const jigs = Storage.getAll(STORE) || [];
        const logs = Storage.getAll(LOG_STORE) || [];
        const countMap = {};
        const lastResetMap = {};
        logs.forEach(log => {
            if (_isResetWorkType(log.workType) && (!lastResetMap[log.jigId] || log.date > lastResetMap[log.jigId])) {
                lastResetMap[log.jigId] = log.date;
            }
        });
        logs.forEach(log => {
            if (!_isOnOrAfterReplacement(log.date, lastResetMap[log.jigId])) return;
            if (!countMap[log.jigId]) countMap[log.jigId] = 0;
            countMap[log.jigId] += Number(log.useCount) || 0;
        });
        const preMesMap = {};
        logs.forEach(function (log) {
            if (!_isCountAdjustLog(log)) return;
            if (!_isOnOrAfterReplacement(log.date, lastResetMap[log.jigId])) return;
            preMesMap[log.jigId] = Number(log.useCount) || 0;
        });
        const today = _today();
        const todayMap = {};
        const countedWorkIds = {};
        logs.forEach(function (log) {
            if (String(log.date || '').slice(0, 10) !== today) return;
            if (_isResetWorkType(log.workType)) return;
            if (_isCountAdjustLog(log)) return;
            if (!_isOnOrAfterReplacement(log.date, lastResetMap[log.jigId])) return;
            todayMap[log.jigId] = (todayMap[log.jigId] || 0) + (Number(log.useCount) || 0);
            if (log.paintingWorkId) countedWorkIds[log.paintingWorkId] = true;
        });
        (Storage.getAll(DB.STORES.PAINTING_WORK) || []).forEach(function (w) {
            if (String(w.date || '').slice(0, 10) !== today) return;
            if (w.id && countedWorkIds[w.id]) return;
            const line = _normalizeLine(w.line);
            const jig = _findJigForProduct(jigs, w.carModel, w.partName, line);
            if (!jig) return;
            const cvt = _getProductCvt(w.carModel, w.partName, line);
            const inputQty = Number(w.inputQty) || 0;
            if (!line || !cvt || !inputQty) return;
            const spindle = Math.ceil(inputQty / cvt);
            todayMap[jig.id] = (todayMap[jig.id] || 0) + _calcUseCount(spindle, line);
        });
        const planFc = _todayPlanForecastMap(jigs);
        return jigs.map(j => ({
            ...j,
            usedCount: countMap[j.id] || 0,
            todayUsedCount: todayMap[j.id] || 0,
            todayPlanUseDay: (planFc[j.id] && planFc[j.id].day) || 0,
            todayPlanUseNow: (planFc[j.id] && planFc[j.id].now) || 0,
            todayPlanHours: (planFc[j.id] && planFc[j.id].hours) || [],
            todayPlanHint: (planFc[j.id] && planFc[j.id].hints && planFc[j.id].hints.join(' / ')) || '',
            preMesUsedCount: preMesMap[j.id] || 0,
            lastResetDate: lastResetMap[j.id] || null
        }));
    }

    function _isCountAdjustLog(log) {
        return !!(log && log.source === 'pre_mes_baseline');
    }

    function _preMesBaselineLog(jigId) {
        const logs = Storage.getAll(LOG_STORE) || [];
        const replacementDate = _latestReplacementDate(logs, jigId);
        return logs.find(function (log) {
            return log.jigId === jigId
                && _isCountAdjustLog(log)
                && _isOnOrAfterReplacement(log.date, replacementDate);
        }) || null;
    }

    // 보정 로그를 뺀 MES 실적(교체 이후). 현재 누적 = 이 값 + 보정 차이.
    function _mesActualCount(jigId) {
        const logs = Storage.getAll(LOG_STORE) || [];
        const replacementDate = _latestReplacementDate(logs, jigId);
        let sum = 0;
        logs.forEach(function (log) {
            if (!log || log.jigId !== jigId) return;
            if (_isCountAdjustLog(log)) return;
            if (_isResetWorkType(log.workType)) return;
            if (!_isOnOrAfterReplacement(log.date, replacementDate)) return;
            sum += Number(log.useCount) || 0;
        });
        return sum;
    }

    function _usageLogsForJig(jigId) {
        const logs = Storage.getAll(LOG_STORE) || [];
        const ids = _coUseIdsFor(jigId);
        const replacementDate = ids.reduce(function (acc, id) {
            const d = _latestReplacementDate(logs, id) || '';
            return d > acc ? d : acc;
        }, '') || null;
        return logs.filter(function (log) {
            if (ids.indexOf(log.jigId) < 0) return false;
            if (!_isOnOrAfterReplacement(log.date, replacementDate)) return false;
            if (_isResetWorkType(log.workType)) return false;
            if (_isCountAdjustLog(log)) return true;
            return (Number(log.useCount) || 0) > 0;
        }).sort(function (a, b) {
            return String(b.date || '').localeCompare(String(a.date || ''))
                || String(a.id || '').localeCompare(String(b.id || ''));
        });
    }

    function _paintingWorkById(id) {
        if (!id) return null;
        try {
            return Storage.getById(DB.STORES.PAINTING_WORK, id) || null;
        } catch (e) {
            return null;
        }
    }

    function _workLotText(work) {
        if (!work) return '';
        if (Array.isArray(work.lots) && work.lots.length) {
            return work.lots.map(function (l) {
                return String(l.lotNo || '') + (l.qty ? '(' + _fmt(l.qty) + ')' : '');
            }).filter(Boolean).join(' / ');
        }
        return String(work.lotNo || '');
    }

    function openTodayUseForecast(jigId) {
        const jig = (_enrichedJigs() || []).find(function (j) { return j.id === jigId; });
        if (!jig) {
            UIUtils.toast('JIG를 찾을 수 없습니다.', 'warning');
            return;
        }
        const actual = Number(jig.todayUsedCount) || 0;
        const day = Number(jig.todayPlanUseDay) || 0;
        const now = Number(jig.todayPlanUseNow) || 0;
        const hours = Array.isArray(jig.todayPlanHours) ? jig.todayPlanHours : [];
        const th = 'padding:6px 8px;text-align:center;font-size:0.72rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;';
        const td = 'padding:6px 8px;border-bottom:1px solid var(--border-color);font-size:0.8rem;white-space:nowrap;';
        const rows = hours.length
            ? hours.map(function (h) {
                return '<tr>' +
                    '<td style="' + td + '">' + _esc(h.slot || '-') + '</td>' +
                    '<td style="' + td + 'text-align:right;">' + _fmt(h.qty || 0) + '</td>' +
                    '<td style="' + td + 'text-align:right;font-weight:700;color:#c2410c;">' + _fmtJigUse(h.use) + '</td>' +
                    '<td style="' + td + 'text-align:right;">' + _fmtJigUse(h.expected) + '</td>' +
                    '<td style="' + td + 'text-align:center;">' + (h.reached ? '경과' : '대기') + '</td>' +
                '</tr>';
            }).join('')
            : '<tr><td colspan="5" style="text-align:center;padding:20px;color:var(--text-muted);">금일 도장 계획이 없거나 CVT가 없어 예측할 수 없습니다.</td></tr>';
        const body =
            '<div style="margin:0 0 12px;font-size:0.82rem;line-height:1.5;">' +
                '<strong>' + _esc(jig.carModel || '-') + '</strong> · ' + _esc(jig.partName || '-') +
                ' <span style="color:var(--text-muted);">(' + _esc(jig.line || '-') + ')</span>' +
            '</div>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;margin:0 0 12px;">' +
                '<span style="padding:6px 10px;border-radius:8px;background:#fff7ed;border:1px solid #fdba74;font-size:0.78rem;font-weight:800;color:#c2410c;">실적 ' + _fmt(actual) + '회</span>' +
                '<span style="padding:6px 10px;border-radius:8px;background:#fff7ed;border:1px solid #fdba74;font-size:0.78rem;font-weight:800;color:#9a3412;">현재예측 ' + _fmtJigUse(now) + '회</span>' +
                '<span style="padding:6px 10px;border-radius:8px;background:#fff7ed;border:1px solid #fdba74;font-size:0.78rem;font-weight:800;color:#9a3412;">금일계획 ' + _fmtJigUse(day) + '회</span>' +
            '</div>' +
            (jig.todayPlanHint ? '<div style="font-size:0.74rem;color:var(--text-muted);margin:0 0 10px;">' + _esc(jig.todayPlanHint) + '</div>' : '') +
            '<div style="font-size:0.72rem;color:var(--text-muted);margin:0 0 8px;">생산계획 수량 ÷ CVT → 스핀들, 라인 1CYCLE로 지그 횟수를 환산한 뒤 계획 시간에 비례해 나눕니다.</div>' +
            '<div class="data-table-wrapper" style="overflow-x:auto;">' +
            '<table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">' +
                '<thead><tr>' +
                    '<th style="' + th + '">시간</th>' +
                    '<th style="' + th + '">계획수량</th>' +
                    '<th style="' + th + '">지그횟수</th>' +
                    '<th style="' + th + '">현재까지</th>' +
                    '<th style="' + th + '">상태</th>' +
                '</tr></thead><tbody>' + rows + '</tbody></table></div>';
        UIUtils.showModal('금일 사용 예측', body, '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>', 'lg');
    }

    function openUsageHistory(jigId) {
        const jig = Storage.getById(STORE, jigId);
        if (!jig) {
            UIUtils.toast('JIG를 찾을 수 없습니다.', 'warning');
            return;
        }
        const logs = _usageLogsForJig(jigId);
        const total = logs.reduce(function (s, l) { return s + (Number(l.useCount) || 0); }, 0);
        // 같은 작업일에 여러 품목/LOT 이력이 있으면 그 날짜의 실제 사용 횟수를 합산해 표시한다.
        // 누적 보정 로그는 사용 실적이 아니므로 작업일 사용 횟수에서 제외한다.
        const dailyUsage = {};
        logs.forEach(function (log) {
            if (_isCountAdjustLog(log)) return;
            const date = String(log.date || '').trim() || '-';
            dailyUsage[date] = (dailyUsage[date] || 0) + (Number(log.useCount) || 0);
        });
        const baseline = _preMesBaselineLog(jigId);
        const adjustDelta = Number(baseline && baseline.useCount) || 0;
        const mesActual = _mesActualCount(jigId);
        const resetDate = _latestReplacementDate(Storage.getAll(LOG_STORE) || [], jigId) || jig.lastResetDate || jig.registDate || '-';
        const adminForm = _isAdminUser()
            ? '<div style="margin:0 0 12px;padding:10px 12px;border-radius:8px;border:1px solid rgba(234,88,12,0.28);background:rgba(234,88,12,0.05);">' +
                '<div style="font-size:0.82rem;font-weight:700;color:#ea580c;margin-bottom:4px;">현재 누적 보정 (관리자)</div>' +
                '<div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:8px;">입력한 값이 <strong>현재 누적횟수</strong>가 됩니다. MES 실적에 더하지 않고 덮어씁니다. MES 실적과 같은 값을 넣으면 보정이 해제됩니다.</div>' +
                '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
                    '<span style="font-size:0.78rem;color:var(--text-secondary);">MES 실적 ' + _fmt(mesActual) + '회 →</span>' +
                    '<input type="number" id="jigPreMesUsedCount" class="form-input" min="0" step="1" value="' + (total || 0) + '" ' +
                        'style="width:auto;min-width:7em;text-align:right;">' +
                    '<span style="font-size:0.8rem;color:var(--text-secondary);">회</span>' +
                    '<span style="font-size:0.78rem;color:var(--text-secondary);margin-left:6px;">이전 교체일</span>' +
                    '<input type="text" id="jigPreMesReplDate" class="form-input" inputmode="numeric" maxlength="6" placeholder="YYMMDD" ' +
                        'value="' + _esc(_ymd6(_latestReplacementDate(Storage.getAll(LOG_STORE) || [], jigId) || jig.lastResetDate || '')) + '" ' +
                        'oninput="this.value=this.value.replace(/[^0-9]/g,\'\').slice(0,6)" ' +
                        'style="width:auto;min-width:7em;text-align:center;">' +
                    '<button type="button" class="btn btn-sm btn-primary" onclick="JigModule.savePreMesUsedCount(\'' + _js(jigId) + '\')">저장</button>' +
                '</div>' +
                '<div style="font-size:0.72rem;color:var(--text-muted);margin-top:6px;">현재 저장된 교체일: <strong>' + _esc(_ymd6(_latestReplacementDate(Storage.getAll(LOG_STORE) || [], jigId) || '') || '없음') + '</strong> · 이전 교체일(YYMMDD)을 입력하면 그 날짜의 교체 이력으로 저장됩니다. 공란이면 변경하지 않습니다.</div>' +
                '</div>'
            : '';
        const aliases = (jig.partAliases || []).filter(function (p) { return p !== jig.partName; });
        const th = 'padding:6px 8px;text-align:center;font-size:0.72rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;';
        const td = 'padding:7px 8px;border-bottom:1px solid var(--border-color);font-size:0.8rem;white-space:nowrap;';

        const rows = logs.length ? logs.map(function (log, idx) {
            const work = _paintingWorkById(log.paintingWorkId);
            const inputQty = work ? (Number(work.inputQty) || 0) : 0;
            const productionQty = work ? (Number(work.productionQty) || Number(work.inputQty) || 0) : 0;
            const cvt = work ? _getProductCvt(work.carModel, work.partName, _normalizeLine(work.line)) : 0;
            const spindle = (work && cvt && inputQty) ? Math.ceil(inputQty / cvt) : 0;
            const lotText = _workLotText(work);
            const workDate = String(log.date || (work && work.date) || '-');
            const dailyUse = dailyUsage[workDate] || 0;
            const sourceLabel = _isCountAdjustLog(log)
                ? '누적 보정'
                : (log.source === 'auto_painting' ? '도장 작업일보' : (log.workType || '수동 등록'));
            const viewBtn = (work && work.id && typeof PaintingWorkModule !== 'undefined' && PaintingWorkModule.openWorkViewPage)
                ? '<button type="button" class="btn btn-sm btn-outline" style="padding:1px 7px;font-size:0.72rem;" ' +
                    'onclick="UIUtils.closeModal();PaintingWorkModule.openWorkViewPage(\'' + _js(work.id) + '\')">보기</button>'
                : '<span style="color:var(--text-muted);">-</span>';
            return '<tr>' +
                '<td style="' + td + 'text-align:center;color:var(--text-muted);">' + (idx + 1) + '</td>' +
                '<td style="' + td + '">' + _esc(workDate) + '</td>' +
                '<td style="' + td + 'text-align:right;font-weight:700;color:#0f766e;">' + _fmt(dailyUse) + '회</td>' +
                '<td style="' + td + '">' + _esc((work && work.line) || jig.line || '-') + '</td>' +
                '<td style="' + td + '">' + _esc((work && work.carModel) || jig.carModel || '-') + '</td>' +
                '<td style="' + td + '">' + _esc((work && work.partName) || jig.partName || '-') + '</td>' +
                '<td style="' + td + 'color:var(--text-muted);">' + _esc((work && work.color) || '-') + '</td>' +
                '<td style="' + td + 'font-family:monospace;color:var(--text-muted);">' + _esc(lotText || '-') + '</td>' +
                '<td style="' + td + 'text-align:right;">' + (work ? _fmt(inputQty) : '-') + '</td>' +
                '<td style="' + td + 'text-align:right;">' + (work ? _fmt(productionQty) : '-') + '</td>' +
                '<td style="' + td + 'text-align:right;">' + (spindle ? _fmt(spindle) : '-') + '</td>' +
                '<td style="' + td + 'text-align:right;font-weight:700;color:var(--accent-blue);">' + _fmt(log.useCount || 0) + '</td>' +
                '<td style="' + td + '">' + _esc(sourceLabel) + '</td>' +
                '<td style="' + td + 'white-space:normal;max-width:220px;" class="wrap" title="' + _esc(log.note || '') + '">' + _esc(log.note || '-') + '</td>' +
                '<td style="' + td + 'text-align:center;">' + viewBtn + '</td>' +
                '</tr>';
        }).join('') : '<tr><td colspan="15" style="padding:28px 12px;text-align:center;color:var(--text-muted);">이전 교체일 이후 사용 이력이 없습니다.</td></tr>';

        UIUtils.showModal(
            '지그 사용 이력 — 생산일보',
            '<div style="margin-bottom:12px;padding:10px 12px;border-radius:8px;background:rgba(37,99,235,0.06);border:1px solid rgba(37,99,235,0.2);font-size:0.84rem;">' +
                '<div><strong>' + _esc(jig.carModel || '-') + '</strong> / ' + _esc(jig.partName || '-') +
                (jig.line ? ' <span style="font-size:0.68rem;background:var(--accent-blue);color:#fff;padding:1px 6px;border-radius:4px;margin-left:4px;">' + _esc(jig.line) + '</span>' : '') +
                '</div>' +
                (aliases.length ? '<div style="margin-top:4px;font-size:0.75rem;color:var(--text-muted);">병합 품명: ' + aliases.map(_esc).join(', ') + '</div>' : '') +
                '<div style="margin-top:6px;color:var(--text-secondary);">' +
                    '이전교체일 <strong>' + _esc(resetDate) + '</strong> · ' +
                    '이력 <strong>' + _fmt(logs.length) + '</strong>건 · ' +
                    '누적 <strong style="color:var(--accent-blue);">' + _fmt(total) + '</strong>회' +
                    ' <span style="font-size:0.75rem;color:var(--text-muted);">(MES 실적 ' + _fmt(mesActual) +
                    (adjustDelta
                        ? (' · 보정 ' + (adjustDelta > 0 ? '+' : '') + _fmt(adjustDelta))
                        : '') +
                    ')</span>' +
                '</div>' +
                '<div style="margin-top:6px;font-size:0.75rem;color:var(--text-muted);">' +
                    '누적횟수 = 이전 교체일 이후 도장 작업일보(및 수동 등록)에 현재 누적 보정을 덮어쓴 값입니다.</div>' +
            '</div>' +
            adminForm +
            '<div style="overflow-x:auto;">' +
                '<table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">' +
                    '<thead><tr style="background:var(--bg-secondary);">' +
                        '<th style="' + th + '">No</th>' +
                        '<th style="' + th + '">작업일</th>' +
                        '<th style="' + th + '">작업일 사용</th>' +
                        '<th style="' + th + '">라인</th>' +
                        '<th style="' + th + '">차종</th>' +
                        '<th style="' + th + '">품명</th>' +
                        '<th style="' + th + '">컬러</th>' +
                        '<th style="' + th + '">LOT</th>' +
                        '<th style="' + th + '">투입</th>' +
                        '<th style="' + th + '">산출</th>' +
                        '<th style="' + th + '">SPINDLE</th>' +
                        '<th style="' + th + '">지그횟수</th>' +
                        '<th style="' + th + '">출처</th>' +
                        '<th style="' + th + '">비고</th>' +
                        '<th style="' + th + '">일보</th>' +
                    '</tr></thead>' +
                    '<tbody>' + rows + '</tbody>' +
                '</table>' +
            '</div>',
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>',
            'xl'
        );
    }

    async function savePreMesUsedCount(jigId) {
        if (!_isAdminUser()) {
            UIUtils.toast('현재 누적 보정은 관리자만 입력할 수 있습니다.', 'warning');
            return;
        }
        const jig = Storage.getById(STORE, jigId);
        if (!jig) {
            UIUtils.toast('JIG를 찾을 수 없습니다.', 'warning');
            return;
        }
        const raw = document.getElementById('jigPreMesUsedCount');
        const rawVal = String((raw && raw.value) || '').trim();
        const qty = rawVal === '' ? 0 : parseInt(rawVal, 10);
        if (!Number.isFinite(qty) || qty < 0) {
            UIUtils.toast('누적횟수를 숫자로 입력하세요. 공란은 0으로 저장됩니다.', 'warning');
            return;
        }
        const replEl = document.getElementById('jigPreMesReplDate');
        const replRaw = String((replEl && replEl.value) || '').trim();
        let replYmd = '';
        if (replRaw !== '') {
            replYmd = _normalizeYmd8(replRaw);
            if (!replYmd) {
                UIUtils.toast('이전 교체일은 YYMMDD 형식의 실제 날짜로 입력하세요. (예: 260821)', 'warning');
                if (replEl && replEl.focus) replEl.focus();
                return;
            }
            if (replYmd > _today()) {
                UIUtils.toast('이전 교체일은 미래 날짜일 수 없습니다.', 'warning');
                if (replEl && replEl.focus) replEl.focus();
                return;
            }
        }
        const actor = _currentUser();
        const worker = actor
            ? String(actor.displayName || actor.username || actor.id || '')
            : '';
        try {
            if (replYmd) await _upsertBaselineReplacement(jigId, replYmd, worker);
            await _upsertCountAdjust(jigId, qty, worker);
        } catch (e) {
            UIUtils.toast('저장에 실패했습니다.', 'error');
            return;
        }
        UIUtils.toast('현재 누적횟수를 ' + _fmt(qty) + '회로 보정했습니다.', 'success');
        UIUtils.closeModal();
        loadAll();
        openUsageHistory(jigId);
    }

    // 품목별 현재 누적횟수를 입력값으로 덮어쓰는 화면.
    function openPreMesBaselineBulkModal() {
        if (!_isAdminUser()) {
            UIUtils.toast('현재 누적 보정은 관리자만 입력할 수 있습니다.', 'warning');
            return;
        }
        const jigs = _collapseCoUseJigs(_enrichedJigs())
            .sort(function (a, b) {
                const ai = CAR_ORDER.indexOf(_jigCarKey(a));
                const bi = CAR_ORDER.indexOf(_jigCarKey(b));
                if (ai !== bi) return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
                return (_jigCarKey(a) || '').localeCompare(_jigCarKey(b) || '', 'ko')
                    || (a.partName || '').localeCompare(b.partName || '', 'ko')
                    || (a.line || '').localeCompare(b.line || '');
            });
        _preMesBulkCarFilter = '';
        UIUtils.showModal(
            '현재 누적 보정',
            _renderPreMesBaselineBulkBody(jigs),
            '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>',
            'xl'
        );
    }

    function _renderPreMesBaselineBulkBody(jigs) {
        const th = 'padding:6px 8px;text-align:center;font-size:0.72rem;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border-color);white-space:nowrap;';
        const td = 'padding:6px 8px;border-bottom:1px solid var(--border-color);font-size:0.8rem;';
        const note = '<div style="margin:0 0 12px;padding:10px 12px;border-radius:8px;border:1px solid rgba(234,88,12,0.28);background:rgba(234,88,12,0.05);font-size:0.78rem;color:var(--text-secondary);">' +
            '품목의 <strong>현재 누적횟수</strong>를 입력값으로 덮어씁니다. MES 실적에 더하지 않습니다.<br>' +
            '컬러만 다른 품목(6PS · BC5 등)이나 공용 지그(LH/RH 등)는 같은 지그로 묶어 한 줄에 표시합니다. 공란은 0회로 저장됩니다.<br>' +
            '이후 도장 작업 실적은 보정한 누적 위에 더해집니다. MES 실적과 같은 값을 넣으면 보정이 해제됩니다.<br>' +
            '<strong>이전 교체일</strong>(YYMMDD)을 입력하면 그 날짜의 교체 이력으로 저장되고, 이후 누적은 그 날짜 이후 실적만 집계합니다. 공란이면 교체일은 변경하지 않습니다. (각 행에 현재 저장된 교체일이 표시됩니다.)' +
            '</div>';
        if (!jigs.length) {
            return note + '<div style="padding:24px;text-align:center;color:var(--text-muted);">보정할 지그 품목이 없습니다.</div>';
        }
        const groups = _groupJigsByFamily(jigs);
        const _bulkLogs = Storage.getAll(LOG_STORE) || [];
        const rows = groups.map(function (g) {
            const rowId = 'bulkPreMes_' + g.primaryId;
            const car = _jigCarKey(g);
            const storedRepl = (g.memberIds || [g.primaryId]).reduce(function (acc, id) {
                const d = _latestReplacementDate(_bulkLogs, id) || '';
                return d > acc ? d : acc;
            }, '');
            const curRepl = _ymd6(storedRepl);
            const extra = g.colorLabels.length
                ? g.colorLabels.join(' · ')
                : (g.partNames.length > 1 ? g.partNames.slice(1).join(', ') : '');
            const partTitle = g.partNames.join(' / ');
            const currentTotal = Number((g.members[0] && g.members[0].usedCount) || g.usedCount || 0);
            return '<tr class="pre-mes-bulk-row" data-car="' + _esc(car) + '" data-jig-ids="' + _esc(g.memberIds.join(',')) + '">' +
                '<td style="' + td + 'text-align:center;font-weight:700;color:var(--accent-blue);white-space:nowrap;">' + _esc(g.carModel || '-') + '</td>' +
                '<td style="' + td + 'white-space:nowrap;" title="' + _esc(partTitle) + '">' +
                    _esc(g.familyName || g.partNames[0] || '-') +
                    (extra ? '<span style="margin-left:6px;font-size:0.72rem;font-weight:700;color:var(--accent-blue);">' + _esc(extra) + '</span>' : '') +
                '</td>' +
                '<td style="' + td + 'text-align:center;white-space:nowrap;"><span style="background:var(--accent-blue);color:#fff;padding:1px 6px;border-radius:4px;font-size:0.68rem;">' + _esc(g.line || '-') + '</span></td>' +
                '<td style="' + td + 'text-align:right;white-space:nowrap;">' + _fmt(currentTotal) + '</td>' +
                '<td style="' + td + 'text-align:center;white-space:nowrap;">' +
                    '<input type="number" id="' + rowId + '" class="form-input" min="0" step="1" value="' + currentTotal + '" ' +
                        'style="width:auto;min-width:7em;text-align:right;display:inline-block;">' +
                '</td>' +
                '<td style="' + td + 'text-align:center;white-space:nowrap;">' +
                    '<input type="text" id="bulkPreMesRepl_' + g.primaryId + '" class="form-input" inputmode="numeric" maxlength="6" ' +
                        'placeholder="YYMMDD" value="' + _esc(curRepl) + '" ' +
                        'oninput="this.value=this.value.replace(/[^0-9]/g,\'\').slice(0,6)" ' +
                        'style="width:auto;min-width:7em;text-align:center;display:inline-block;">' +
                    '<div style="font-size:0.68rem;color:var(--text-muted);margin-top:2px;">저장됨: ' + _esc(curRepl || '없음') + '</div>' +
                '</td>' +
                '<td style="' + td + 'text-align:center;white-space:nowrap;">' +
                    '<button type="button" class="btn btn-sm btn-primary" onclick="JigModule.saveBulkPreMesUsedCount(\'' + _js(g.primaryId) + '\')">저장</button>' +
                    '<span id="' + rowId + '_status" style="margin-left:6px;font-size:0.72rem;color:var(--accent-green);"></span>' +
                '</td>' +
            '</tr>';
        }).join('');
        const cars = _sortedUniqueCars(groups);
        const countByCar = {};
        groups.forEach(function (g) {
            const car = _jigCarKey(g);
            if (!car) return;
            countByCar[car] = (countByCar[car] || 0) + 1;
        });
        return note +
            '<div id="preMesBulkCarBar">' + _carFilterBar(_preMesBulkCarFilter, 'filterPreMesBulkCar', cars, countByCar, groups.length) + '</div>' +
            '<div style="max-height:60vh;overflow:auto;border:1px solid var(--border-color);border-radius:8px;">' +
            '<table id="preMesBulkTable" class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">' +
                '<thead><tr style="background:var(--bg-secondary);">' +
                    '<th style="' + th + '">차종</th>' +
                    '<th style="' + th + '">제품명</th>' +
                    '<th style="' + th + '">라인</th>' +
                    '<th style="' + th + '">현재 누적</th>' +
                    '<th style="' + th + '">보정 후 누적</th>' +
                    '<th style="' + th + '">이전 교체일<br><span style="font-weight:400;font-size:0.68rem;">YYMMDD</span></th>' +
                    '<th style="' + th + '">저장</th>' +
                '</tr></thead>' +
                '<tbody>' + rows +
                    '<tr id="preMesBulkEmptyRow" style="display:none;"><td colspan="7" style="text-align:center;padding:24px;color:var(--text-muted);">선택한 차종의 품목이 없습니다.</td></tr>' +
                '</tbody>' +
            '</table></div>';
    }

    function filterPreMesBulkCar(car) {
        _preMesBulkCarFilter = String(car || '').trim();
        const rows = document.querySelectorAll('#preMesBulkTable .pre-mes-bulk-row');
        const countByCar = {};
        let total = 0;
        let visible = 0;
        rows.forEach(function (tr) {
            const c = tr.getAttribute('data-car') || '';
            total += 1;
            if (c) countByCar[c] = (countByCar[c] || 0) + 1;
            const match = !_preMesBulkCarFilter || c === _preMesBulkCarFilter;
            tr.style.display = match ? '' : 'none';
            if (match) visible += 1;
        });
        const empty = document.getElementById('preMesBulkEmptyRow');
        if (empty) empty.style.display = visible ? 'none' : '';
        const bar = document.getElementById('preMesBulkCarBar');
        if (bar) {
            const cars = _sortedUniqueCars(Array.prototype.map.call(rows, function (tr) {
                return { carModel: tr.getAttribute('data-car') || '' };
            }));
            bar.innerHTML = _carFilterBar(_preMesBulkCarFilter, 'filterPreMesBulkCar', cars, countByCar, total);
        }
    }

    // target = 화면에 보여줄 현재 누적. MES 실적과의 차이를 보정 로그로 저장한다.
    async function _upsertCountAdjust(jigId, target, actorWorker) {
        const qty = Math.max(0, Math.round(Number(target) || 0));
        const mes = _mesActualCount(jigId);
        const delta = qty - mes;
        const logs = Storage.getAll(LOG_STORE) || [];
        const replacementDate = _latestReplacementDate(logs, jigId);
        const existing = _preMesBaselineLog(jigId);
        const date = replacementDate || _today();
        const payload = {
            jigId: jigId,
            date: date,
            workType: '누적횟수 보정',
            useCount: delta,
            source: 'pre_mes_baseline',
            adjustTargetCount: qty,
            note: '현재 누적 보정 ' + _fmt(mes) + ' → ' + _fmt(qty),
            worker: actorWorker || ''
        };
        if (delta === 0) {
            if (existing) await Storage.remove(LOG_STORE, existing.id);
            return;
        }
        if (existing) {
            await Storage.update(LOG_STORE, existing.id, Object.assign({}, existing, payload));
            return;
        }
        await Storage.add(LOG_STORE, payload);
    }

    async function _upsertPreMesBaseline(jigId, qty, actorWorker) {
        return _upsertCountAdjust(jigId, qty, actorWorker);
    }

    // 현재 누적 보정 화면에서 입력한 "이전 교체일"을 교체 이력으로 upsert 한다.
    // 같은 화면에서 만든 교체 로그(source=pre_mes_baseline_replacement)는 날짜만 갱신하고,
    // 실제 교체 로그(사진 첨부 등)와 겹치는 날짜면 새로 만들지 않는다.
    async function _upsertBaselineReplacement(jigId, ymd, worker) {
        if (!ymd) return;
        const jig = (Storage.getAll(STORE) || []).find(function (j) { return j.id === jigId; });
        const action = jig ? _resetActionForJig(jig) : '교체';
        const logs = Storage.getAll(LOG_STORE) || [];
        const existing = logs.find(function (l) {
            return l.jigId === jigId && _isResetWorkType(l.workType) && l.source === 'pre_mes_baseline_replacement';
        });
        if (existing) {
            if (String(existing.date || '') === ymd) return;
            await Storage.update(LOG_STORE, existing.id, Object.assign({}, existing, {
                date: ymd, workType: action, note: '이전 교체 이력 입력 (현재 누적 보정)', worker: worker || existing.worker || ''
            }));
            return;
        }
        const dupe = logs.some(function (l) {
            return l.jigId === jigId && _isResetWorkType(l.workType) && String(l.date || '') === ymd;
        });
        if (dupe) return;
        await Storage.add(LOG_STORE, {
            jigId: jigId, date: ymd, workType: action, useCount: 0,
            source: 'pre_mes_baseline_replacement',
            note: '이전 교체 이력 입력 (현재 누적 보정)',
            worker: worker || ''
        });
    }

    async function saveBulkPreMesUsedCount(jigId) {
        if (!_isAdminUser()) {
            UIUtils.toast('현재 누적 보정은 관리자만 입력할 수 있습니다.', 'warning');
            return;
        }
        const raw = document.getElementById('bulkPreMes_' + jigId);
        const tr = raw && raw.closest ? raw.closest('tr') : null;
        const ids = String((tr && tr.getAttribute('data-jig-ids')) || jigId)
            .split(',')
            .map(function (s) { return s.trim(); })
            .filter(Boolean);
        if (!ids.length) {
            UIUtils.toast('JIG를 찾을 수 없습니다.', 'warning');
            return;
        }
        const rawVal = String((raw && raw.value) || '').trim();
        const qty = rawVal === '' ? 0 : parseInt(rawVal, 10);
        if (!Number.isFinite(qty) || qty < 0) {
            UIUtils.toast('누적횟수를 숫자로 입력하세요. 공란은 0으로 저장됩니다.', 'warning');
            return;
        }
        const replEl = document.getElementById('bulkPreMesRepl_' + jigId);
        const replRaw = String((replEl && replEl.value) || '').trim();
        let replYmd = '';
        if (replRaw !== '') {
            replYmd = _normalizeYmd8(replRaw);
            if (!replYmd) {
                UIUtils.toast('이전 교체일은 YYMMDD 형식의 실제 날짜로 입력하세요. (예: 260821)', 'warning');
                if (replEl && replEl.focus) replEl.focus();
                return;
            }
            if (replYmd > _today()) {
                UIUtils.toast('이전 교체일은 미래 날짜일 수 없습니다.', 'warning');
                if (replEl && replEl.focus) replEl.focus();
                return;
            }
        }
        const actor = _currentUser();
        const worker = actor
            ? String(actor.displayName || actor.username || actor.id || '')
            : '';
        try {
            for (let i = 0; i < ids.length; i++) {
                if (replYmd) await _upsertBaselineReplacement(ids[i], replYmd, worker);
                await _upsertPreMesBaseline(ids[i], qty, worker);
            }
        } catch (e) {
            UIUtils.toast('저장에 실패했습니다.', 'error');
            return;
        }
        const statusEl = document.getElementById('bulkPreMes_' + jigId + '_status');
        if (statusEl) {
            statusEl.textContent = ids.length > 1 ? '저장됨 (' + ids.length + '품목)' : '저장됨';
            setTimeout(function () { if (statusEl) statusEl.textContent = ''; }, 2000);
        }
        if (tr) {
            const cells = tr.querySelectorAll('td');
            if (cells[3]) cells[3].textContent = _fmt(qty);
        }
        if (raw) raw.value = String(qty);
        if (replYmd && replEl) {
            const shown = _ymd6(replYmd);
            replEl.value = shown;
            const savedLbl = replEl.parentElement && replEl.parentElement.querySelector('div');
            if (savedLbl) savedLbl.textContent = '저장됨: ' + shown;
        }
        loadAll();
    }

    function loadAll() {
        renderBlocks(_applyJigFilters(_enrichedJigs(), { skipCar: true }));
        _populateLogFilter(Storage.getAll(STORE) || []);
        renderLog();
        _healStaleJigLife().then(function (n) {
            if (n) renderBlocks(_applyJigFilters(_enrichedJigs(), { skipCar: true }));
        }).catch(function () { /* ignore */ });
        _backfillMissingUsage().then(function (n) {
            if (n) renderBlocks(_applyJigFilters(_enrichedJigs(), { skipCar: true }));
        }).catch(function () { /* ignore */ });
        _scheduleAutoOrder(0);
    }

    /* 자동 사용 이력이 없는 도장 실적만 찾아 이력을 채운다 (예: 지그 매칭 조건이 넓어져 새로 연결되는 실적).
       기존 이력은 지우거나 고치지 않는다 — 전체 재계산과 달리 손으로 맞춘 누적 보정을 흔들지 않는다. */
    let _usageBackfillBusy = false;
    async function _backfillMissingUsage() {
        if (_usageBackfillBusy) return 0;
        const logged = {};
        (Storage.getAll(LOG_STORE) || []).forEach(function (l) {
            if (l.source === 'auto_painting' && l.paintingWorkId) logged[l.paintingWorkId] = true;
        });
        const missing = (Storage.getAll(DB.STORES.PAINTING_WORK) || []).filter(function (w) {
            return w && w.id && !logged[w.id] && _usageTargetForWork(w);
        });
        if (!missing.length) return 0;
        _usageBackfillBusy = true;
        try {
            for (let i = 0; i < missing.length; i++) await _syncUsageForWork(missing[i].id, missing[i]);
            return missing.length;
        } finally {
            _usageBackfillBusy = false;
        }
    }

    function _applyJigFilters(jigs, opts) {
        const skipCar = !!(opts && opts.skipCar);
        const itemTypeMap = _productItemTypeMap();
        return (jigs || []).filter(j => {
            if (!_showAsItems && _isAsItemType(_jigItemType(j, itemTypeMap))) return false;
            if (_currentLine && j.line !== _currentLine) return false;
            if (_currentStatus === 'warning') return _lifePct(j) >= 80 && _lifePct(j) < 100;
            if (_currentStatus === 'exceeded') return _lifePct(j) >= 100;
            if (!skipCar && _lifeCarFilter && _jigCarKey(j) !== _lifeCarFilter) return false;
            return true;
        });
    }

    function _updateFilterButtons() {
        const lineMap = { All: '', A: 'A라인', B: 'B라인' };
        Object.keys(lineMap).forEach(key => {
            const btn = document.getElementById('jigFilter' + key);
            if (btn) btn.className = 'btn btn-sm ' + (_currentLine === lineMap[key] && !_currentStatus ? 'btn-primary' : 'btn-outline');
        });
        const warningBtn = document.getElementById('jigFilterWarning');
        const exceededBtn = document.getElementById('jigFilterExceeded');
        if (warningBtn) warningBtn.className = 'btn btn-sm ' + (_currentStatus === 'warning' ? 'btn-primary' : 'btn-outline');
        if (exceededBtn) exceededBtn.className = 'btn btn-sm ' + (_currentStatus === 'exceeded' ? 'btn-primary' : 'btn-outline');
    }

    function filterLine(line) {
        _currentLine = line;
        _currentStatus = '';
        _updateFilterButtons();
        renderBlocks(_applyJigFilters(_enrichedJigs(), { skipCar: true }));
    }

    function filterStatus(status) {
        _currentStatus = _currentStatus === status ? '' : status;
        _currentLine = '';
        _updateFilterButtons();
        renderBlocks(_applyJigFilters(_enrichedJigs(), { skipCar: true }));
    }

    function filterLifeCar(car) {
        _lifeCarFilter = String(car || '').trim();
        renderBlocks(_applyJigFilters(_enrichedJigs(), { skipCar: true }));
    }

    function _sortLifeJigs(jigs, opts) {
        return (jigs || []).slice().sort(function (a, b) {
            if (opts && opts.sortByPct) {
                const dp = _lifePct(b) - _lifePct(a);
                if (dp) return dp;
            }
            const ai = CAR_ORDER.indexOf(_jigCarKey(a));
            const bi = CAR_ORDER.indexOf(_jigCarKey(b));
            if (ai !== bi) return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
            return (_jigCarKey(a) || '').localeCompare(_jigCarKey(b) || '', 'ko')
                || (a.partName || '').localeCompare(b.partName || '', 'ko')
                || (a.line || '').localeCompare(b.line || '');
        });
    }

    function _needsLifeAction(j) {
        return _lifePct(j) >= 90;
    }

    function _isLaserRelatedJig(j) {
        const names = [j && j.partName].concat(Array.isArray(j && j.partAliases) ? j.partAliases : [])
            .map(function (n) { return String(n || '').trim(); })
            .filter(Boolean);
        if (names.some(function (n) { return /레이저|레이져|laser/i.test(n); })) return true;
        const car = _jigCarKey(j);
        const products = (typeof Storage !== 'undefined' && Storage.getAll)
            ? (Storage.getAll(DB.STORES.PRODUCTS) || [])
            : [];
        return products.some(function (p) {
            const pName = String(p.partName || '').trim();
            if (!pName || names.indexOf(pName) < 0) return false;
            const pCar = String(p.carModel || '').trim();
            if (car && pCar && car !== pCar) return false;
            const text = [
                p.process1, p.process2, p.process3,
                p.process4, p.process5, p.process6,
                p.processFlow, p.route
            ].join(' ');
            return /레이저|레이져|laser/i.test(text);
        });
    }

    function _collectLaserJigLifeActions() {
        return (_enrichedJigs() || []).filter(function (j) {
            return _needsLifeAction(j) && _isLaserRelatedJig(j);
        });
    }

    /** 대시보드용 — 수명관리 화면의 '조치 필요 (90% 사용)'과 같은 기준(공용 지그 묶음, A/S 품목 제외) */
    /* 전체 지그 수명 현황 (대시보드/현황 모니터 차트용) — 조치 필요 여부와 무관하게 모두 반환 */
    function getAllJigLife() {
        const itemTypeMap = _productItemTypeMap();
        const pool = _collapseCoUseJigs((_enrichedJigs() || []).filter(function (j) {
            return !_isAsItemType(_jigItemType(j, itemTypeMap));
        }));
        return pool.map(function (j) {
            return {
                id: j.id,
                carModel: _jigCarKey(j) || '',
                partName: j.partName || '',
                line: j.line || '',
                usedCount: Number(j.usedCount) || 0,
                manage: _derivedJigLife(j).manage || Number(j.maxCount) || 0,
                pct: _lifePct(j)
            };
        }).sort(function (a, b) { return b.pct - a.pct; });
    }

    function getLifeActionJigs() {
        const itemTypeMap = _productItemTypeMap();
        const pool = _collapseCoUseJigs((_enrichedJigs() || []).filter(function (j) {
            return !_isAsItemType(_jigItemType(j, itemTypeMap));
        }));
        const orderingByJigId = {};
        (Storage.getAll(DB.STORES.JIG_ORDERING) || []).forEach(function (o) {
            if (o.jigId) orderingByJigId[o.jigId] = o;
        });
        const actionPool = pool.filter(_needsLifeAction);
        // 대시보드·현황 모니터에서 조회될 때도 발주 누락을 메운다(대기 후 1회, 후보 없으면 즉시 종료).
        if (actionPool.length) _scheduleAutoOrder(1500);
        return actionPool.map(function (j) {
            const ids = Array.isArray(j._coUseIds) ? j._coUseIds : [j.id];
            const ordering = ids.map(function (id) { return orderingByJigId[id]; }).find(Boolean);
            return {
                id: j.id,
                carModel: _jigCarKey(j) || '',
                partName: j.partName || '',
                line: j.line || '',
                usedCount: Number(j.usedCount) || 0,
                manage: _derivedJigLife(j).manage || Number(j.maxCount) || 0,
                pct: _lifePct(j),
                orderDate: ordering ? (ordering.orderDate || '-') : ''
            };
        }).sort(function (a, b) { return b.pct - a.pct; });
    }

    function _laserJigNotifyButtonHtml() {
        if (typeof AuthModule === 'undefined' || typeof AuthModule.incomingInspNotifyAdminButtonHtml !== 'function') {
            return '';
        }
        return AuthModule.incomingInspNotifyAdminButtonHtml('laser_jig', { small: true, label: '도장 지그(레이져 품목) 알림' });
    }

    function _lifePinSection(cfg, jigs, orderingByJigId, rowOpts) {
        if (!jigs.length) return '';
        return '<div class="jig-block" style="margin-bottom:16px;border:1px solid ' + cfg.border + ';border-radius:12px;overflow:hidden;background:#fff;">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 14px;background:' + cfg.bg + ';border-bottom:1px solid ' + cfg.border + ';">' +
                '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
                    '<span class="material-symbols-outlined" style="font-size:18px;color:' + cfg.color + ';">' + cfg.icon + '</span>' +
                    '<strong style="font-size:0.92rem;color:' + cfg.color + ';">' + cfg.title + '</strong>' +
                    '<span style="font-size:0.74rem;font-weight:700;color:' + cfg.color + ';">' + jigs.length + '건</span>' +
                    (cfg.actionHtml || '') +
                '</div>' +
                '<span style="font-size:0.72rem;font-weight:700;color:' + cfg.hintColor + ';">' + cfg.hint + '</span>' +
            '</div>' +
            _lifeTableRows(jigs, orderingByJigId, rowOpts) +
        '</div>';
    }

    function _lifeTableRows(jigs, orderingByJigId, opts) {
        const showTodayBadge = !!(opts && opts.showTodayBadge);
        const showActionBadge = !!(opts && opts.showActionBadge);
        const todayIdMap = (opts && opts.todayIdMap) || {};
        const thStyle = 'padding:6px 8px;text-align:center;font-size:0.72rem;color:var(--text-muted);font-weight:600;border-bottom:2px solid var(--border-color);white-space:nowrap;';
        const sorted = _sortLifeJigs(jigs, opts);
        let prevCar = null;
        const rows = sorted.map(function (j, idx) {
            const pct = Math.min(100, _lifePct(j));
            const barColor = pct >= 100 ? 'var(--accent-red)' : pct >= 80 ? 'var(--accent-orange)' : 'var(--accent-green)';
            const status = pct >= 100 ? ['수명초과', 'var(--accent-red)'] : pct >= 80 ? ['임박', 'var(--accent-orange)'] : ['정상', 'var(--accent-green)'];
            const aliases = (j.partAliases || []).filter(function (p) { return p !== j.partName; });
            const car = _jigCarKey(j) || '차종 미지정';
            const td  = 'padding:6px 8px;border-bottom:1px solid var(--border-color);font-size:0.82rem;';
            const tdn = td + 'white-space:nowrap;';
            const isNewCar = car !== prevCar;
            prevCar = car;
            const partTitle = (j.partName || '-') + (aliases.length ? ' / 병합: ' + aliases.join(', ') : '');
            const carCell = isNewCar
                ? '<td class="jig-col-short" style="' + tdn + 'text-align:center;font-weight:700;color:var(--accent-blue);">' + _esc(car) + '</td>'
                : '<td class="jig-col-short" style="' + td + 'text-align:center;color:var(--text-muted);font-size:0.75rem;"></td>';
            const todayUsed = Number(j.todayUsedCount) || 0;
            const planDay = Number(j.todayPlanUseDay) || 0;
            const planNow = Number(j.todayPlanUseNow) || 0;
            const showTodayUse = !!(showTodayBadge || todayIdMap[j.id] || todayUsed > 0 || planDay > 0);
            const todayUsedColor = todayUsed > 0 ? '#ea580c' : 'var(--text-primary)';
            const todayUseTitle = '실제 사용 실적 ' + _fmt(todayUsed) + '회'
                + (planDay > 0 ? (' · 현재시각까지 계획대비 예상 사용횟수 ' + _fmtJigUse(planNow) + '회 · 금일 계획 총사용횟수 ' + _fmtJigUse(planDay) + '회') : '')
                + (j.todayPlanHint ? (' / ' + j.todayPlanHint) : '');
            const todayUseCell = showTodayUse
                ? ('<td class="jig-col-short" style="' + tdn + 'text-align:center;cursor:pointer;" title="' + _esc(todayUseTitle) + '"'
                    + ' onclick="JigModule.openTodayUseForecast(\'' + _js(j.id) + '\')">'
                    + '<div style="font-weight:800;color:' + todayUsedColor + ';white-space:nowrap;">실적 ' + _fmt(todayUsed) + '회</div>'
                    + (planDay > 0
                        ? '<div style="font-size:0.66rem;font-weight:700;color:#c2410c;line-height:1.25;white-space:nowrap;">예상' + _fmtJigUse(planNow) + '/계획' + _fmtJigUse(planDay) + '회</div>'
                        : '')
                    + '</td>')
                : ('<td class="jig-col-short" style="' + tdn + 'text-align:center;color:var(--text-muted);">-</td>');
            const todayBadge = (showTodayBadge || todayIdMap[j.id])
                ? '<span style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;background:#fff7ed;color:#c2410c;border:1px solid #fdba74;font-size:0.66rem;font-weight:800;vertical-align:middle;white-space:nowrap;">금일</span>'
                : '';
            const actionBadge = showActionBadge
                ? (pct >= 100
                    ? '<span style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font-size:0.66rem;font-weight:800;vertical-align:middle;white-space:nowrap;">수명초과</span>'
                    : '<span style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;background:#fff7ed;color:#c2410c;border:1px solid #fdba74;font-size:0.66rem;font-weight:800;vertical-align:middle;white-space:nowrap;">조치 90%</span>')
                : '';
            return '<tr' + (isNewCar && idx > 0 ? ' style="border-top:2px solid var(--border-color);"' : '') + '>' +
                carCell +
                '<td class="jig-col-part" style="' + td + '">' +
                    '<span class="jig-part-name-text" title="' + _esc(partTitle) + '">' + _esc(j.partName || '-') + '</span>' +
                    (j._coUseCount > 1 ? '<span style="margin-left:6px;padding:1px 6px;border-radius:999px;background:#eef2ff;color:#4338ca;border:1px solid #c7d2fe;font-size:0.66rem;font-weight:800;white-space:nowrap;">공용 ' + j._coUseCount + '건</span>' : '') +
                    todayBadge + actionBadge +
                    (aliases.length ? '<span class="jig-part-alias">병합: ' + aliases.map(_esc).join(', ') + '</span>' : '') +
                '</td>' +
                '<td class="jig-col-short" style="' + tdn + 'text-align:center;"><span style="background:var(--accent-blue);color:#fff;padding:1px 6px;border-radius:4px;font-size:0.68rem;">' + _esc(j.line || '-') + '</span></td>' +
                '<td class="jig-col-short" style="' + tdn + 'text-align:center;">' + (function () {
                    const m = _derivedJigLife(j).manage;
                    return m ? _fmt(m) : '-';
                })() + '</td>' +
                '<td class="jig-col-short" style="' + tdn + 'text-align:center;">' +
                    '<button type="button" class="btn btn-sm btn-outline"' +
                    ' title="' + (_isAdminUser() ? '이력 보기 · 현재 누적 보정' : '생산일보 이력 보기') + ((j.preMesUsedCount || 0) ? ' (보정 ' + ((Number(j.preMesUsedCount) > 0) ? '+' : '') + _fmt(j.preMesUsedCount) + '회)' : '') + '"' +
                    ' onclick="JigModule.openUsageHistory(\'' + _js(j.id) + '\')"' +
                    ' style="padding:1px 8px;font-size:0.82rem;font-weight:700;color:var(--accent-blue);border-color:rgba(37,99,235,.35);">' +
                    _fmt(j.usedCount || 0) +
                    '</button>' +
                '</td>' +
                todayUseCell +
                '<td class="jig-col-progress" style="' + td + '">' +
                    '<div class="jig-life-bar-wrap" title="90% 도달 시 조치 준비">' +
                        '<div class="jig-life-bar">' +
                            '<div style="width:' + pct + '%;background:' + barColor + ';height:100%;border-radius:4px;"></div>' +
                            '<div style="position:absolute;left:90%;top:0;bottom:0;width:2px;background:var(--accent-red);box-shadow:0 0 0 1px rgba(255,255,255,.8);"></div>' +
                        '</div>' +
                        '<span style="font-size:0.72rem;font-weight:700;color:' + barColor + ';">' + pct.toFixed(0) + '%</span>' +
                    '</div>' +
                '</td>' +
                '<td class="jig-col-short" style="' + tdn + 'text-align:center;font-size:0.78rem;color:var(--text-muted);">' +
                    (j.lastResetDate || j.registDate || '-') +
                    (orderingByJigId[j.id] ? '<span style="margin-left:4px;padding:1px 5px;background:var(--accent-blue);color:#fff;border-radius:4px;font-size:0.68rem;font-weight:600;">발주 ' + _esc(orderingByJigId[j.id].orderDate || '-') + '</span>' : '') +
                '</td>' +
                '<td class="jig-col-short" style="' + tdn + 'text-align:center;"><span style="background:' + status[1] + ';color:#fff;padding:1px 7px;border-radius:4px;font-size:0.68rem;">' + status[0] + '</span></td>' +
                '<td class="jig-col-short" style="' + tdn + 'text-align:center;">' +
                    '<button class="btn btn-sm btn-outline" onclick="JigModule.resetCount(\'' + _js(j.id) + '\')" style="padding:2px 8px;font-size:0.78rem;" title="조치 초기화">조치</button>' +
                '</td>' +
            '</tr>';
        }).join('');
        return '<div class="jig-table-scroll"><table class="jig-life-table">' +
            '<thead><tr style="background:var(--bg-secondary);">' +
            '<th class="jig-col-short" style="' + thStyle + '">차종</th>' +
            '<th class="jig-col-part" style="' + thStyle + '">제품명</th>' +
            '<th class="jig-col-short" style="' + thStyle + '">라인</th>' +
            '<th class="jig-col-short" style="' + thStyle + '">수명횟수</th>' +
            '<th class="jig-col-short" style="' + thStyle + '">누적횟수</th>' +
            '<th class="jig-col-short" style="' + thStyle + '">금일 사용 횟수</th>' +
            '<th class="jig-col-progress" style="' + thStyle + '">수명진행률</th>' +
            '<th class="jig-col-short" style="' + thStyle + '">이전교체일</th>' +
            '<th class="jig-col-short" style="' + thStyle + '">상태</th>' +
            '<th class="jig-col-short" style="' + thStyle + '">수명조치</th>' +
            '</tr></thead><tbody>' + (rows || '<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--text-muted);">해당하는 지그가 없습니다.</td></tr>') +
            '</tbody></table></div>';
    }

    function renderBlocks(jigs) {
        const el = document.getElementById('jigBlocks');
        if (!el) return;
        const pool = _collapseCoUseJigs(jigs || []);
        if (!pool.length) {
            el.innerHTML = `<div style="text-align:center;padding:60px;color:var(--text-muted);">
                <span class="material-symbols-outlined" style="font-size:3rem;display:block;opacity:0.3;margin-bottom:8px;">build</span>
                등록된 JIG가 없습니다. 단건 등록으로 도장 JIG를 등록하세요.
            </div>`;
            _refreshAsShowCount();
            return;
        }

        const cars = _sortedUniqueCars(pool);
        const countByCar = {};
        pool.forEach(function (j) {
            const car = _jigCarKey(j);
            if (!car) return;
            countByCar[car] = (countByCar[car] || 0) + 1;
        });
        if (_lifeCarFilter && cars.indexOf(_lifeCarFilter) < 0) {
            cars.push(_lifeCarFilter);
            if (countByCar[_lifeCarFilter] == null) countByCar[_lifeCarFilter] = 0;
        }
        const filtered = pool.filter(function (j) {
            return !_lifeCarFilter || _jigCarKey(j) === _lifeCarFilter;
        });
        const todayJobs = _todayPaintingJobs();
        const todayAll = filtered.filter(function (j) {
            return todayJobs.some(function (job) {
                if (_jigMatchesWorkJob(j, job)) return true;
                const hit = _findJigForProduct(Storage.getAll(STORE) || [], job.car, job.part, job.line);
                return !!hit && hit.id === j.id;
            });
        });
        const todayAllIds = {};
        todayAll.forEach(function (j) { todayAllIds[j.id] = true; });
        const actionJigs = filtered.filter(_needsLifeAction);
        const actionIds = {};
        actionJigs.forEach(function (j) { actionIds[j.id] = true; });
        const todayJigs = todayAll.filter(function (j) { return !actionIds[j.id]; });
        const rest = filtered.filter(function (j) { return !actionIds[j.id] && !todayAllIds[j.id]; });

        const orderings = Storage.getAll(DB.STORES.JIG_ORDERING) || [];
        const orderingByJigId = {};
        orderings.forEach(function (o) {
            if (o.jigId) orderingByJigId[o.jigId] = o;
        });

        const actionHtml = _lifePinSection({
            title: '조치 필요 (90% 사용)',
            icon: 'warning',
            color: '#b91c1c',
            hintColor: '#9f1239',
            border: '#fecaca',
            bg: '#fef2f2',
            hint: '조치가 다가옵니다. JIG 발주가 필요합니다.',
            actionHtml: '<button type="button" class="btn btn-sm btn-outline" onclick="JigModule.autoRegisterActionOrders()" style="padding:2px 8px;font-size:0.72rem;font-weight:700;border-color:#fecaca;color:#b91c1c;" title="조치 필요(90% 이상) 지그를 발주 관리에 자동 등록하고 발주 관리 화면으로 이동합니다.">발주 관리</button>' +
                _laserJigNotifyButtonHtml()
        }, actionJigs, orderingByJigId, { showActionBadge: true, todayIdMap: todayAllIds, sortByPct: true });

        const todayHtml = _lifePinSection({
            title: '금일 작업 품목 지그',
            icon: 'today',
            color: '#047857',
            hintColor: '#065f46',
            border: '#86efac',
            bg: '#dcfce7',
            hint: '금일사용 = 실적 / 현재시각 예측 · 금일계획 (계획 시간 비례)'
        }, todayJigs, orderingByJigId, { showTodayBadge: true });

        const restTitle = (actionJigs.length || todayJigs.length)
            ? '<div style="display:flex;align-items:center;gap:8px;margin:0 0 8px;">' +
                '<strong style="font-size:0.88rem;">전체 지그</strong>' +
                '<span style="font-size:0.74rem;color:var(--text-muted);">' + rest.length + '건</span>' +
              '</div>'
            : '';

        let bodyHtml = '';
        if (!filtered.length) {
            bodyHtml = '<div style="text-align:center;padding:36px;color:var(--text-muted);">선택한 차종의 지그가 없습니다.</div>';
        } else {
            bodyHtml = actionHtml + todayHtml;
            if (rest.length) {
                bodyHtml += '<div class="jig-block">' + restTitle + _lifeTableRows(rest, orderingByJigId, { showTodayBadge: false }) + '</div>';
            }
        }

        el.innerHTML =
            _carFilterBar(_lifeCarFilter, 'filterLifeCar', cars, countByCar, pool.length) +
            bodyHtml;
        _bindJigLifeFit();
        _scheduleFitJigLifePartNames();
        _refreshAsShowCount();
    }

    function _fitJigLifePartNames() {
        document.querySelectorAll('#jigBlocks .jig-life-table').forEach(_fitOneJigLifeTable);
    }

    function _fitOneJigLifeTable(table) {
        if (!table) return;
        const wrap = table.closest('.jig-table-scroll');
        if (!wrap) return;
        const names = table.querySelectorAll('.jig-part-name-text');
        names.forEach(function (el) { el.style.fontSize = ''; });
        table.querySelectorAll('.jig-col-part, .jig-col-progress').forEach(function (cell) {
            cell.style.width = '';
            cell.style.maxWidth = '';
        });
        const oldGroup = table.querySelector('colgroup');
        if (oldGroup) oldGroup.remove();

        // 열 폭은 CSS(짧은 열 1%·nowrap, 진행률 열이 남는 폭 차지)에 맡긴다.
        // 예전처럼 픽셀로 열 폭을 고정하면, 화면 배율 보정(zoom) 상태에서 측정값(getBoundingClientRect)과
        // 실제 폭(clientWidth)의 기준이 달라 머리글이 겹치고 오른쪽 열(이전교체일·상태·수명조치)이 잘렸다.
        table.style.tableLayout = '';
        table.style.width = '';
        table.style.maxWidth = '';
        wrap.style.overflowX = '';

        names.forEach(function (el) {
            const base = parseFloat(window.getComputedStyle(el).fontSize) || 13;
            if (el.scrollWidth <= el.clientWidth + 0.5) return;
            let lo = 8;
            let hi = base;
            let best = 8;
            for (let i = 0; i < 12; i++) {
                const mid = (lo + hi) / 2;
                el.style.fontSize = mid + 'px';
                if (el.scrollWidth <= el.clientWidth + 0.5) {
                    best = mid;
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            el.style.fontSize = best + 'px';
        });
    }

    function _scheduleFitJigLifePartNames() {
        if (_jigLifeFitRaf) cancelAnimationFrame(_jigLifeFitRaf);
        _jigLifeFitRaf = requestAnimationFrame(function () {
            _jigLifeFitRaf = 0;
            _fitJigLifePartNames();
        });
    }

    function _bindJigLifeFit() {
        if (_jigLifeFitBound) return;
        _jigLifeFitBound = true;
        window.addEventListener('resize', _scheduleFitJigLifePartNames);
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', _scheduleFitJigLifePartNames);
        }
    }

    function _populateLogFilter(jigs) {
        const carSel = document.getElementById('jigLogCarFilter');
        const partSel = document.getElementById('jigLogPartFilter');
        if (!carSel || !partSel) return;
        const curCar = carSel.value || '';
        const curPart = partSel.value || '';
        const cars = [...new Set(jigs.map(j => j.carModel).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
        carSel.innerHTML = `<option value="">전체 차종</option>` + cars.map(c => `<option value="${_esc(c)}" ${c === curCar ? 'selected' : ''}>${_esc(c)}</option>`).join('');
        const parts = [...new Set(jigs.filter(j => !curCar || j.carModel === curCar).flatMap(_jigPartNames))].sort((a, b) => a.localeCompare(b, 'ko'));
        partSel.innerHTML = `<option value="">전체 품목</option>` + parts.map(p => `<option value="${_esc(p)}" ${p === curPart ? 'selected' : ''}>${_esc(p)}</option>`).join('');
    }

    function onLogCarChange() {
        _populateLogFilter(Storage.getAll(STORE) || []);
    }

    function resetLogFilter() {
        const s = document.getElementById('jigLogStart');
        const e = document.getElementById('jigLogEnd');
        const c = document.getElementById('jigLogCarFilter');
        const p = document.getElementById('jigLogPartFilter');
        if (s) s.value = _monthAgo();
        if (e) e.value = _today();
        if (c) c.value = '';
        if (p) p.value = '';
        _populateLogFilter(Storage.getAll(STORE) || []);
        renderLog();
    }

    function renderLog() {
        const el = document.getElementById('jigLogTable');
        if (!el) return;
        const start = document.getElementById('jigLogStart')?.value || '';
        const end = document.getElementById('jigLogEnd')?.value || '';
        const carFilter = document.getElementById('jigLogCarFilter')?.value || '';
        const partFilter = document.getElementById('jigLogPartFilter')?.value || '';
        const jigs = Storage.getAll(STORE) || [];
        const jigMap = {};
        jigs.forEach(j => { jigMap[j.id] = j; });
        let logs = Storage.getAll(LOG_STORE) || [];
        logs = logs.filter(l => {
            if (start && l.date < start) return false;
            if (end && l.date > end) return false;
            const jig = jigMap[l.jigId];
            if (carFilter && (jig?.carModel || '') !== carFilter) return false;
            if (partFilter && !_jigMatchesPart(jig, partFilter)) return false;
            return true;
        }).sort((a, b) => (b.date || '').localeCompare(a.date || ''));

        if (!logs.length) {
            el.innerHTML = `<p style="color:var(--text-muted);font-size:0.85rem;padding:16px 0;text-align:center;">조회된 이력이 없습니다.</p>`;
            return;
        }

        const table = rows => `
        <div class="data-table-wrapper jig-log-table-wrap">
        <table class="data-table" style="width:100%;font-size:0.8rem;">
            <thead><tr>
                <th>일자</th><th>차종</th><th>품명</th><th>내용</th><th>횟수</th><th>비고</th><th>작업</th>
            </tr></thead>
            <tbody>${rows.map(l => {
                const jig = jigMap[l.jigId] || {};
                return `<tr>
                    <td>${_esc(l.date || '-')}</td>
                    <td>${_esc(jig.carModel || '-')}</td>
                    <td>${_esc(jig.partName || '-')}</td>
                    <td>${_esc(l.workType || '-')}</td>
                    <td style="text-align:right;font-weight:700;color:var(--accent-blue);">${_fmt(l.useCount || 0)}</td>
                    <td style="color:var(--text-muted);max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${_esc(l.note || '')}">${_esc(l.note || '')}</td>
                    <td><button class="btn btn-sm btn-danger" onclick="JigModule.removeLog('${_js(l.id)}')" style="padding:2px 8px;">삭제</button></td>
                </tr>`;
            }).join('')}</tbody>
        </table>
        </div>`;

        const aLogs = logs.filter(l => (jigMap[l.jigId]?.line || '') === 'A라인');
        const bLogs = logs.filter(l => (jigMap[l.jigId]?.line || '') === 'B라인');
        const etcLogs = logs.filter(l => !['A라인', 'B라인'].includes(jigMap[l.jigId]?.line || ''));
        el.innerHTML = `
            <div class="jig-log-grid">
                <div>${aLogs.length ? `<h5 style="margin:0 0 6px;">A라인 (${aLogs.length}건)</h5>${table(aLogs)}` : ''}</div>
                <div>${bLogs.length ? `<h5 style="margin:0 0 6px;">B라인 (${bLogs.length}건)</h5>${table(bLogs)}` : ''}</div>
            </div>
            ${etcLogs.length ? `<div style="margin-top:12px;"><h5 style="margin:0 0 6px;">기타 (${etcLogs.length}건)</h5>${table(etcLogs)}</div>` : ''}`;
    }

    function openBatchRegisterModal() {
        // 도장 공정이 있는 제품만 대상
        const products = _paintingProducts();
        const jigs = Storage.getAll(STORE) || [];
        if (!products.length) {
            UIUtils.toast('도장 공정이 설정된 제품이 없습니다. 관리/설정 > 제품 정보에서 공정별 사양에 도장-A 또는 도장-B를 등록하세요.', 'warning');
            return;
        }

        const jigMap = {};
        jigs.forEach(j => {
            _jigPartNames(j).forEach(part => {
                const key = `${j.carModel}||${part}`;
                if (!jigMap[key]) jigMap[key] = {};
                jigMap[key][j.line || ''] = j;
            });
        });

        const groups = {};
        let excluded = 0;
        products.forEach(p => {
            if (!p.partName) return;
            if (_getProductPaintingLines(p).length === 0) {
                excluded++;
                return;
            }
            const car = p.carModel || '미지정';
            if (!groups[car]) groups[car] = [];
            if (!groups[car].find(x => x.partName === p.partName)) groups[car].push(p);
        });

        const groupEntries = Object.entries(groups).sort(([a], [b]) => a.localeCompare(b, 'ko'));
        let rowIndex = 0;
        const carFilterOptions = groupEntries.map(([car, prods]) => `<option value="${_esc(car)}">${_esc(car)} (${prods.length})</option>`).join('');
        const hiddenRegistered = [];
        const groupHtmls = groupEntries.map(([car, prods]) => {
            const items = prods.sort((a, b) => (a.partName || '').localeCompare(b.partName || '', 'ko'));
            const cells = items.flatMap(p => {
                const key = `${car}||${p.partName}`;
                return _getProductPaintingLines(p).map(line => {
                    const existing = (jigMap[key] || {})[line];
                    if (existing && Number(existing.maxCount) > 0) {
                        hiddenRegistered.push({ id: existing.id, car, partName: p.partName, line, maxCount: existing.maxCount });
                        return '';
                    }
                    const ri = rowIndex++;
                    return `
                    <div style="background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:6px;padding:10px 12px;display:grid;grid-template-columns:28px minmax(180px,1fr) 90px minmax(180px,260px);gap:12px;align-items:center;">
                        <input type="checkbox" data-merge-ri="${ri}" title="병합 선택">
                        <div>
                            <div style="font-size:0.82rem;font-weight:600;color:var(--text-primary);">${_esc(p.partName)}</div>
                            <div style="font-size:0.72rem;color:var(--text-muted);">${_esc(car)}</div>
                        </div>
                        <div style="text-align:center;"><span style="background:var(--accent-blue);color:#fff;padding:2px 8px;border-radius:4px;font-size:0.75rem;">${line}</span></div>
                        <div style="display:flex;align-items:center;gap:6px;">
                            <input type="hidden" data-ri="${ri}" data-field="carModel" value="${_esc(car)}">
                            <input type="hidden" data-ri="${ri}" data-field="partName" value="${_esc(p.partName)}">
                            <input type="hidden" data-ri="${ri}" data-field="line" value="${line}">
                            <input type="hidden" data-ri="${ri}" data-field="id" value="${existing ? _esc(existing.id) : ''}">
                            <input type="number" class="form-input" data-ri="${ri}" data-field="maxCount" value="${existing ? (existing.maxCount || '') : ''}" placeholder="수명 횟수" min="0" style="flex:1;font-size:0.82rem;text-align:right;">
                            <span style="font-size:0.75rem;color:var(--text-muted);white-space:nowrap;">회</span>
                        </div>
                    </div>`;
                });
            });
            if (!cells.join('').trim()) return '';
            return `
            <div class="jig-batch-car-group" data-car="${_esc(car)}" style="margin-bottom:14px;">
                <div style="font-size:0.82rem;font-weight:700;color:var(--accent-blue);padding:8px 10px;margin-bottom:8px;display:flex;align-items:center;gap:6px;background:rgba(59,130,246,0.08);border:1px solid rgba(59,130,246,0.18);border-radius:8px;">
                    <span class="material-symbols-outlined" style="font-size:0.95rem;">directions_car</span>${_esc(car)}
                    <span style="font-weight:400;color:var(--text-muted);">(${items.length}개 품목)</span>
                </div>
                <div style="display:grid;grid-template-columns:1fr;gap:8px;">${cells.join('')}</div>
            </div>`;
        }).join('');

        const hiddenHtml = hiddenRegistered.length ? `
            <details style="margin-top:12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-primary);">
                <summary style="cursor:pointer;padding:10px 12px;font-size:0.82rem;font-weight:700;color:var(--text-secondary);">
                    등록 완료 항목 ${hiddenRegistered.length}건
                </summary>
                <div style="max-height:220px;overflow:auto;border-top:1px solid var(--border-color);">
                    <table class="data-table" style="width:100%;font-size:0.78rem;">
                        <thead><tr><th>차종</th><th>품명</th><th>라인</th><th style="text-align:right;">수명 횟수</th><th style="width:80px;text-align:center;">저장</th></tr></thead>
                        <tbody>
                            ${hiddenRegistered.map(r => `
                                <tr>
                                    <td>${_esc(r.car)}</td>
                                    <td>${_esc(r.partName)}</td>
                                    <td>${_esc(r.line)}</td>
                                    <td style="text-align:right;">
                                        <input type="number" class="form-input" id="batchDoneMax_${_esc(r.id)}" value="${r.maxCount}" min="1" style="width:120px;text-align:right;display:inline-block;">
                                    </td>
                                    <td style="text-align:center;">
                                        <button class="btn btn-sm btn-outline" onclick="JigModule.updateRegisteredMaxCount('${_js(r.id)}')">저장</button>
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            </details>` : '';

        UIUtils.showModal(
            '<span class="material-symbols-outlined" style="vertical-align:middle;margin-right:4px;">table_rows</span> 전품목 JIG 일괄 등록',
            `<div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:12px;padding:8px 12px;background:rgba(59,130,246,0.06);border-radius:6px;border-left:3px solid var(--accent-blue);">
                제품 정보의 제조공정(도장-A/도장-B)을 기준으로 해당 라인만 표시됩니다. 수명 횟수를 입력한 항목만 저장됩니다.
                ${excluded ? `<br><span>도장 공정이 없는 사출품 ${excluded}건은 목록에서 제외했습니다.</span>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;padding:10px 12px;background:var(--bg-secondary);border-radius:8px;">
                <label style="font-size:0.82rem;font-weight:700;color:var(--text-secondary);">차종 필터</label>
                <select class="form-select" id="batchJigCarFilter" style="width:220px;" onchange="JigModule.filterBatchCar(this.value)">
                    <option value="">전체 차종</option>${carFilterOptions}
                </select>
                <button type="button" class="btn btn-sm btn-outline" onclick="document.getElementById('batchJigCarFilter').value=''; JigModule.filterBatchCar('');">전체 보기</button>
                <button type="button" class="btn btn-sm btn-primary" onclick="JigModule.openBatchMergeModal()">
                    <span class="material-symbols-outlined" style="font-size:0.9rem;vertical-align:middle;">merge_type</span> 선택 병합
                </button>
            </div>
            <div id="batchJigForm" style="max-height:60vh;overflow-y:auto;padding-right:4px;">${groupHtmls || '<p style="padding:20px;color:var(--text-muted);">새로 등록할 도장 JIG 항목이 없습니다.</p>'}</div>
            ${hiddenHtml}`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="JigModule.saveBatch()">
                <span class="material-symbols-outlined" style="font-size:0.9rem;vertical-align:middle;">save</span> 일괄 저장
             </button>`,
            'xl'
        );
    }

    function filterBatchCar(carModel) {
        document.querySelectorAll('#batchJigForm .jig-batch-car-group').forEach(group => {
            group.style.display = (!carModel || group.dataset.car === carModel) ? '' : 'none';
        });
    }

    function _refreshBatchRegisterModal(fromNestedModal) {
        UIUtils.closeModal();
        setTimeout(() => {
            if (fromNestedModal) UIUtils.closeModal();
            openBatchRegisterModal();
            loadAll();
        }, 0);
    }

    function _collectBatchRowsFromForm() {
        const rows = {};
        const form = document.getElementById('batchJigForm');
        if (!form) return rows;
        form.querySelectorAll('[data-ri]').forEach(el => {
            const ri = el.dataset.ri;
            if (!rows[ri]) rows[ri] = {};
            rows[ri][el.dataset.field] = el.value;
        });
        return rows;
    }

    async function updateRegisteredMaxCount(id) {
        const input = document.getElementById('batchDoneMax_' + id);
        const maxCount = parseInt(input && input.value || 0);
        if (!maxCount) {
            UIUtils.toast('수명 횟수를 입력하세요.', 'warning');
            return;
        }
        const jig = Storage.getById(STORE, id);
        if (!jig) {
            UIUtils.toast('JIG 정보를 찾을 수 없습니다.', 'warning');
            return;
        }
        await Storage.update(STORE, id, { ...jig, maxCount, updatedAt: new Date().toISOString() });
        UIUtils.toast('수명 횟수가 수정되었습니다.', 'success');
        _refreshBatchRegisterModal(false);
    }

    function openBatchMergeModal() {
        const rows = _collectBatchRowsFromForm();
        const selected = Array.from(document.querySelectorAll('#batchJigForm [data-merge-ri]:checked'))
            .map(chk => rows[chk.dataset.mergeRi])
            .filter(Boolean);
        if (selected.length < 2) {
            UIUtils.toast('병합할 품목을 2개 이상 선택하세요.', 'warning');
            return;
        }
        const carSet = [...new Set(selected.map(r => r.carModel))];
        const lineSet = [...new Set(selected.map(r => r.line))];
        if (carSet.length > 1 || lineSet.length > 1) {
            UIUtils.toast('병합은 같은 차종, 같은 라인끼리만 가능합니다.', 'warning');
            return;
        }
        _batchMergeRows = selected;
        const maxCount = selected.map(r => parseInt(r.maxCount || 0)).find(Boolean) || '';
        const defaultName = selected[0].partName || '';
        UIUtils.showModal(
            'JIG 품목 병합',
            `<div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:12px;padding:10px 12px;background:var(--bg-secondary);border-radius:8px;">
                선택한 품목들은 하나의 JIG 수명으로 누적됩니다. 데이터 보정/재계산 시 아래 모든 품명이 같은 JIG로 연결됩니다.
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group"><label class="form-label">차종</label><input class="form-input" value="${_esc(carSet[0])}" disabled></div>
                <div class="form-group"><label class="form-label">라인</label><input class="form-input" value="${_esc(lineSet[0])}" disabled></div>
                <div class="form-group" style="grid-column:1 / -1;"><label class="form-label">대표 JIG 품명</label><input class="form-input" id="mergeJigPartName" value="${_esc(defaultName)}"></div>
                <div class="form-group"><label class="form-label">수명 횟수</label><input type="number" class="form-input" id="mergeJigMaxCount" value="${maxCount}" min="1"></div>
            </div>
            <div style="margin-top:10px;font-size:0.82rem;">
                <div style="font-weight:700;margin-bottom:6px;">병합 품목</div>
                <ul style="margin:0;padding-left:20px;line-height:1.7;">${selected.map(r => `<li>${_esc(r.partName)}</li>`).join('')}</ul>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="JigModule.saveBatchMerge()">병합 저장</button>`,
            'lg'
        );
    }

    async function saveBatchMerge() {
        if (!_batchMergeRows.length) return;
        const carModel = _batchMergeRows[0].carModel;
        const line = _batchMergeRows[0].line;
        const partAliases = [...new Set(_batchMergeRows.map(r => r.partName).filter(Boolean))];
        const partName = document.getElementById('mergeJigPartName')?.value.trim() || partAliases[0];
        const maxCount = parseInt(document.getElementById('mergeJigMaxCount')?.value || 0);
        if (!maxCount) {
            UIUtils.toast('수명 횟수를 입력하세요.', 'warning');
            return;
        }

        const allJigs = Storage.getAll(STORE) || [];
        const selectedIds = [...new Set(_batchMergeRows.map(r => r.id).filter(Boolean))];
        let target = selectedIds.length ? allJigs.find(j => j.id === selectedIds[0]) : null;
        if (!target) target = allJigs.find(j => j.carModel === carModel && j.line === line && partAliases.some(p => _jigMatchesPart(j, p)));

        const payload = {
            ...(target || {}),
            carModel,
            partName,
            partAliases,
            line,
            maxCount,
            registDate: (target && target.registDate) || _today(),
            merged: true,
            updatedAt: new Date().toISOString()
        };

        let targetId = target && target.id;
        if (targetId) {
            await Storage.update(STORE, targetId, payload);
        } else {
            const added = await Storage.add(STORE, payload);
            targetId = added && added.id;
        }

        if (targetId) {
            const logs = Storage.getAll(LOG_STORE) || [];
            for (const id of selectedIds) {
                if (id === targetId) continue;
                for (const log of logs.filter(l => l.jigId === id)) {
                    await Storage.update(LOG_STORE, log.id, { ...log, jigId: targetId, note: `${log.note || ''} / 병합 이전` });
                }
                await Storage.remove(STORE, id);
            }
        }

        UIUtils.toast(`JIG 병합 완료 (${partAliases.length}개 품목)`, 'success');
        _batchMergeRows = [];
        _refreshBatchRegisterModal(true);
    }

    async function saveBatch() {
        const rows = _collectBatchRowsFromForm();
        let saved = 0;
        let skipped = 0;
        for (const r of Object.values(rows)) {
            const maxCount = parseInt(r.maxCount || 0);
            if (!maxCount) {
                skipped++;
                continue;
            }
            const data = { carModel: r.carModel, partName: r.partName, line: r.line, maxCount, registDate: _today() };
            if (r.id) {
                const prev = Storage.getById(STORE, r.id) || {};
                await Storage.update(STORE, r.id, { ...prev, ...data });
            } else {
                const existing = _findJigForProduct(Storage.getAll(STORE) || [], r.carModel, r.partName, r.line);
                if (existing) await Storage.update(STORE, existing.id, { ...existing, maxCount });
                else await Storage.add(STORE, data);
            }
            saved++;
        }
        UIUtils.toast(`저장 완료: ${saved}건 저장, ${skipped}건 건너뜀`, 'success');
        UIUtils.closeModal();
        loadAll();
    }

    function _carModelOptions(selected = '') {
        // 도장 공정이 있는 제품의 차종만 표시
        const paintingProds = _paintingProducts();
        const cars = [...new Set(paintingProds.map(p => p.carModel).filter(Boolean))];
        if (selected && !cars.includes(selected)) cars.push(selected);
        cars.sort((a, b) => a.localeCompare(b, 'ko'));
        const note = cars.length === 0
            ? '<option value="" disabled>도장 공정 제품 없음</option>'
            : '';
        return `<option value="">선택</option>${note}` + cars.map(c => `<option value="${_esc(c)}" ${c === selected ? 'selected' : ''}>${_esc(c)}</option>`).join('');
    }

    function _partNameOptions(carModel, selected = '') {
        // 도장 공정이 있는 제품의 품명만 표시
        const paintingProds = _paintingProducts();
        const parts = [...new Set(
            paintingProds.filter(p => !carModel || p.carModel === carModel)
                      .map(p => p.partName).filter(Boolean)
        )];
        // 기존 대장 품명이 마스터 목록에 없어도 보기/수정 시 표시
        if (selected && !parts.includes(selected)) parts.push(selected);
        const sorted = [...parts].sort((a, b) => a.localeCompare(b, 'ko'));
        return `<option value="">선택</option>` + sorted.map(p => `<option value="${_esc(p)}" ${p === selected ? 'selected' : ''}>${_esc(p)}</option>`).join('');
    }

    function _masterSelectedPartNames(d = {}) {
        return [...new Set(_jigPartNames(d))];
    }

    // 차종군(A3/A3 PA) 안의 모든 차종 품명을 [{part, car}] 로 반환. 그 외 차종은 해당 차종만.
    // 단, 공용으로 끌어오는 "다른 차종"의 A/S 품목은 제외한다(양산 지그에 A/S 실적이 섞이지 않도록).
    function _masterPartListForCar(carModel, selectedParts = []) {
        const group = _carAliasGroup(carModel);
        const paintingProds = _paintingProducts();
        const itemTypeMap = _productItemTypeMap();
        const rows = [];
        const seen = {};
        paintingProds.forEach(p => {
            const part = String(p.partName || '').trim();
            if (!part) return;
            const pcar = String(p.carModel || '').trim();
            if (carModel && group.indexOf(pcar) < 0) return;
            // 다른 차종(공용 후보)의 A/S 품목은 목록에서 제외
            if (carModel && pcar !== String(carModel).trim()
                && _isAsItemType(itemTypeMap[pcar + '||' + part] || _normItemType(p.itemType))) return;
            const k = pcar + '||' + part;
            if (seen[k]) return;
            seen[k] = true;
            rows.push({ part: part, car: pcar });
        });
        (selectedParts || []).forEach(p => {
            if (p && !rows.some(r => r.part === p)) rows.push({ part: p, car: carModel || '' });
        });
        return rows.sort((a, b) => (a.car || '').localeCompare(b.car || '', 'ko') || a.part.localeCompare(b.part, 'ko'));
    }

    function _masterPartNamesFieldHtml(carModel, selectedParts = [], readOnly = false) {
        const selected = [...new Set((selectedParts || []).filter(Boolean))];
        if (readOnly) {
            if (!selected.length) {
                return `<div style="padding:10px 12px;color:var(--text-muted);border:1px dashed var(--border-color);border-radius:8px;">품명 없음</div>`;
            }
            return `<div style="display:flex;flex-wrap:wrap;gap:6px;">
                ${selected.map((p, i) => `
                    <span class="jigMasterPartView" data-part="${_esc(p)}" style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;font-size:0.78rem;font-weight:${i === 0 ? 700 : 500};
                        background:${i === 0 ? 'rgba(37,99,235,0.12)' : 'var(--bg-secondary)'};color:${i === 0 ? 'var(--accent-blue)' : 'var(--text-primary)'};border:1px solid ${i === 0 ? 'rgba(37,99,235,0.35)' : 'var(--border-color)'};">
                        ${i === 0 ? '대표 · ' : ''}${_esc(p)}
                    </span>`).join('')}
            </div>
            ${selected.length > 1 ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:6px;">공용 지그 · ${selected.length}개 품명</div>` : ''}`;
        }
        const rows = _masterPartListForCar(carModel, selected);
        if (!rows.length) {
            return `<div id="jigMasterPartPick" style="padding:10px 12px;color:var(--text-muted);border:1px dashed var(--border-color);border-radius:8px;">해당 차종의 도장 제품이 없습니다.</div>`;
        }
        const group = _carAliasGroup(carModel);
        const multiCar = group.length > 1;
        const seenPart = {};
        let lastCar = null;
        const listHtml = rows.map(r => {
            const dup = seenPart[r.part];
            seenPart[r.part] = true;
            const carHdr = (multiCar && r.car !== lastCar)
                ? `<div style="font-size:0.72rem;font-weight:700;color:var(--accent-blue);margin:6px 0 2px;">${_esc(r.car || '기타')}</div>`
                : '';
            lastCar = r.car;
            // 같은 품명이 두 차종에 다 있으면 첫 번째만 체크박스로, 이후엔 안내만
            const carTag = (multiCar && !dup) ? `<span style="font-size:0.68rem;color:var(--text-muted);">(${_esc(r.car)})</span>` : '';
            if (dup) return carHdr;
            return `${carHdr}<label style="display:flex;align-items:center;gap:8px;padding:4px 2px;font-size:0.82rem;cursor:pointer;">
                        <input type="checkbox" class="jigMasterPartChk" value="${_esc(r.part)}" data-car="${_esc(r.car)}" ${selected.includes(r.part) ? 'checked' : ''} onchange="JigModule.recalcMasterOrderQty()">
                        <span>${_esc(r.part)} ${carTag}</span>
                    </label>`;
        }).join('');
        return `
            <div id="jigMasterPartPick" style="max-height:200px;overflow:auto;border:1px solid var(--border-color);border-radius:8px;padding:8px 10px;background:var(--bg-secondary);">
                ${listHtml}
            </div>
            <div style="font-size:0.72rem;color:var(--text-muted);margin-top:6px;">공용 지그는 품명을 여러 개 선택하세요. 기존 대표 품명은 유지되고, 없으면 목록에서 먼저 체크된 항목이 대표가 됩니다.${multiCar ? `<br><strong>${_esc(group.join(' / '))}</strong> 차종은 서로 공용 지그로 묶을 수 있습니다. 다른 차종 품명을 선택하면 그 차종도 이 지그가 커버합니다. (다른 차종의 A/S 품목은 목록에서 제외됩니다.)` : ''}</div>`;
    }

    function _collectMasterPartNames() {
        // 보기(읽기전용) 모드는 체크박스 대신 품명 칩으로 그려지므로 칩에서 읽는다
        const checked = (document.querySelector('.jigMasterPartChk')
            ? Array.from(document.querySelectorAll('.jigMasterPartChk:checked')).map(el => el.value)
            : Array.from(document.querySelectorAll('.jigMasterPartView')).map(el => el.getAttribute('data-part')))
            .map(v => (v || '').trim())
            .filter(Boolean);
        return [...new Set(checked)];
    }

    function onCarModelChange() {
        const car = document.getElementById('jigCarModel')?.value || '';
        const sel = document.getElementById('jigPartName');
        if (sel) sel.innerHTML = _partNameOptions(car);
    }

    function _formHtml(d = {}) {
        return `
        <div style="margin-bottom:12px;padding:8px 12px;background:rgba(99,102,241,0.07);
                    border:1px solid rgba(99,102,241,0.3);border-radius:6px;
                    font-size:0.8rem;color:var(--text-secondary);display:flex;align-items:center;gap:6px;">
            <span class="material-symbols-outlined" style="font-size:16px;color:#6366f1;">info</span>
            제품 정보의 <b style="color:#6366f1;">도장 공정</b>이 설정된 제품만 선택 가능합니다.
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div class="form-group">
                <label class="form-label">차종 <span style="color:var(--accent-red)">*</span></label>
                <select class="form-select" id="jigCarModel" onchange="JigModule.onCarModelChange()">${_carModelOptions(d.carModel || '')}</select>
            </div>
            <div class="form-group">
                <label class="form-label">제품명 <span style="color:var(--accent-red)">*</span></label>
                <select class="form-select" id="jigPartName">${_partNameOptions(d.carModel || '', d.partName || '')}</select>
            </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;">
            <div class="form-group">
                <label class="form-label">도장라인 <span style="color:var(--accent-red)">*</span></label>
                <select class="form-select" id="jigLine">
                    <option value="A라인" ${d.line === 'A라인' ? 'selected' : ''}>A라인</option>
                    <option value="B라인" ${d.line === 'B라인' ? 'selected' : ''}>B라인</option>
                </select>
            </div>
            <div class="form-group">
                <label class="form-label">JIG 번호</label>
                <input type="text" class="form-input" id="jigNo" value="${_esc(d.jigNo || '')}" placeholder="예: JIG-001">
            </div>
            <div class="form-group">
                <label class="form-label">수명 횟수 <span style="color:var(--accent-red)">*</span></label>
                <input type="number" class="form-input" id="jigMaxCount" value="${d.maxCount || ''}" placeholder="예: 10000" min="1">
            </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:12px;">
            <div class="form-group"><label class="form-label">제작처</label><input type="text" class="form-input" id="jigMaker" value="${_esc(d.maker || '')}"></div>
            <div class="form-group"><label class="form-label">재질</label><input type="text" class="form-input" id="jigMaterial" value="${_esc(d.material || '')}" placeholder="예: SUS, AL"></div>
            <div class="form-group"><label class="form-label">단가</label><input type="number" class="form-input" id="jigUnitPrice" value="${d.unitPrice || ''}" min="0"></div>
            <div class="form-group"><label class="form-label">등록일</label><input type="date" class="form-input" id="jigRegistDate" value="${d.registDate || _today()}"></div>
        </div>
        <div class="form-group"><label class="form-label">비고</label><textarea class="form-textarea" id="jigNote" rows="2">${_esc(d.note || '')}</textarea></div>`;
    }

    function _collectForm() {
        const carModel = document.getElementById('jigCarModel')?.value.trim();
        const partName = document.getElementById('jigPartName')?.value.trim();
        const maxCount = parseInt(document.getElementById('jigMaxCount')?.value || 0);
        if (!carModel) { UIUtils.toast('차종을 선택하세요.', 'warning'); return null; }
        if (!partName) { UIUtils.toast('제품명을 선택하세요.', 'warning'); return null; }
        if (!maxCount) { UIUtils.toast('수명 횟수를 입력하세요.', 'warning'); return null; }
        return {
            carModel,
            partName,
            line: document.getElementById('jigLine')?.value || 'A라인',
            jigNo: document.getElementById('jigNo')?.value.trim() || '',
            maxCount,
            maker: document.getElementById('jigMaker')?.value.trim() || '',
            material: document.getElementById('jigMaterial')?.value.trim() || '',
            unitPrice: parseInt(document.getElementById('jigUnitPrice')?.value || 0) || 0,
            registDate: document.getElementById('jigRegistDate')?.value || _today(),
            note: document.getElementById('jigNote')?.value.trim() || ''
        };
    }

    function _lineForMaster(carModel, partName) {
        const prod = _paintingProducts().find(p => p.carModel === carModel && p.partName === partName);
        const lines = _getProductPaintingLines(prod);
        return lines[0] || 'A라인';
    }

    const APPLIED_LINE_OPTIONS = ['도장-A 봉', '도장-A 행거', '도장-B'];

    /** 옛 대장의 '도장-A'는 전체 스핀들(1,092)을 쓰던 값이므로 '도장-A 봉'으로 본다 */
    function _normalizeAppliedLine(line) {
        const s = String(line || '').trim();
        if (!s) return '';
        if (s.includes('B')) return '도장-B';
        if (s.includes('행거')) return '도장-A 행거';
        if (s.includes('A')) return '도장-A 봉';
        return s;
    }

    function _normalizeAppliedLines(lines) {
        const out = [];
        (Array.isArray(lines) ? lines : []).forEach(function (l) {
            const n = _normalizeAppliedLine(l);
            if (n && out.indexOf(n) < 0) out.push(n);
        });
        return out;
    }

    /** 제품 기초정보 공정명·작업 라인과 맞출 때 쓰는 기본 라인 (봉/행거 → 도장-A) */
    function _baseProcessLine(line) {
        return String(line || '').includes('B') ? '도장-B' : '도장-A';
    }

    function _appliedLineBadges(appliedLines) {
        const lines = _normalizeAppliedLines(appliedLines);
        if (!lines.length) return '<span style="color:var(--text-muted);">-</span>';
        return lines.map(l => `<span style="background:var(--accent-blue);color:#fff;padding:1px 6px;border-radius:4px;font-size:0.7rem;margin-right:4px;white-space:nowrap;">${_esc(l)}</span>`).join('');
    }

    function _lineCycleForAppliedLine(appliedLine) {
        const line = _normalizeAppliedLine(appliedLine);
        if (line === '도장-B') return B_LINE_CYCLE;
        if (line === '도장-A 행거') return A_HANGER_CYCLE;
        return A_LINE_CYCLE;
    }

    function _formatLineValueList(items, className) {
        const rows = (items || []).filter(function (item) { return item && item.line; });
        if (!rows.length) return '<span style="color:var(--text-muted);">-</span>';
        return rows.map(function (item) {
            return '<div class="' + (className || '') + '" style="white-space:nowrap;line-height:1.45;">' +
                '<span style="font-size:0.68rem;color:var(--text-muted);margin-right:4px;">' + _esc(item.line.replace('도장-', '')) + '</span>' +
                item.html +
                '</div>';
        }).join('');
    }

    function _masterCvtInfos(jig) {
        const lines = _normalizeAppliedLines(jig && jig.appliedLines);
        const names = _jigPartNames(jig);
        const car = jig && jig.carModel;
        return lines.map(function (line) {
            let cvt = 0;
            for (let i = 0; i < names.length; i++) {
                cvt = _getProductCvtForAppliedLine(car, names[i], line);
                if (cvt) break;
            }
            return { line: line, cvt: cvt };
        });
    }

    function _normalizeMarginPct(pct) {
        if (pct === '' || pct === null || pct === undefined) return DEFAULT_PRODUCTION_MARGIN_PCT;
        const n = Number(pct);
        return Number.isFinite(n) && n >= 0 ? n : DEFAULT_PRODUCTION_MARGIN_PCT;
    }

    function _masterProductionNeedQty(cvt, appliedLine, marginPct) {
        const n = Number(cvt) || 0;
        if (n <= 0) return 0;
        const rate = 1 + _normalizeMarginPct(marginPct) / 100;
        return Math.ceil(Math.round(_lineCycleForAppliedLine(appliedLine) * n * rate * 1e6) / 1e6);
    }

    function _getMarginPctFromForm() {
        return _normalizeMarginPct(document.getElementById('jigMasterProductionMarginPct')?.value);
    }

    function _masterCvtCell(jig) {
        return _formatLineValueList(_masterCvtInfos(jig).map(function (info) {
            return { line: info.line, html: info.cvt ? _fmt(info.cvt) : '<span style="color:var(--text-muted);">-</span>' };
        }), 'jig-cvt-value');
    }

    function _masterProductionNeedCell(jig) {
        return _formatLineValueList(_masterCvtInfos(jig).map(function (info) {
            const needQty = _masterProductionNeedQty(info.cvt, info.line, jig.productionMarginPct);
            return {
                line: info.line,
                html: needQty
                    ? '<span style="font-weight:800;color:var(--accent-blue);">' + _fmt(needQty) + '</span>'
                    : '<span style="color:var(--text-muted);">-</span>'
            };
        }), 'jig-need-value');
    }

    function _photoThumbs(jig, key) {
        const photos = Array.isArray(jig[key]) ? jig[key].filter(Boolean).slice(0, 2) : [];
        if (!photos.length) return '<span style="color:var(--text-muted);">-</span>';
        return `<div style="display:flex;gap:6px;justify-content:center;">${photos.map((src, idx) => `
            <button type="button" class="btn btn-outline btn-sm" style="padding:2px;border-radius:6px;"
                onclick="JigModule.viewJigPhoto('${_js(jig.id)}','${_js(key)}',${idx})">
                <img src="${_esc(_jigPhotoSrc(src))}" alt="" style="width:42px;height:32px;object-fit:cover;border-radius:4px;display:block;">
            </button>
        `).join('')}</div>`;
    }

    const CAR_ORDER = ['GOLF7','GOLF-7','A3','A3(PA)','Q2','A3 PA','A8','XFD','J34A','T1XX','DECO','EMBLEM','C223','FORD','P702','C300','리비안'];

    function _jigCarKey(j) {
        return String((j && j.carModel) || '').trim();
    }

    function _sortedUniqueCars(jigs) {
        const cars = [...new Set((jigs || []).map(_jigCarKey).filter(Boolean))];
        cars.sort(function (a, b) {
            const ai = CAR_ORDER.indexOf(a);
            const bi = CAR_ORDER.indexOf(b);
            if (ai !== bi) return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
            return a.localeCompare(b, 'ko');
        });
        return cars;
    }

    function _carFilterBar(current, handlerName, cars, countByCar, total) {
        function btn(value, label, count) {
            const active = (current || '') === (value || '');
            return '<button type="button" class="btn btn-sm ' + (active ? 'btn-primary' : 'btn-outline') + '"' +
                ' onclick="JigModule.' + handlerName + '(\'' + _js(value) + '\')" style="white-space:nowrap;">' +
                _esc(label) + (count != null ? ' <span style="font-weight:600;opacity:.85;">' + count + '종</span>' : '') +
                '</button>';
        }
        return '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0 0 12px;padding:8px 10px;background:var(--bg-secondary);border-radius:8px;">' +
            '<span style="font-size:0.72rem;font-weight:700;color:var(--text-muted);margin-right:2px;white-space:nowrap;">차종</span>' +
            btn('', '전체', total) +
            (cars || []).map(function (car) { return btn(car, car, countByCar[car] || 0); }).join('') +
            '</div>';
    }

    function _masterCarFilterBar(cars, countByCar, total) {
        return _carFilterBar(_masterCarFilter, 'filterMasterCar', cars, countByCar, total);
    }

    /* 제품 구분(양산/개발/A·S) 배지 색상 — 안전관리 MSDS 화면과 동일 컨벤션 */
    const PROD_COLORS = { '양산': '#059669', 'A/S': '#2563eb', '개발': '#7c3aed' };

    /* itemType 정규화: '양산품'→'양산', 'A/S품'→'A/S' */
    function _normItemType(raw) {
        if (!raw) return '';
        return String(raw).replace(/품$/, '').trim();
    }

    function _isAsItemType(pt) {
        const t = _normItemType(pt).toUpperCase().replace(/\s+/g, '');
        return t === 'A/S' || t === 'AS' || t.indexOf('A/S') >= 0;
    }

    function _asShowCheckboxHtml() {
        return '<label style="display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 10px;border:1px solid var(--border-color);border-radius:8px;background:#fff;font-size:0.78rem;font-weight:700;white-space:nowrap;cursor:pointer;user-select:none;">' +
            '<input type="checkbox" id="jigShowAsItems"' + (_showAsItems ? ' checked' : '') +
            ' onchange="JigModule.toggleShowAsItems(this.checked)" style="width:15px;height:15px;accent-color:#2563eb;">' +
            'A/S 품목 보기<span id="jigShowAsCount" style="color:var(--text-muted);font-weight:500;"></span></label>';
    }

    function _refreshAsShowCount() {
        const el = document.getElementById('jigShowAsCount');
        if (!el) return;
        const itemTypeMap = _productItemTypeMap();
        const n = (Storage.getAll(STORE) || []).filter(function (j) {
            return _isAsItemType(_jigItemType(j, itemTypeMap));
        }).length;
        el.textContent = n ? ' (' + n + '건)' : '';
    }

    function toggleShowAsItems(checked) {
        _showAsItems = !!checked;
        const box = document.getElementById('jigShowAsItems');
        if (box) box.checked = _showAsItems;
        if (document.getElementById('jigBlocks')) loadAll();
        if (document.getElementById('jigMasterView')) renderJigMaster();
    }

    /* 차종+품명 → 제품 itemType 조회맵 (도장 지그는 제품을 직접 참조하지 않고 텍스트로 저장되어 있어 매칭) */
    function _productItemTypeMap() {
        const map = {};
        (Storage.getAll(DB.STORES.PRODUCTS) || []).forEach(p => {
            const key = `${p.carModel || ''}||${p.partName || ''}`;
            map[key] = _normItemType(p.itemType);
        });
        return map;
    }

    function _itemTypeBadge(pt) {
        if (!pt) return `<span style="font-size:.63rem;background:#f3f4f6;color:#9ca3af;border-radius:3px;padding:1px 5px;">미지정</span>`;
        const col = PROD_COLORS[pt] || '#9ca3af';
        return `<span style="font-size:.63rem;background:${col}22;color:${col};border-radius:3px;padding:1px 5px;font-weight:700;">${_esc(pt)}</span>`;
    }

    /* A/S는 목록·필터 결과에서 항상 하단 */
    function _itemTypeSortRank(pt) {
        return _normItemType(pt) === 'A/S' ? 1 : 0;
    }

    function _jigItemType(j, itemTypeMap) {
        // 대표 (차종||품명) 우선. 비어 있으면 병합 품명·커버 차종까지 훑어본다.
        // 양산 품목이 하나라도 있으면 그 값을 반환하고, 전부 A/S 로만 조회되면 A/S 로 본다.
        const direct = itemTypeMap[`${j.carModel || ''}||${j.partName || ''}`];
        if (direct && !_isAsItemType(direct)) return direct;
        const cars = _jigCarKeys(j);
        const names = _jigPartNames(j);
        let asFound = direct && _isAsItemType(direct) ? direct : '';
        for (let ci = 0; ci < cars.length; ci++) {
            for (let ni = 0; ni < names.length; ni++) {
                const t = itemTypeMap[cars[ci] + '||' + names[ni]];
                if (!t) continue;
                if (!_isAsItemType(t)) return t;
                asFound = asFound || t;
            }
        }
        return asFound || direct || '';
    }

    function _sortJigMasterList(jigs, itemTypeMap) {
        return jigs.slice().sort((a, b) => {
            const aAs = _itemTypeSortRank(_jigItemType(a, itemTypeMap));
            const bAs = _itemTypeSortRank(_jigItemType(b, itemTypeMap));
            if (aAs !== bAs) return aAs - bAs;
            const ai = CAR_ORDER.indexOf(a.carModel);
            const bi = CAR_ORDER.indexOf(b.carModel);
            if (ai !== bi) return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
            return (a.partName || '').localeCompare(b.partName || '', 'ko');
        });
    }

    function renderJigMaster() {
        const el = document.getElementById('jigMasterView');
        if (!el) return;
        const itemTypeMap = _productItemTypeMap();
        const visible = _collapseCoUseJigs((Storage.getAll(STORE) || []).filter(function (j) {
            return _showAsItems || !_isAsItemType(_jigItemType(j, itemTypeMap));
        }));
        const cars = _sortedUniqueCars(visible);
        const countByCar = {};
        visible.forEach(function (j) {
            const car = _jigCarKey(j);
            if (!car) return;
            countByCar[car] = (countByCar[car] || 0) + 1;
        });
        if (_masterCarFilter && cars.indexOf(_masterCarFilter) < 0) {
            cars.push(_masterCarFilter);
            if (countByCar[_masterCarFilter] == null) countByCar[_masterCarFilter] = 0;
        }
        const jigs = _sortJigMasterList(
            visible.filter(function (j) {
                return !_masterCarFilter || _jigCarKey(j) === _masterCarFilter;
            }),
            itemTypeMap
        );
        const emptyText = _masterCarFilter
            ? '선택한 차종의 도장 지그가 없습니다.'
            : '등록된 도장 지그가 없습니다.';
        let prevCar = null;
        const rows = jigs.map(function (j, idx) {
            const life = _derivedJigLife(j);
            const limitCoat = life.limitCoat;
            const manage = life.manage;
            const allParts = _masterSelectedPartNames(j);
            const displayPartName = _normalizeJigPartName(j.partName || allParts[0] || '');
            const aliases = allParts.filter(function (p) { return p !== displayPartName; });
            const car = _jigCarKey(j) || '차종 미지정';
            const isNewCar = car !== prevCar;
            prevCar = car;
            const carCell = isNewCar
                ? '<td style="white-space:nowrap;font-weight:700;color:var(--accent-blue);">' + _esc(car) + '</td>'
                : '<td style="white-space:nowrap;color:var(--text-muted);"></td>';
            return '<tr' + (isNewCar && idx > 0 ? ' style="border-top:2px solid var(--border-color);"' : '') + '>' +
                carCell +
                '<td style="white-space:nowrap;">' + _itemTypeBadge(_jigItemType(j, itemTypeMap)) + '</td>' +
                '<td style="white-space:nowrap;" title="' + _esc(allParts.join(', ')) + '">' +
                    '<span style="font-weight:600;">' + _esc(displayPartName || '-') + '</span>' +
                    (aliases.length ? '<span style="font-size:0.72rem;color:var(--text-muted);margin-left:6px;">+' + aliases.length + '</span>' : '') +
                '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' + _fmtMm(j.initialThicknessMm) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' + _fmtMm(life.film) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' + _fmtMm(j.limitThicknessMm) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;font-weight:600;">' + _fmtCountOrDash(limitCoat) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;font-weight:800;color:var(--accent-blue);">' + _fmtCountOrDash(manage) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' + (j.orderQty ? _fmt(j.orderQty) : '-') + '</td>' +
                '<td style="white-space:nowrap;">' + _appliedLineBadges(j.appliedLines) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' + _masterCvtCell(j) + '</td>' +
                '<td style="text-align:right;white-space:nowrap;">' + _masterProductionNeedCell(j) + '</td>' +
                '<td style="white-space:nowrap;">' + _esc(j.material || '-') + '</td>' +
                '<td style="white-space:nowrap;">' + _esc(j.supplier || '-') + '</td>' +
                '<td style="white-space:nowrap;">' + _esc(j.madeDate || j.registDate || '-') + '</td>' +
                '<td>' + _photoThumbs(j, 'jigPhotos') + '</td>' +
                '<td>' + _photoThumbs(j, 'productFitPhotos') + '</td>' +
                '<td>' + _photoThumbs(j, 'thicknessPointPhotos') + '</td>' +
                '<td style="white-space:nowrap;">' +
                    '<button class="btn btn-outline btn-sm" onclick="JigModule.openJigMasterModal(\'' + _js(j.id) + '\')">보기</button>' +
                '</td>' +
            '</tr>';
        }).join('');
        el.innerHTML = `
            <div class="card">
                <div class="card-body">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
                        <h4 style="margin:0;">도장 지그 대장</h4>
                        ${_isAdminUser() ? `<div style="display:flex;gap:8px;flex-wrap:wrap;">
                          <button type="button" class="btn btn-outline btn-sm" onclick="JigModule.fixUnmatchedJigPartNames()"
                            title="구분이 미지정인 지그의 품명을 제품 기본정보(쉼표·공백 차이 무시)와 매칭해 정식 품명으로 보정합니다.">
                            <span class="material-symbols-outlined" style="font-size:15px;vertical-align:middle;">rule</span> 미지정 품명 보정
                          </button>
                          <button type="button" class="btn btn-outline btn-sm" onclick="JigModule.recalcAllJigMasterLife()"
                            title="측정 포인트가 등록된 모든 차종의 지그를 소수 정밀도 유지 방식으로 다시 계산합니다.">
                            <span class="material-symbols-outlined" style="font-size:15px;vertical-align:middle;">sync</span> 전체 지그 수명 재계산
                          </button>
                        </div>` : ''}
                    </div>
                    <div style="margin-bottom:10px;padding:8px 12px;background:rgba(37,99,235,0.06);border:1px solid rgba(37,99,235,0.18);border-radius:8px;font-size:0.78rem;color:var(--text-secondary);line-height:1.45;">
                        수명 근거: <strong>제한 두께 도달 도장횟수 = JIG 제한 두께 ÷ 1회 도막형성 두께</strong>
                        · <strong>수명 관리 설정 횟수 = 도달 횟수 × 90%</strong> (내림)
                    </div>
                    ${_masterCarFilterBar(cars, countByCar, visible.length)}
                    <div class="data-table-wrapper" style="overflow-x:auto;">
                        <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">
                            <thead>
                                <tr>
                                    <th style="white-space:nowrap;">차종</th>
                                    <th style="white-space:nowrap;">구분</th>
                                    <th style="white-space:nowrap;">품명</th>
                                    <th style="text-align:right;white-space:nowrap;">초기두께<br><small style="font-weight:400;">(mm)</small></th>
                                    <th style="text-align:right;white-space:nowrap;">1회도막<br><small style="font-weight:400;">(mm)</small></th>
                                    <th style="text-align:right;white-space:nowrap;">제한두께<br><small style="font-weight:400;">(mm)</small></th>
                                    <th style="text-align:right;white-space:nowrap;">도달횟수<br><small style="font-weight:400;">(회)</small></th>
                                    <th style="text-align:right;white-space:nowrap;">관리횟수<br><small style="font-weight:400;">(회)</small></th>
                                    <th style="text-align:right;white-space:nowrap;">발주</th>
                                    <th style="white-space:nowrap;">적용라인</th>
                                    <th style="text-align:right;white-space:nowrap;">CVT</th>
                                    <th style="text-align:right;white-space:nowrap;">필요수량</th>
                                    <th style="white-space:nowrap;">재질</th>
                                    <th style="white-space:nowrap;">구매처</th>
                                    <th style="white-space:nowrap;">제작일</th>
                                    <th style="white-space:nowrap;">지그사진</th>
                                    <th style="white-space:nowrap;">결합사진</th>
                                    <th style="white-space:nowrap;">측정포인트</th>
                                    <th style="white-space:nowrap;">작업</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${jigs.length ? rows : `
                                    <tr><td colspan="19" style="text-align:center;padding:36px;color:var(--text-muted);white-space:normal;">${emptyText}</td></tr>
                                `}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>`;
        _refreshAsShowCount();
    }

    function filterMasterCar(car) {
        _masterCarFilter = String(car || '').trim();
        renderJigMaster();
    }

    function onMasterCarFilterChange() {
        filterMasterCar(document.getElementById('jigMasterCarFilter')?.value || _masterCarFilter);
    }

    /** 관리자 전용 — 전체 차종 지그를 새 정밀도 방식(도막두께 5자리 유지, 도달횟수 소수 1자리)으로
     *  일괄 재계산한다. 기존에 저장된 값은 두께를 3자리로 먼저 반올림해 나눗셈한 탓에
     *  도달·관리 횟수가 실제보다 낮게 저장돼 있었다 — 측정 포인트(thicknessPointMm)가 남아있는
     *  지그만 대상으로 필름두께부터 다시 계산해 덮어쓴다. */
    async function recalcAllJigMasterLife() {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 실행할 수 있습니다.', 'warning');
            return;
        }
        const all = Storage.getAll(STORE) || [];
        const targets = all.filter(function (j) {
            return j && Array.isArray(j.thicknessPointMm) && j.thicknessPointMm.some(function (v) { return _numMm(v) > 0; })
                && _numMm(j.limitThicknessMm) > 0;
        });
        if (!targets.length) {
            UIUtils.toast('측정 포인트가 등록된 지그가 없습니다.', 'info');
            return;
        }
        UIUtils.confirm(
            targets.length + '건의 지그를 새 계산 방식으로 다시 계산해 저장하시겠습니까?\n' +
            '(도막두께 정밀도를 살려 도달·관리 횟수를 다시 산출합니다. 수동으로 직접 입력해 둔 값도 함께 갱신됩니다.)',
            async function () {
                let updated = 0;
                for (const j of targets) {
                    const filmThicknessMm = _calcAvgFilmThickness(j.thicknessPointMm);
                    if (!filmThicknessMm) continue;
                    const calc = _calcLifeFromThickness(j.limitThicknessMm, filmThicknessMm);
                    if (!calc.limitCoatCount) continue;
                    await Storage.update(STORE, j.id, {
                        filmThicknessMm: filmThicknessMm,
                        limitCoatCount: calc.limitCoatCount,
                        maxCount: calc.manageCount
                    });
                    updated++;
                }
                UIUtils.toast(updated + '건 재계산 완료.', 'success');
                renderJigMaster();
            }
        );
    }

    /** 품명 정규화 — 쉼표/공백/대소문자 차이를 무시하고 비교하기 위한 키 */
    function _normPartKey(s) {
        return String(s || '')
            .toUpperCase()
            .replace(/,/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    /** 관리자 전용 — 구분이 "미지정"인 지그(제품 기본정보와 품명이 정확히 일치하지 않아 매칭 실패)를
     *  같은 차종의 도장 제품 기본정보와 정규화(쉼표/공백 무시) 비교해, 일치하는 제품의 정식 품명으로 보정한다. */
    async function fixUnmatchedJigPartNames() {
        if (!_isAdminUser()) {
            UIUtils.toast('관리자만 실행할 수 있습니다.', 'warning');
            return;
        }
        const itemTypeMap = _productItemTypeMap();
        const prods = _paintingProducts();
        // 차종별 정규화 품명 → 정식 품명
        const byCar = {};
        prods.forEach(function (p) {
            const car = String(p.carModel || '').trim();
            const part = String(p.partName || '').trim();
            if (!car || !part) return;
            (byCar[car] = byCar[car] || {})[_normPartKey(part)] = part;
        });

        const all = Storage.getAll(STORE) || [];
        const changes = [];
        all.forEach(function (j) {
            // 이미 제품과 매칭되는(구분이 잡히는) 지그는 건드리지 않는다
            if (_jigItemType(j, itemTypeMap)) return;
            const car = _jigCarKey(j);
            const dict = byCar[car];
            if (!dict) return;
            const fix = function (name) {
                const t = String(name || '').trim();
                if (!t) return t;
                const renamed = _normalizeJigPartName(t);
                if (renamed !== t) return renamed;
                const hit = dict[_normPartKey(t)];
                return (hit && hit !== t) ? hit : t;
            };
            const newPart = fix(j.partName);
            const oldAliases = Array.isArray(j.partAliases) ? j.partAliases : [];
            const newAliases = oldAliases.map(fix);
            const changed = newPart !== j.partName
                || newAliases.some(function (v, i) { return v !== oldAliases[i]; });
            if (changed) {
                changes.push({ id: j.id, car: car, from: j.partName, to: newPart, partAliases: newAliases });
            }
        });

        if (!changes.length) {
            UIUtils.toast('보정할 품명이 없습니다. (미지정 지그가 없거나, 제품 기본정보에서 일치하는 품명을 찾지 못했습니다.)', 'info');
            return;
        }

        UIUtils.confirm(
            changes.length + '건의 지그 품명을 제품 기본정보에 맞춰 보정합니다.\n\n'
            + changes.slice(0, 12).map(function (c) { return '· [' + (c.car || '-') + '] ' + c.from + '  →  ' + c.to; }).join('\n')
            + (changes.length > 12 ? '\n… 외 ' + (changes.length - 12) + '건' : ''),
            async function () {
                let n = 0;
                for (const c of changes) {
                    await Storage.update(STORE, c.id, { partName: c.to, partAliases: c.partAliases });
                    n++;
                }
                UIUtils.toast(n + '건 품명 보정 완료.', 'success');
                renderJigMaster();
            }
        );
    }

    function renderMasterPage(container) {
        container.innerHTML = `
        <div class="fade-in-up jig-page">
            ${renderMenu('jig-master', '도장 지그대장', '도장 지그의 기본 정보와 사진 자료를 관리합니다.')}
            <div class="page-header">
                <div class="page-actions">
                    <button class="btn btn-primary btn-sm" onclick="JigModule.openJigMasterModal()">
                        <span class="material-symbols-outlined">add</span> 지그 등록
                    </button>
                    ${_asShowCheckboxHtml()}
                </div>
            </div>
            <div id="jigMasterView"></div>
        </div>`;
        renderJigMaster();
        _healStaleJigLife().then(function (n) {
            if (n) renderJigMaster();
        }).catch(function () { /* ignore */ });
    }

    async function renderHub(container) {
        const jigs = _enrichedJigs();
        const total = jigs.length;
        const warning = jigs.filter(j => _lifePct(j) >= 80 && _lifePct(j) < 100).length;
        const exceeded = jigs.filter(j => _lifePct(j) >= 100).length;
        const normal = total - warning - exceeded;
        const aCount = jigs.filter(j => j.line === 'A라인').length;
        const bCount = jigs.filter(j => j.line === 'B라인').length;
        const disposal = await _loadConfigList(DISPOSAL_KEY);
        const repair = await _loadConfigList(REPAIR_KEY);
        const changeLogs = (Storage.getAll(LOG_STORE) || []).filter(l => _isResetWorkType(l.workType));
        const ordering = Storage.getAll(DB.STORES.JIG_ORDERING) || [];

        container.innerHTML = `
            <div class="fade-in-up jig-page">
                ${renderMenu('painting-jig', '도장지그', '도장 지그의 수명, 대장, 보관 레이아웃, 이력을 한 화면에서 관리합니다.')}
                <div class="section-card" style="padding:0;overflow:hidden;">
                    <div style="padding:22px;">
                        <div class="jig-hub-stats">
                            <div class="stat-card blue"><div class="stat-card-value">${_fmt(total)}</div><div class="stat-card-label">전체 지그</div></div>
                            <div class="stat-card green"><div class="stat-card-value">${_fmt(normal)}</div><div class="stat-card-label">정상</div></div>
                            <div class="stat-card orange"><div class="stat-card-value">${_fmt(warning)}</div><div class="stat-card-label">수명 임박</div></div>
                            <div class="stat-card red"><div class="stat-card-value">${_fmt(exceeded)}</div><div class="stat-card-label">수명 초과</div></div>
                            <div class="stat-card cyan"><div class="stat-card-value">${_fmt(aCount)}</div><div class="stat-card-label">A라인</div></div>
                            <div class="stat-card purple"><div class="stat-card-value">${_fmt(bCount)}</div><div class="stat-card-label">B라인</div></div>
                        </div>
                        <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-top:18px;">
                            ${_homeCard('수명관리', '사용 횟수 기준으로 정상, 임박, 초과 지그를 확인합니다.', 'monitor_heart', `${warning + exceeded}건 주의`, 'jig-management', 'blue')}
                            ${_homeCard('수명 기준서', '지그 수명 관리 기준을 문서 형태로 작성하고 인쇄합니다.', 'description', '기준서', 'jig-life-standard', 'cyan')}
                            ${_homeCard('도장 지그대장', '차종, 품명, 수명 횟수, 사진 등 지그 기본 정보를 등록합니다.', 'fact_check', `${total}건`, 'jig-master', 'green')}
                            ${_homeCard('지그창고 레이아웃', '지그 보관 위치를 시각적으로 배치하고 확인합니다.', 'map', '배치도', 'jig-layout', 'purple')}
                            ${_homeCard('지그 폐기 대장', '폐기된 지그의 일자, 사유, 담당자 이력을 남깁니다.', 'delete_sweep', `${disposal.length}건`, 'jig-disposal', 'red')}
                            ${_homeCard('지그 발주 관리', '지그 발주 일자, 납기일, 상태를 관리합니다.', 'shopping_cart', `${ordering.length}건`, 'jig-ordering', 'blue')}
                            ${_homeCard('조치 이력', '수명 초기화 및 교체/박리 세척 기록을 확인합니다.', 'sync_alt', `${changeLogs.length}건`, 'jig-change-history', 'orange')}
                            ${_homeCard('지그수리/개선 이력', '수리, 개선, 보완 작업 내역과 진행 상태를 관리합니다.', 'build_circle', `${repair.length}건`, 'jig-repair-history', 'red')}
                        </div>
                    </div>
                </div>
            </div>`;
    }

    async function renderLifeStandardPage(container) {
        _lifeStandardImage = await _loadLifeStandardImage();
        const canUpload = _canUploadLifeStandard();
        container.innerHTML =             `
            <div class="fade-in-up jig-page">
                ${renderMenu('jig-life-standard', '지그수명기준서', '도장 지그 수명 관리 기준서를 등록하고 인쇄합니다.')}
                <div class="page-header">
                    <div class="page-actions" style="display:flex;justify-content:flex-end;gap:6px;width:100%;">
                        <button class="btn btn-outline btn-sm" onclick="JigModule.printLifeStandardPage()"
                            style="padding:5px 10px;font-size:0.76rem;line-height:1.2;min-height:auto;">
                            <span class="material-symbols-outlined" style="font-size:15px;">print</span> 인쇄
                        </button>
                        <button class="btn btn-outline btn-sm" onclick="JigModule.focusLifeStandardPasteZone()"
                            ${canUpload ? '' : 'disabled'}
                            style="padding:5px 10px;font-size:0.76rem;line-height:1.2;min-height:auto;${canUpload ? '' : 'opacity:.5;cursor:not-allowed;'}">
                            <span class="material-symbols-outlined" style="font-size:15px;">upload_file</span> 기준서 업로드
                        </button>
                    </div>
                </div>

                <style>
                    .jig-life-standard-wrap {
                        display:inline-block;
                        width:auto;
                        max-width:100%;
                        background:linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
                        overflow:auto;
                        padding:18px 18px 24px;
                        border-radius:18px;
                        box-shadow:0 18px 42px rgba(15,23,42,0.14), 0 6px 14px rgba(15,23,42,0.10);
                    }
                    .jig-life-standard-doc {
                        width:auto;
                        color:#111827;
                        font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;
                        background:transparent;
                    }
                    @media print {
                        .page-header, .jig-page > div:first-child { display:none !important; }
                        .jig-life-standard-wrap { border:none; overflow:visible; box-shadow:none !important; padding:0; background:#fff; }
                        .jig-life-standard-doc { width:auto; }
                    }
                </style>

                <div class="section-card jig-life-standard-wrap">
                    <div id="jigLifeStandardDoc" class="jig-life-standard-doc">
                        <div id="jigLifeStandardPasteZone" tabindex="0" onpaste="JigModule.handleLifeStandardPaste(event)"
                            style="position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;" aria-hidden="true"></div>
                        ${_lifeStandardImage
                            ? `<div style="display:inline-flex;justify-content:flex-start;align-items:flex-start;width:fit-content;max-width:100%;border:1px solid #111;box-shadow:0 10px 28px rgba(15,23,42,0.18), 0 3px 8px rgba(15,23,42,0.12);">
                                <img src="${_lifeStandardImage}" alt="지그 수명 관리 기준서"
                                    style="display:block;max-width:100%;height:auto;">
                               </div>`
                            : `<div style="min-width:980px;min-height:1385px;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:1rem;">
                                등록된 기준서 이미지가 없습니다.
                               </div>`}
                    </div>
                </div>
            </div>`;
    }

    function focusLifeStandardPasteZone() {
        if (!_canUploadLifeStandard()) {
            UIUtils.toast('지그 기준서 업로드는 관리자 또는 관리 권한자만 가능합니다.', 'warning');
            return;
        }
        _ensureJigPasteListener();
        _lifeStandardPasteArmed = true;
        const zone = document.getElementById('jigLifeStandardPasteZone');
        if (zone) zone.focus();
        UIUtils.toast('기준서 업로드 영역이 선택되었습니다. Ctrl+V로 붙여넣어 주세요.', 'info');
    }

    async function handleLifeStandardPaste(event) {
        event.preventDefault();
        if (!_canUploadLifeStandard()) {
            UIUtils.toast('기준서 업로드 권한이 없습니다.', 'warning');
            return;
        }
        const items = Array.from(event.clipboardData?.items || []);
        const imageItem = items.find(item => item.type && item.type.startsWith('image/'));
        if (!imageItem) {
            UIUtils.toast('클립보드 이미지가 없습니다. 엑셀이나 화면을 복사한 뒤 다시 붙여넣어 주세요.', 'warning');
            return;
        }
        const file = imageItem.getAsFile();
        if (!file) {
            UIUtils.toast('이미지 읽기 중 오류가 발생했습니다.', 'error');
            return;
        }
        const reader = new FileReader();
        reader.onload = async () => {
            try {
                _lifeStandardImage = reader.result;
                await _saveLifeStandardImage(_lifeStandardImage);
                UIUtils.toast('기준서 이미지가 저장되었습니다.', 'success');
                const root = document.querySelector('.jig-page');
                if (root && root.parentElement) await renderLifeStandardPage(root.parentElement);
            } catch (error) {
                console.error('Failed to save jig life standard image:', error);
                UIUtils.toast('기준서 저장 중 오류가 발생했습니다.', 'error');
            }
        };
        reader.onerror = () => UIUtils.toast('클립보드 이미지를 읽을 수 없습니다.', 'error');
        reader.readAsDataURL(file);
    }

    function printLifeStandardPage() {
        const img = document.querySelector('#jigLifeStandardDoc img');
        const imageSrc = img ? String(img.getAttribute('src') || '') : String(_lifeStandardImage || '');
        if (!imageSrc) {
            UIUtils.toast('인쇄할 기준서가 없습니다. 먼저 기준서를 업로드해 주세요.', 'warning');
            return;
        }
        const win = window.open('', 'jig_life_standard_print', 'width=1200,height=900');
        if (!win) {
            UIUtils.toast('인쇄할 기준서가 없습니다. 먼저 기준서를 업로드해 주세요.', 'warning');
            return;
        }
        win.document.open();
        win.document.write(`
            <!doctype html>
            <html lang="ko">
            <head>
                <meta charset="utf-8">
                <title>지그 수명 관리 기준서</title>
                <style>
                    @page { size: A4 landscape; margin:4mm 6mm 6mm 6mm; }
                    html, body {
                        margin:0;
                        padding:0;
                        background:#fff;
                    }
                    body {
                        font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;
                        display:flex;
                        align-items:flex-start;
                        justify-content:center;
                        overflow:hidden;
                    }
                    .print-sheet {
                        width:285mm;
                        height:198mm;
                        display:flex;
                        align-items:flex-start;
                        justify-content:center;
                        overflow:hidden;
                        margin:0 auto;
                        padding-top:1mm;
                    }
                    img {
                        display:block;
                        width:auto;
                        height:auto;
                        max-width:285mm;
                        max-height:197mm;
                        object-fit:contain;
                        break-inside:avoid;
                        page-break-inside:avoid;
                    }
                    * {
                        box-sizing:border-box;
                        break-inside:avoid;
                        page-break-inside:avoid;
                    }
                </style>
            </head>
            <body>
                <div class="print-sheet">
                    <img src="${imageSrc}" alt="지그 수명 관리 기준서">
                </div>
            </body>
            </html>
        `);
        win.document.close();
        win.focus();
        win.print();
    }

    function onMasterCarModelChange() {
        const car = document.getElementById('jigMasterCarModel')?.value || '';
        const wrap = document.getElementById('jigMasterPartField');
        if (!wrap) return;
        const keep = _collectMasterPartNames();
        wrap.innerHTML = _masterPartNamesFieldHtml(car, keep, false);
        recalcMasterOrderQty();
    }

    function _getProductCvtForAppliedLine(carModel, partName, appliedLine) {
        const prod = (Storage.getAll(DB.STORES.PRODUCTS) || []).find(function (p) {
            return p.carModel === carModel && p.partName === partName;
        });
        if (!prod) return 0;
        if (appliedLine) {
            const baseLine = _baseProcessLine(appliedLine);
            for (let i = 1; i <= 4; i++) {
                if ((prod['process' + i] || '') === baseLine) {
                    const v = Number(prod['cvt' + i]) || 0;
                    if (v) return v;
                }
            }
        }
        for (let i = 1; i <= 4; i++) {
            if (String(prod['process' + i] || '').includes('도장')) {
                const v = Number(prod['cvt' + i]) || 0;
                if (v) return v;
            }
        }
        return Number(prod.cvt1) || 0;
    }

    function _isIntegratedJigChecked() {
        return !!document.getElementById('jigMasterIntegratedJig')?.checked;
    }

    function _getIntegratedJigCvt() {
        if (!_isIntegratedJigChecked()) return 0;
        return Number(document.getElementById('jigMasterIntegratedJigCvt')?.value) || 0;
    }

    function _syncIntegratedJigCvtField() {
        const wrap = document.getElementById('jigMasterIntegratedJigCvtWrap');
        if (!wrap) return;
        wrap.style.display = _isIntegratedJigChecked() ? '' : 'none';
    }

    function onIntegratedJigToggle() {
        _syncIntegratedJigCvtField();
        recalcMasterOrderQty();
    }

    function _calcLineOrderQty(carModel, partName, appliedLine, spindle, integrated, integratedCvt) {
        const masterCvt = _getProductCvtForAppliedLine(carModel, partName, appliedLine);
        if (!masterCvt && !integrated) {
            return { orderQty: 0, needQty: 0, productionNeedQty: 0, cvt: 0, masterCvt: 0, hint: appliedLine + ' CVT 없음' };
        }
        if (integrated) {
            const manualCvt = Number(integratedCvt) || 0;
            if (!manualCvt) {
                return { orderQty: 0, needQty: 0, productionNeedQty: _masterProductionNeedQty(masterCvt, appliedLine, _getMarginPctFromForm()), cvt: 0, masterCvt: masterCvt, hint: appliedLine + ' 일체형 CVT 입력 필요' };
            }
            const needQty = spindle * manualCvt;
            const orderQty = Math.max(1, Math.ceil(needQty * LINE_ORDER_RATE));
            const productionNeedQty = _masterProductionNeedQty(masterCvt || manualCvt, appliedLine, _getMarginPctFromForm());
            const cvtLabel = masterCvt > 0 && masterCvt !== manualCvt
                ? ('CVT ' + masterCvt + '→' + manualCvt + '(일체형)')
                : ('CVT ' + manualCvt + '(일체형)');
            return {
                orderQty: orderQty,
                needQty: needQty,
                productionNeedQty: productionNeedQty,
                cvt: manualCvt,
                masterCvt: masterCvt,
                hint: spindle.toLocaleString('ko-KR') + ' × ' + cvtLabel + ' = 발주기준 ' + needQty.toLocaleString('ko-KR') + ' EA × 101% → ' + orderQty.toLocaleString('ko-KR') + ' EA'
            };
        }
        const calcCvt = masterCvt;
        const needQty = spindle * calcCvt;
        const orderQty = Math.max(1, Math.ceil(needQty * LINE_ORDER_RATE));
        const productionNeedQty = _masterProductionNeedQty(calcCvt, appliedLine, _getMarginPctFromForm());
        return {
            orderQty: orderQty,
            needQty: needQty,
            productionNeedQty: productionNeedQty,
            cvt: calcCvt,
            masterCvt: masterCvt,
            hint: spindle.toLocaleString('ko-KR') + ' × CVT ' + calcCvt + ' = 발주기준 ' + needQty.toLocaleString('ko-KR') + ' EA × 101% → ' + orderQty.toLocaleString('ko-KR') + ' EA'
        };
    }

    function _getAppliedPaintLines() {
        return Array.from(document.querySelectorAll('.jigMasterAppliedLine:checked'))
            .map(function (el) { return _normalizeAppliedLine(el.value); })
            .filter(function (line) { return APPLIED_LINE_OPTIONS.indexOf(line) >= 0; });
    }

    function _setMasterNeedDisplays(items) {
        const cvtEl = document.getElementById('jigMasterCvtDisplay');
        const needEl = document.getElementById('jigMasterProductionNeedQty');
        const rows = (items || []).filter(function (item) { return item && item.line; });
        if (cvtEl) {
            cvtEl.innerHTML = rows.length
                ? _formatLineValueList(rows.map(function (item) {
                    return { line: item.line, html: item.cvt ? _fmt(item.cvt) : '<span style="color:var(--text-muted);">-</span>' };
                }))
                : '<span style="color:var(--text-muted);">도장-A/B 선택 시 표시</span>';
        }
        if (needEl) {
            needEl.innerHTML = rows.length
                ? _formatLineValueList(rows.map(function (item) {
                    return {
                        line: item.line,
                        html: item.productionNeedQty
                            ? '<span style="font-weight:800;color:var(--accent-blue);">' + _fmt(item.productionNeedQty) + '</span>'
                            : '<span style="color:var(--text-muted);">-</span>'
                    };
                }))
                : '<span style="color:var(--text-muted);">-</span>';
        }
    }

    function recalcMasterOrderQty() {
        const qtyEl = document.getElementById('jigMasterOrderQty');
        const hintEl = document.getElementById('jigMasterOrderQtyHint');
        if (!qtyEl) return;
        const autoLines = _getAppliedPaintLines();
        if (!autoLines.length) {
            qtyEl.readOnly = false;
            qtyEl.style.background = '';
            _setMasterNeedDisplays([]);
            if (hintEl) hintEl.textContent = '도장-A/B 선택 시 자동 계산됩니다.';
            return;
        }
        const carModel = document.getElementById('jigMasterCarModel')?.value || '';
        const partName = (_collectMasterPartNames()[0] || '');
        if (!carModel || !partName) {
            qtyEl.value = '';
            qtyEl.readOnly = true;
            qtyEl.style.background = 'var(--bg-secondary)';
            _setMasterNeedDisplays([]);
            if (hintEl) hintEl.textContent = '차종·품명 선택 후 발주 수량이 자동 계산됩니다.';
            return;
        }
        const hints = [];
        const displayRows = [];
        let totalOrder = 0;
        const integrated = _isIntegratedJigChecked();
        const integratedCvt = _getIntegratedJigCvt();
        _syncIntegratedJigCvtField();
        APPLIED_LINE_OPTIONS.forEach(function (line) {
            if (autoLines.indexOf(line) < 0) return;
            const calc = _calcLineOrderQty(carModel, partName, line, _lineCycleForAppliedLine(line), integrated, integratedCvt);
            if (calc.orderQty > 0) totalOrder += calc.orderQty;
            displayRows.push({ line: line, cvt: calc.masterCvt, productionNeedQty: calc.productionNeedQty });
            hints.push(line + ': ' + calc.hint);
        });
        _setMasterNeedDisplays(displayRows);
        qtyEl.value = totalOrder > 0 ? totalOrder : '';
        qtyEl.readOnly = true;
        qtyEl.style.background = 'var(--bg-secondary)';
        if (hintEl) {
            hintEl.textContent = hints.length > 1
                ? ('합계 ' + totalOrder.toLocaleString('ko-KR') + ' EA · ' + hints.join(' / '))
                : (hints[0] || '발주 수량을 계산할 수 없습니다.');
        }
    }

    // 지그 대장 사진: 신규 저장분은 NAS 상대경로, 과거 저장분은 data: base64가 섞여 있을 수 있음
    function _jigPhotoSrc(src) {
        if (!src) return '';
        if (src.startsWith('data:') || src.startsWith('http')) return src;
        return (typeof ApiClient !== 'undefined' && ApiClient.photoUrl) ? ApiClient.photoUrl(src) : src;
    }

    const JIG_PHOTO_UPLOAD_OPTS = { maxSize: 4096, quality: 0.98 };
    const MASTER_PHOTO_VIEW_PX = 600;
    const MASTER_PHOTO_VIEW_IMG_STYLE = 'display:block;margin:0 auto;width:' + MASTER_PHOTO_VIEW_PX + 'px;height:' + MASTER_PHOTO_VIEW_PX + 'px;max-width:100%;object-fit:contain;border-radius:8px;box-shadow:0 4px 24px rgba(0,0,0,.12);background:#fff;border:1px solid var(--border-color);';
    const JIG_PHOTO_VIEW_IMG_STYLE = 'display:block;margin:0 auto;width:auto;height:auto;max-width:min(96vw,100%);max-height:85vh;object-fit:contain;border-radius:8px;box-shadow:0 4px 24px rgba(0,0,0,.12);background:#fff;border:1px solid var(--border-color);';
    const MASTER_PHOTO_THUMB_W = 172; // 143px + 20%
    const MASTER_PHOTO_THUMB_H = 113; // 94px + 20%
    const MASTER_PHOTO_THUMB_CSS = 'width:100%;max-width:' + MASTER_PHOTO_THUMB_W + 'px;height:' + MASTER_PHOTO_THUMB_H + 'px;object-fit:contain;background:#fff;border:1px solid var(--border-color);border-radius:6px;cursor:zoom-in;display:block;margin:0 auto;';
    const MASTER_PHOTO_EMPTY_CSS = 'width:100%;max-width:' + MASTER_PHOTO_THUMB_W + 'px;height:' + MASTER_PHOTO_THUMB_H + 'px;display:flex;align-items:center;justify-content:center;color:var(--text-muted);border:1px dashed var(--border-color);border-radius:6px;font-size:0.68rem;text-align:center;margin:0 auto;padding:4px;';

    function _masterPhotoThumbHtml(photoSrc, targetId, emptyLabel) {
        const url = _jigPhotoSrc(photoSrc);
        if (!photoSrc) {
            return '<div id="' + targetId + 'Preview" style="' + MASTER_PHOTO_EMPTY_CSS + '">' + (emptyLabel || '사진 없음') + '</div>';
        }
        return '<img id="' + targetId + 'Preview" src="' + _esc(url) + '" alt="" style="' + MASTER_PHOTO_THUMB_CSS + '" title="클릭하여 새 창에서 보기"' +
            ' onclick="JigModule.viewJigMasterPhoto(\'' + _js(url) + '\')">';
    }

    function _bindMasterPhotoPreview(preview, src) {
        if (!preview) return;
        const url = _jigPhotoSrc(src);
        if (preview.tagName === 'IMG') {
            if (!src) {
                const empty = document.createElement('div');
                empty.id = preview.id;
                empty.style.cssText = MASTER_PHOTO_EMPTY_CSS;
                empty.textContent = '사진 없음';
                preview.replaceWith(empty);
                return;
            }
            preview.src = url;
            preview.style.cssText = MASTER_PHOTO_THUMB_CSS;
            preview.title = '클릭하여 새 창에서 보기';
            preview.onclick = function () { viewJigMasterPhoto(url); };
            preview.style.display = 'block';
            return;
        }
        if (src) {
            const img = document.createElement('img');
            img.id = preview.id;
            img.alt = '';
            img.src = url;
            img.style.cssText = MASTER_PHOTO_THUMB_CSS;
            img.title = '클릭하여 새 창에서 보기';
            img.onclick = function () { viewJigMasterPhoto(url); };
            preview.replaceWith(img);
        } else {
            preview.style.cssText = MASTER_PHOTO_EMPTY_CSS;
            preview.textContent = preview.textContent || '사진 없음';
            preview.style.display = 'flex';
        }
    }

    function _masterPhotoBox(targetId, title, src) {
        return `
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:8px;background:var(--bg-secondary);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;">
                    <strong style="font-size:0.78rem;">${title}</strong>
                    <div style="display:flex;gap:4px;flex-wrap:wrap;">
                        <label class="btn btn-sm btn-outline" style="cursor:pointer;font-size:0.72rem;padding:2px 8px;">
                            파일
                            <input type="file" accept="image/*" style="display:none;" onchange="JigModule.readJigMasterPhoto(this, '${targetId}')">
                        </label>
                        <button type="button" class="btn btn-sm btn-outline" style="font-size:0.72rem;padding:2px 8px;" onclick="JigModule.pasteJigMasterPhoto('${targetId}')">붙여넣기</button>
                        <button type="button" class="btn btn-sm btn-danger" style="font-size:0.72rem;padding:2px 8px;" onclick="JigModule.clearJigMasterPhoto('${targetId}')">삭제</button>
                    </div>
                </div>
                <input type="hidden" id="${targetId}Data" value="${_esc(src || '')}">
                ${_masterPhotoThumbHtml(src, targetId)}
                <div style="font-size:0.66rem;color:var(--text-muted);margin-top:4px;text-align:center;">썸네일 클릭 시 확대</div>
            </div>`;
    }

    function _masterPhotoViewBox(title, src) {
        return `
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:8px;background:var(--bg-secondary);text-align:center;">
                <strong style="font-size:0.78rem;display:block;margin-bottom:6px;">${title}</strong>
                ${_masterPhotoThumbHtml(src, 'view_' + title.replace(/\s+/g, '_'), '사진 없음')}
            </div>`;
    }

    function _thicknessMeasurePointCard(index, mm, photoSrc, readOnly, withPhoto) {
        const stage = index % THICKNESS_STAGE_COUNT;
        const meta = THICKNESS_STAGE_META[stage] || { label: '측정', desc: '' };
        const targetId = 'thicknessPointPhoto' + index;
        const roAttr = readOnly ? ' disabled' : '';
        const photoControls = (withPhoto && !readOnly) ? `
            <div style="display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0;">
                <label class="btn btn-sm btn-outline" style="cursor:pointer;">
                    파일 선택
                    <input type="file" accept="image/*" style="display:none;" onchange="JigModule.readJigMasterPhoto(this, '${targetId}')">
                </label>
                <button type="button" class="btn btn-sm btn-outline" onclick="JigModule.pasteJigMasterPhoto('${targetId}')">붙여넣기</button>
                <button type="button" class="btn btn-sm btn-danger" onclick="JigModule.clearJigMasterPhoto('${targetId}')">삭제</button>
            </div>` : '';
        const photoBlock = withPhoto
            ? (_masterPhotoThumbHtml(photoSrc, targetId, '측정 위치 사진') +
                (readOnly
                    ? '<div style="font-size:0.66rem;color:var(--text-muted);margin-top:4px;text-align:center;">썸네일 클릭 시 확대</div>'
                    : '<div style="font-size:0.66rem;color:var(--text-muted);margin-top:4px;text-align:center;">썸네일 클릭 시 확대 · Ctrl+V 붙여넣기</div>'))
            : '';
        const photoHidden = withPhoto
            ? `<input type="hidden" id="${targetId}Data" value="${_esc(photoSrc || '')}">`
            : '';
        return `
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:8px;background:var(--bg-secondary);">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:6px;margin-bottom:6px;">
                    <div style="min-width:0;">
                        <strong style="font-size:0.8rem;display:block;">${meta.label}</strong>
                        <span style="font-size:0.68rem;color:var(--text-muted);">${meta.desc}</span>
                    </div>
                    ${photoControls}
                </div>
                <div class="form-group" style="margin:0 0 ${withPhoto ? '6px' : '0'};">
                    <label class="form-label" style="font-size:0.78rem;">측정 두께 (mm) <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="thicknessPointMm${index}" value="${mm || ''}" min="0" step="0.001" placeholder="예: 16.520"${roAttr}
                        oninput="JigModule.recalcMasterLifeFromThickness()">
                </div>
                ${photoHidden}
                ${photoBlock}
            </div>`;
    }

    function _thicknessMeasurePointCards(d, readOnly) {
        const thicknessPhotos = Array.isArray(d.thicknessPointPhotos) ? d.thicknessPointPhotos : [];
        const pointMms = Array.from({ length: THICKNESS_MM_COUNT }, function (_, i) {
            return _getThicknessPointMm(d, i);
        });
        return Array.from({ length: THICKNESS_JIG_COUNT }, function (_, jigIndex) {
            const withPhoto = jigIndex === 0;
            const cards = Array.from({ length: THICKNESS_STAGE_COUNT }, function (__, stage) {
                const index = jigIndex * THICKNESS_STAGE_COUNT + stage;
                return _thicknessMeasurePointCard(
                    index,
                    _getThicknessPointMm(d, index),
                    withPhoto ? (thicknessPhotos[stage] || '') : '',
                    readOnly,
                    withPhoto
                );
            }).join('');
            const avgCard = _jigAvgIncreaseCard(jigIndex, _calcOneJigFilm(_jigThicknessSlice(pointMms, jigIndex)));
            return '<div style="margin-bottom:' + (jigIndex < THICKNESS_JIG_COUNT - 1 ? '12px' : '0') + ';">' +
                '<div style="font-size:0.8rem;font-weight:800;color:var(--text-primary);margin-bottom:6px;">지그 ' + (jigIndex + 1) +
                '<span style="font-weight:500;color:var(--text-muted);font-size:0.72rem;margin-left:8px;">' +
                (withPhoto ? '측정값 + 사진 등록' : '측정값만 입력') +
                '</span></div>' +
                '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) minmax(168px,0.72fr);gap:12px;align-items:stretch;">' +
                cards + avgCard +
                '</div></div>';
        }).join('');
    }

    function _masterFormHtml(d = {}, opts = {}) {
        const readOnly = !!opts.readOnly;
        const roAttr = readOnly ? ' disabled' : '';
        const jigPhotos = Array.isArray(d.jigPhotos) ? d.jigPhotos : [];
        const fitPhotos = Array.isArray(d.productFitPhotos) ? d.productFitPhotos : [];
        const pointMms = Array.from({ length: THICKNESS_MM_COUNT }, function (_, i) {
            return _getThicknessPointMm(d, i);
        });
        const filmDetail = _calcFilmThicknessDetail(pointMms);
        // 입력칸 표시는 3자리로 반올림(계산엔 filmDetail.avg의 더 높은 정밀도를 그대로 쓴다)
        const displayFilmMm = filmDetail.avg > 0 ? _fmtMm(filmDetail.avg) : (d.filmThicknessMm || '');
        const infoText = readOnly
            ? '등록된 지그 정보를 확인합니다. 수정이 필요하면 하단의 수정 버튼을 누르세요.'
            : '도장 공정에 연결된 제품만 선택할 수 있으며, 대장 수정 시 기존 사진도 함께 유지됩니다.';
        return `
            <div style="max-height:min(72vh,820px);overflow-y:auto;padding-right:4px;">
            <div style="margin-bottom:12px;padding:8px 12px;background:rgba(99,102,241,0.07);
                        border:1px solid rgba(99,102,241,0.3);border-radius:6px;
                        font-size:0.8rem;color:var(--text-secondary);display:flex;align-items:center;gap:6px;">
                <span class="material-symbols-outlined" style="font-size:16px;color:#6366f1;">info</span>
                ${infoText}
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group">
                    <label class="form-label">차종 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="jigMasterCarModel" onchange="JigModule.onMasterCarModelChange()"${roAttr}>${_carModelOptions(d.carModel || '')}</select>
                </div>
                <div class="form-group">
                    <label class="form-label">수명 관리 설정 횟수 (회) <span style="color:var(--accent-red)">*</span></label>
                    <input type="number" class="form-input" id="jigMasterMaxCount" value="${d.maxCount || ''}" min="1" placeholder="자동계산(90%)"${roAttr}>
                    <div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">도달 횟수의 90% (두께 입력 시 자동)</div>
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">품명 <span style="color:var(--accent-red)">*</span>${(_masterSelectedPartNames(d).length > 1 || (Array.isArray(d.carAliases) && d.carAliases.length)) ? ' <span style="font-size:0.72rem;color:var(--accent-blue);font-weight:600;">(공용' + ((Array.isArray(d.carAliases) && d.carAliases.length) ? ' · ' + _esc([d.carModel].concat(d.carAliases).filter(Boolean).join('/')) : '') + ')</span>' : ''}</label>
                <div id="jigMasterPartField">${_masterPartNamesFieldHtml(d.carModel || '', _masterSelectedPartNames(d), readOnly)}</div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;">
                <div class="form-group">
                    <label class="form-label">발주 수량 (EA)</label>
                    <input type="number" class="form-input" id="jigMasterOrderQty" value="${d.orderQty || ''}" min="0" placeholder="도장-A 자동"${roAttr}>
                    <div id="jigMasterOrderQtyHint" style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">
                        도장-A 봉: 1,092 × CVT · 도장-A 행거: 364 × CVT · 도장-B: 175 × CVT → 필요 수량 × 101% = 발주 수량
                    </div>
                    <label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-size:0.8rem;cursor:${readOnly ? 'default' : 'pointer'};">
                        <input type="checkbox" id="jigMasterIntegratedJig" ${d.integratedJig ? 'checked' : ''}${roAttr}
                            onchange="JigModule.onIntegratedJigToggle()">
                        <span><strong>CVT 일체형 지그</strong> <span style="color:var(--text-muted);font-weight:400;">(6거치 일체 지그 등 — CVT 직접 입력)</span></span>
                    </label>
                    ${readOnly && d.integratedJig
                        ? `<div style="font-size:0.78rem;margin-top:6px;color:var(--text-secondary);">일체형 CVT: <strong>${d.integratedJigCvt || 1}</strong></div>`
                        : `<div id="jigMasterIntegratedJigCvtWrap" style="display:${d.integratedJig ? '' : 'none'};margin-top:6px;">
                            <label class="form-label" style="font-size:0.78rem;margin-bottom:4px;">일체형 CVT <span style="color:var(--accent-red)">*</span></label>
                            <input type="number" class="form-input" id="jigMasterIntegratedJigCvt" value="${d.integratedJigCvt || (d.integratedJig ? 1 : '')}" min="1" step="1" placeholder="예: 6"${roAttr}
                                oninput="JigModule.recalcMasterOrderQty()">
                        </div>`}
                </div>
                <div class="form-group" style="grid-column:span 2;">
                    <label class="form-label">적용 라인</label>
                    <div style="display:flex;gap:14px;align-items:center;height:38px;">
                        ${APPLIED_LINE_OPTIONS.map(line => `
                            <label style="display:flex;align-items:center;gap:5px;font-size:0.85rem;cursor:${readOnly ? 'default' : 'pointer'};">
                                <input type="radio" name="jigMasterAppliedLine" class="jigMasterAppliedLine" value="${_esc(line)}" ${_normalizeAppliedLines(d.appliedLines).includes(line) ? 'checked' : ''}${roAttr}
                                    onchange="JigModule.recalcMasterOrderQty()">
                                ${_esc(line)}
                            </label>
                        `).join('')}
                    </div>
                    <div style="display:grid;grid-template-columns:120px 110px 160px;gap:8px;margin-top:6px;align-items:stretch;">
                        <div style="border:1px solid var(--border-color);border-radius:8px;padding:7px 9px;background:var(--bg-secondary);">
                            <div style="font-size:0.68rem;color:var(--text-muted);font-weight:700;margin-bottom:2px;">CVT</div>
                            <div id="jigMasterCvtDisplay" style="font-size:0.86rem;text-align:right;font-weight:700;">-</div>
                        </div>
                        <div style="border:1px solid var(--border-color);border-radius:8px;padding:7px 9px;background:var(--bg-secondary);">
                            <div style="font-size:0.68rem;color:var(--text-muted);font-weight:700;margin-bottom:2px;white-space:nowrap;">여유분 (%)</div>
                            <input type="number" id="jigMasterProductionMarginPct" value="${_normalizeMarginPct(d.productionMarginPct)}" min="0" step="0.1"${roAttr}
                                oninput="JigModule.recalcMasterOrderQty()"
                                style="width:100%;border:none;background:transparent;font-size:0.86rem;text-align:right;font-weight:700;padding:0;outline:none;">
                        </div>
                        <div style="border:1px solid var(--border-color);border-radius:8px;padding:7px 9px;background:var(--bg-secondary);">
                            <div style="font-size:0.68rem;color:var(--text-muted);font-weight:700;margin-bottom:2px;">생산 필요수량</div>
                            <div id="jigMasterProductionNeedQty" style="font-size:0.86rem;text-align:right;font-weight:800;color:var(--accent-blue);">-</div>
                        </div>
                    </div>
                    <div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">제품 기초정보 CVT 기준 · A 봉 1,092 / A 행거 364 / B 175 × CVT × (100% + 여유분)</div>
                </div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:4px;">
                ${readOnly
                    ? [
                        _masterPhotoViewBox('지그 사진 1', jigPhotos[0] || ''),
                        _masterPhotoViewBox('지그 사진 2', jigPhotos[1] || ''),
                        _masterPhotoViewBox('제품 결합 사진 1', fitPhotos[0] || ''),
                        _masterPhotoViewBox('제품 결합 사진 2', fitPhotos[1] || '')
                    ].join('')
                    : [
                        _masterPhotoBox('jigPhoto0', '지그 사진 1', jigPhotos[0] || ''),
                        _masterPhotoBox('jigPhoto1', '지그 사진 2', jigPhotos[1] || ''),
                        _masterPhotoBox('productFitPhoto0', '제품 결합 사진 1', fitPhotos[0] || ''),
                        _masterPhotoBox('productFitPhoto1', '제품 결합 사진 2', fitPhotos[1] || '')
                    ].join('')}
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;">
                <div class="form-group">
                    <label class="form-label">재질</label>
                    <input type="text" class="form-input" id="jigMasterMaterial" value="${_esc(d.material || '')}" placeholder="예: SUS, AL"${roAttr}>
                </div>
                <div class="form-group">
                    <label class="form-label">구매처</label>
                    <input type="text" class="form-input" id="jigMasterSupplier" value="${_esc(d.supplier || '')}" placeholder="구매처 입력"${roAttr}>
                </div>
                <div class="form-group">
                    <label class="form-label">제작일</label>
                    <input type="date" class="form-input" id="jigMasterMadeDate" value="${d.madeDate || d.registDate || _today()}"${roAttr}>
                </div>
            </div>
            <div style="margin:4px 0 10px;padding:10px 12px;border:1px solid rgba(37,99,235,0.2);border-radius:8px;background:rgba(37,99,235,0.04);">
                <div style="font-size:0.8rem;font-weight:700;color:var(--accent-blue);margin-bottom:4px;">수명 근거 (두께)</div>
                <div style="font-size:0.72rem;color:var(--text-muted);margin-bottom:10px;">지그 1·2·3 각각 초기·1회 도장·2회 도장 두께를 입력합니다. 사진은 지그 1만 등록하고, 1회 평균 도막두께는 입력된 지그 평균으로 계산합니다.</div>
                <div style="margin-bottom:12px;">
                    ${_thicknessMeasurePointCards(d, readOnly)}
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label">1회 평균 도막두께 (mm) <span style="color:var(--accent-red)">*</span></label>
                        <input type="number" class="form-input" id="jigMasterFilmThickness" value="${displayFilmMm || ''}" min="0" step="0.001" readonly
                            style="background:var(--bg-secondary);font-weight:700;">
                        <div id="jigMasterFilmHint" style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">${filmDetail.text}</div>
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label">JIG 제한 두께 (mm) <span style="color:var(--accent-red)">*</span></label>
                        <input type="number" class="form-input" id="jigMasterLimitThickness" value="${d.limitThicknessMm || ''}" min="0" step="0.001" placeholder="예: 5.000"${roAttr}
                            oninput="JigModule.recalcMasterLifeFromThickness()">
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label">제한 두께 도달 도장횟수 (회)</label>
                        <input type="number" class="form-input" id="jigMasterLimitCoatCount" value="${d.limitCoatCount || ''}" min="0" readonly
                            style="background:var(--bg-secondary);font-weight:700;">
                        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">제한 두께 ÷ 1회 평균 도막두께</div>
                    </div>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:10px;">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label">계산된 관리 횟수 (90%)</label>
                        <div id="jigMasterManageCountHint" style="padding:9px 12px;font-weight:800;color:var(--accent-blue);">
                            ${d.maxCount ? _fmt(d.maxCount) + ' 회' : '—'}
                        </div>
                    </div>
                </div>
            </div>
            </div>`;
    }

    function recalcMasterLifeFromThickness() {
        const points = _readThicknessPointsFromForm();
        const filmDetail = _calcFilmThicknessDetail(points);
        const film = filmDetail.avg > 0 ? filmDetail.avg : 0;
        const limit = document.getElementById('jigMasterLimitThickness')?.value;
        const calc = _calcLifeFromThickness(limit, film);
        const filmEl = document.getElementById('jigMasterFilmThickness');
        const filmHintEl = document.getElementById('jigMasterFilmHint');
        const limitEl = document.getElementById('jigMasterLimitCoatCount');
        const maxEl = document.getElementById('jigMasterMaxCount');
        const hintEl = document.getElementById('jigMasterManageCountHint');
        if (filmEl) filmEl.value = film > 0 ? _fmtMm(film) : '';
        if (filmHintEl) filmHintEl.textContent = filmDetail.text;
        if (limitEl) limitEl.value = calc.limitCoatCount > 0 ? calc.limitCoatCount : '';
        if (maxEl && calc.manageCount > 0) {
            maxEl.value = calc.manageCount;
        }
        if (hintEl) {
            hintEl.textContent = calc.manageCount > 0
                ? (_fmt(calc.manageCount) + ' 회 (도달 ' + _fmt(calc.limitCoatCount) + ' × 90%)')
                : '—';
        }
        _updateJigAvgIncreaseDisplays(points);
    }

    function _collectMasterForm(id) {
        const carModel = document.getElementById('jigMasterCarModel')?.value.trim();
        const partNames = _collectMasterPartNames();
        const prev = id ? (Storage.getById(STORE, id) || {}) : {};
        // 대표 품명: 기존 partName이 선택에 남아 있으면 유지, 아니면 첫 선택
        let partName = partNames.includes(prev.partName) ? prev.partName : (partNames[0] || '');
        const partAliases = partNames;
        // A3 / A3 PA 공용: 체크된 품명이 속한 다른 차종을 carAliases 로 저장 → 그 차종 실적도 이 지그가 집계
        const _grp = _carAliasGroup(carModel);
        const _checkedCars = [...new Set(
            Array.from(document.querySelectorAll('.jigMasterPartChk:checked'))
                .map(el => (el.getAttribute('data-car') || '').trim())
                .filter(Boolean)
        )];
        const carAliases = _grp.length > 1
            ? _checkedCars.filter(c => c && c !== carModel && _grp.indexOf(c) >= 0)
            : [];
        const thicknessPointMm = _readThicknessPointsFromForm().map(function (v) { return _numMm(v) || 0; });
        const initialThicknessMm = thicknessPointMm[0] || 0;
        const filmThicknessMm = _calcAvgFilmThickness(thicknessPointMm)
            || _numMm(document.getElementById('jigMasterFilmThickness')?.value)
            || _numMm(prev.filmThicknessMm);
        const limitThicknessMm = _numMm(document.getElementById('jigMasterLimitThickness')?.value);
        const calc = _calcLifeFromThickness(limitThicknessMm, filmThicknessMm);
        let limitCoatCount = parseInt(document.getElementById('jigMasterLimitCoatCount')?.value || 0, 10) || 0;
        let maxCount = parseInt(document.getElementById('jigMasterMaxCount')?.value || 0, 10) || 0;
        if (calc.limitCoatCount > 0) limitCoatCount = calc.limitCoatCount;
        if (calc.manageCount > 0) maxCount = calc.manageCount;
        if (!carModel) { UIUtils.toast('차종을 선택하세요.', 'warning'); return null; }
        if (!partNames.length) { UIUtils.toast('품명을 1개 이상 선택하세요.', 'warning'); return null; }
        if (!filmThicknessMm || !limitThicknessMm) {
            // 기존 대장(두께 미입력)은 수명 횟수만으로 저장 허용
            if (!maxCount) {
                UIUtils.toast('지그별 초기·1회·2회 도장 두께와 JIG 제한 두께를 입력하거나, 수명 관리 설정 횟수를 직접 입력하세요.', 'warning');
                return null;
            }
        } else if (!maxCount) {
            UIUtils.toast('수명 관리 설정 횟수를 입력하세요.', 'warning');
            return null;
        }
        const madeDate = document.getElementById('jigMasterMadeDate')?.value || _today();
        const appliedLines = Array.from(document.querySelectorAll('.jigMasterAppliedLine:checked')).map(el => el.value);
        return {
            ...prev,
            carModel,
            partName,
            partAliases,
            carAliases,
            merged: partAliases.length > 1 || carAliases.length > 0,
            // 적용 라인을 고르면 대표 라인(A/B라인)도 따라 바꾼다 — 실적 매칭·화면 표시가 이 값을 쓴다.
            line: (appliedLines.length && _normalizeLine(_baseProcessLine(appliedLines[0])))
                || prev.line || _lineForMaster(carModel, partName),
            initialThicknessMm: initialThicknessMm || 0,
            thicknessPointMm: thicknessPointMm,
            filmThicknessMm,
            limitThicknessMm,
            limitCoatCount,
            maxCount,
            orderQty: parseInt(document.getElementById('jigMasterOrderQty')?.value || 0) || 0,
            integratedJig: !!document.getElementById('jigMasterIntegratedJig')?.checked,
            integratedJigCvt: _getIntegratedJigCvt() || null,
            productionMarginPct: _getMarginPctFromForm(),
            appliedLines,
            material: document.getElementById('jigMasterMaterial')?.value.trim() || '',
            supplier: document.getElementById('jigMasterSupplier')?.value.trim() || '',
            madeDate,
            registDate: prev.registDate || madeDate,
            jigPhotos: [0, 1].map(i => document.getElementById(`jigPhoto${i}Data`)?.value || '').filter(Boolean),
            productFitPhotos: [0, 1].map(i => document.getElementById(`productFitPhoto${i}Data`)?.value || '').filter(Boolean),
            thicknessPointPhotos: Array.from({ length: THICKNESS_POINT_PHOTO_COUNT }, function (_, i) {
                return document.getElementById('thicknessPointPhoto' + i + 'Data')?.value || '';
            }).filter(Boolean)
        };
    }

    function openJigMasterModal(id = '') {
        if (!id) {
            UIUtils.showModal(
                '도장 지그 대장 등록',
                _masterFormHtml({}, { readOnly: false }),
                `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button><button class="btn btn-primary" onclick="JigModule.saveJigMaster('')">저장</button>`,
                'xl'
            );
            _ensureJigPasteListener();
            setTimeout(function () {
                recalcMasterLifeFromThickness();
                recalcMasterOrderQty();
            }, 0);
            return;
        }
        const jig = Storage.getById(STORE, id) || {};
        UIUtils.showModal(
            '도장 지그 대장 보기',
            _masterFormHtml(jig, { readOnly: true }),
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>
             <button class="btn btn-primary" onclick="JigModule.enableJigMasterEdit('${_js(id)}')">
                <span class="material-symbols-outlined" style="font-size:16px;vertical-align:middle;">edit</span> 수정
             </button>`,
            'xl'
        );
        setTimeout(function () {
            recalcMasterLifeFromThickness();
            recalcMasterOrderQty();
        }, 0);
    }

    function enableJigMasterEdit(id) {
        const jig = Storage.getById(STORE, id);
        if (!jig) {
            UIUtils.toast('지그 정보를 찾을 수 없습니다.', 'warning');
            return;
        }
        UIUtils.showModal(
            '도장 지그 대장 수정',
            _masterFormHtml(jig, { readOnly: false }),
            `<div style="display:flex;width:100%;align-items:center;gap:8px;">
                <button class="btn btn-danger" onclick="JigModule.remove('${_js(id)}')">삭제</button>
                <div style="margin-left:auto;display:flex;gap:8px;">
                    <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
                    <button class="btn btn-primary" onclick="JigModule.saveJigMaster('${_js(id)}')">저장</button>
                </div>
            </div>`,
            'xl'
        );
        _ensureJigPasteListener();
        setTimeout(function () {
            recalcMasterLifeFromThickness();
            recalcMasterOrderQty();
        }, 0);
    }

    function _masterPhotoViewBody(src, nativeView) {
        const style = nativeView ? JIG_PHOTO_VIEW_IMG_STYLE : MASTER_PHOTO_VIEW_IMG_STYLE;
        return '<div style="text-align:center;padding:8px 0;overflow:auto;max-height:85vh;">' +
            '<img src="' + _esc(src) + '" alt="" style="' + style + '">' +
            '</div>';
    }

    async function _uploadJigPhoto(file) {
        return ApiClient.uploadPhoto(file, 'paint_jig', JIG_PHOTO_UPLOAD_OPTS);
    }

    function _openJigPhotoWindow(src, title) {
        const url = String(src || '').trim();
        if (!url) return;
        const label = String(title || '지그 사진');
        const w = 866;
        const h = 710;
        const left = Math.max(0, Math.round(((screen.availWidth || screen.width || w) - w) / 2));
        const top = Math.max(0, Math.round(((screen.availHeight || screen.height || h) - h) / 2));
        const features = 'popup=yes,width=' + w + ',height=' + h + ',left=' + left + ',top=' + top +
            ',resizable=yes,scrollbars=yes,toolbar=no,menubar=no,location=no,status=no';
        const win = window.open('', 'jigPhotoViewer', features);
        if (!win) {
            UIUtils.showModal('사진 보기', _masterPhotoViewBody(url, true),
                '<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>', 'xl');
            UIUtils.toast('팝업이 차단되어 화면 안에서 열었습니다. 새 창 크기 조절을 쓰려면 팝업을 허용해 주세요.', 'warning');
            return;
        }
        try { win.opener = null; } catch (eOp) {}
        const html = '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
            '<title>' + _esc(label) + '</title>' +
            '<style>' +
            'html,body{margin:0;height:100%;background:#fff;color:#111827;font-family:"Malgun Gothic",sans-serif;}' +
            '.wrap{display:flex;flex-direction:column;height:100%;}' +
            '.stage{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:auto;padding:12px;background:#fff;}' +
            '.stage img{display:block;max-width:92%;max-height:92%;object-fit:contain;transform-origin:center center;transition:transform .12s ease;background:#fff;}' +
            '.bar{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px 16px;background:#fff;border-top:1px solid #e5e7eb;}' +
            '.bar .size{font-size:13px;font-weight:700;color:#111827;min-width:110px;font-variant-numeric:tabular-nums;}' +
            '.bar .actions{display:flex;align-items:center;justify-content:center;gap:10px;flex:1;}' +
            '.bar button{appearance:none;border:0;border-radius:8px;padding:10px 16px;font-size:14px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:6px;}' +
            '.bar .rot{background:#2563eb;color:#fff;}' +
            '.bar .rot:hover{background:#1d4ed8;}' +
            '.hint{font-size:12px;color:#374151;min-width:40px;text-align:right;}' +
            '</style></head><body>' +
            '<div class="wrap"><div class="stage"><img id="photo" alt="' + _esc(label) + '" src="' + _esc(url) + '"></div>' +
            '<div class="bar">' +
            '<span class="size" id="winSize">-</span>' +
            '<div class="actions">' +
            '<button type="button" class="rot" id="rotL">↺ 왼쪽 회전</button>' +
            '<button type="button" class="rot" id="rotR">↻ 오른쪽 회전</button>' +
            '</div>' +
            '<span class="hint" id="degLabel">0°</span>' +
            '</div></div>' +
            '<script>(function(){' +
            'var deg=0,img=document.getElementById("photo"),stage=document.querySelector(".stage"),lab=document.getElementById("degLabel"),sizeEl=document.getElementById("winSize");' +
            'function winSizeText(){return Math.round(window.innerWidth||0)+" × "+Math.round(window.innerHeight||0);}' +
            'function fit(){if(sizeEl)sizeEl.textContent=winSizeText();if(!img||!stage)return;var r=((deg%360)+360)%360;var swap=r===90||r===270;var sw=stage.clientWidth,sh=stage.clientHeight;' +
            'img.style.maxWidth=(swap?Math.max(80,sh-24):Math.max(80,sw-24))+"px";' +
            'img.style.maxHeight=(swap?Math.max(80,sw-24):Math.max(80,sh-24))+"px";' +
            'img.style.transform="rotate("+deg+"deg)";if(lab)lab.textContent=r+"°";}' +
            'function turn(d){deg+=d;fit();}' +
            'document.getElementById("rotL").onclick=function(){turn(-90);};' +
            'document.getElementById("rotR").onclick=function(){turn(90);};' +
            'window.addEventListener("resize",fit);' +
            'if(img.complete)fit();else img.onload=fit;fit();' +
            '})();</script></body></html>';
        win.document.open();
        win.document.write(html);
        win.document.close();
        try { win.focus(); } catch (eF) {}
    }

    function viewJigMasterPhoto(src) {
        if (!src) return;
        _openJigPhotoWindow(_jigPhotoSrc(src), '지그 대장 사진');
    }

    async function saveJigMaster(id = '') {
        const data = _collectMasterForm(id);
        if (!data) return;
        if (id) await Storage.update(STORE, id, data);
        else await Storage.add(STORE, data);
        UIUtils.closeModal();
        UIUtils.toast('도장 지그 대장이 저장되었습니다.', 'success');
        loadAll();
        renderJigMaster();
    }

    async function readJigMasterPhoto(input, targetId) {
        const file = input?.files?.[0];
        if (!file) return;
        try {
            UIUtils.toast('사진 업로드 중...', 'info');
            const url = await _uploadJigPhoto(file);
            _setJigMasterPhoto(targetId, url);
            UIUtils.toast('사진이 NAS에 등록되었습니다.', 'success');
        } catch (e) {
            UIUtils.toast('사진 업로드에 실패했습니다: ' + e.message, 'error');
            console.warn('[JigModule] photo upload failed:', e);
        }
    }

    function _setJigMasterPhoto(targetId, src) {
        const hidden = document.getElementById(`${targetId}Data`);
        const preview = document.getElementById(`${targetId}Preview`);
        if (hidden) hidden.value = src || '';
        _bindMasterPhotoPreview(preview, src);
    }

    async function _readJigImageBlob(targetId, blob) {
        if (!targetId || !blob) return false;
        try {
            UIUtils.toast('사진 업로드 중...', 'info');
            const url = await _uploadJigPhoto(blob);
            _setJigMasterPhoto(targetId, url);
            UIUtils.toast('스크린샷이 NAS에 등록되었습니다.', 'success');
            return true;
        } catch (e) {
            UIUtils.toast('스크린샷 업로드에 실패했습니다: ' + e.message, 'error');
            console.warn('[JigModule] paste photo upload failed:', e);
            return false;
        }
    }

    function _imageFileFromPasteEvent(event) {
        const files = Array.from(event.clipboardData?.files || []);
        const imageFile = files.find(file => file.type && file.type.startsWith('image/'));
        if (imageFile) return imageFile;

        const items = Array.from(event.clipboardData?.items || []);
        for (const item of items) {
            if (item.type && item.type.startsWith('image/')) return item.getAsFile();
        }
        return null;
    }

    function _imageSrcFromPasteHtml(event) {
        const html = event.clipboardData?.getData?.('text/html') || '';
        if (!html) return '';
        const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
        if (!match) return '';
        const src = match[1] || '';
        if (src.startsWith('data:image/')) return src;
        return '';
    }

    async function _blobFromDataUrl(src) {
        const response = await fetch(src);
        return response.blob();
    }

    function _ensureJigPasteListener() {
        if (_jigPasteListenerReady) return;
        _jigPasteListenerReady = true;
        document.addEventListener('paste', function(event) {
            if (_lifeStandardPasteArmed) {
                const saveLifeStandardBlob = function(blob) {
                    const reader = new FileReader();
                    reader.onload = async () => {
                        try {
                            await _saveLifeStandardImage(String(reader.result || ''));
                            _lifeStandardImage = await _loadLifeStandardImage();
                            const container = document.getElementById('page-content');
                            if (container) {
                                await renderLifeStandardPage(container);
                            }
                            UIUtils.toast('기준서 이미지가 저장되었습니다.', 'success');
                        } catch (e) {
                            console.warn('[JigModule] life standard paste save failed:', e);
                            UIUtils.toast('기준서 저장 중 오류가 발생했습니다.', 'error');
                        }
                    };
                    reader.onerror = () => UIUtils.toast('클립보드 이미지를 읽을 수 없습니다.', 'error');
                    reader.readAsDataURL(blob);
                };

                const file = _imageFileFromPasteEvent(event);
                if (!file) {
                    const htmlSrc = _imageSrcFromPasteHtml(event);
                    if (!htmlSrc) {
                        UIUtils.toast('클립보드 이미지가 없습니다. 엑셀이나 화면을 복사한 뒤 다시 붙여넣어 주세요.', 'warning');
                        return;
                    }
                    event.preventDefault();
                    _lifeStandardPasteArmed = false;
                    _blobFromDataUrl(htmlSrc)
                        .then(saveLifeStandardBlob)
                        .catch(e => {
                            UIUtils.toast('엑셀 이미지 변환에 실패했습니다.', 'error');
                            console.warn('[JigModule] life standard pasted html image conversion failed:', e);
                        });
                    return;
                }
                event.preventDefault();
                _lifeStandardPasteArmed = false;
                saveLifeStandardBlob(file);
                return;
            }
            if (!_jigPasteTargetId) return;
            const hidden = document.getElementById(`${_jigPasteTargetId}Data`);
            if (!hidden) return;
            const file = _imageFileFromPasteEvent(event);
            if (!file) {
                const htmlSrc = _imageSrcFromPasteHtml(event);
                if (!htmlSrc) return;
                event.preventDefault();
                _blobFromDataUrl(htmlSrc)
                    .then(blob => _readJigImageBlob(_jigPasteTargetId, blob))
                    .catch(e => {
                        UIUtils.toast('엑셀 이미지 변환에 실패했습니다.', 'error');
                        console.warn('[JigModule] pasted html image conversion failed:', e);
                    });
                return;
            }
            event.preventDefault();
            _readJigImageBlob(_jigPasteTargetId, file);
        });
    }

    function pasteJigMasterPhoto(targetId) {
        _jigPasteTargetId = targetId;
        _ensureJigPasteListener();
        const previewIds = ['jigPhoto0Preview', 'jigPhoto1Preview', 'productFitPhoto0Preview', 'productFitPhoto1Preview']
            .concat(Array.from({ length: THICKNESS_POINT_PHOTO_COUNT }, function (_, i) {
                return 'thicknessPointPhoto' + i + 'Preview';
            }));
        previewIds.forEach(function (id) {
            const img = document.getElementById(id);
            if (img) img.style.outline = '';
        });
        const preview = document.getElementById(`${targetId}Preview`);
        if (preview) {
            preview.style.display = 'block';
            preview.style.outline = '3px solid var(--accent-blue)';
            preview.style.outlineOffset = '2px';
        }
        UIUtils.toast('이미지 칸 선택됨: Ctrl+V로 붙여넣으세요.', 'info');
    }

    function clearJigMasterPhoto(targetId) {
        _setJigMasterPhoto(targetId, '');
    }

    function viewJigPhoto(id, key, idx) {
        const jig = Storage.getById(STORE, id);
        const src = jig && Array.isArray(jig[key]) ? jig[key][idx] : '';
        if (!src) return;
        _openJigPhotoWindow(_jigPhotoSrc(src), '지그 대장 사진');
    }

    function viewResetPhoto(photoUrl) {
        if (!photoUrl) return;
        const src = (typeof ApiClient !== 'undefined' && ApiClient.photoUrl)
            ? ApiClient.photoUrl(photoUrl)
            : photoUrl;
        _openJigPhotoWindow(src, '교체일 작성 사진');
    }

    function _historyMeta(type) {
        return {
            disposal: { key: DISPOSAL_KEY, route: 'jig-disposal', title: '지그 폐기 대장', action: '폐기', icon: 'delete_sweep' },
            repair: { key: REPAIR_KEY, route: 'jig-repair-history', title: '지그수리/개선 이력', action: '수리/개선', icon: 'build_circle' }
        }[type];
    }

    async function renderHistoryPage(container, type) {
        if (type === 'change') {
            renderChangeHistoryPage(container);
            return;
        }
        const meta = _historyMeta(type);
        const rows = await _loadConfigList(meta.key);
        container.innerHTML = `
            <div class="fade-in-up jig-page">
                ${renderMenu(meta.route, meta.title, `${meta.action} 작업 이력을 등록하고 조회합니다.`)}
                <div class="page-header">
                    <div class="page-actions">
                        <button class="btn btn-primary btn-sm" onclick="JigModule.openHistoryModal('${type}')">
                            <span class="material-symbols-outlined">add</span> 이력 등록
                        </button>
                    </div>
                </div>
                <div class="card"><div class="card-body">
                    <table class="data-table">
                        <thead><tr><th>일자</th><th>차종</th><th>품명</th><th>구분</th><th>내용/사유</th><th>담당자</th><th>상태</th><th>작업</th></tr></thead>
                        <tbody>
                            ${rows.length ? rows.map(row => `
                                <tr>
                                    <td>${_esc(row.date || '-')}</td>
                                    <td>${_esc(row.carModel || '-')}</td>
                                    <td>${_esc(row.partName || '-')}</td>
                                    <td>${_esc(row.category || meta.action)}</td>
                                    <td>${_esc(row.note || '-')}</td>
                                    <td>${_esc(row.worker || '-')}</td>
                                    <td>${_esc(row.status || '완료')}</td>
                                    <td><button class="btn btn-danger btn-sm" onclick="JigModule.removeHistory('${type}','${_js(row.id)}')">삭제</button></td>
                                </tr>
                            `).join('') : `<tr><td colspan="8" style="text-align:center;padding:32px;color:var(--text-muted);">등록된 이력이 없습니다.</td></tr>`}
                        </tbody>
                    </table>
                </div></div>
            </div>`;
    }

    function renderChangeHistoryPage(container) {
        const jigs = Storage.getAll(STORE) || [];
        const jigMap = {};
        jigs.forEach(j => { jigMap[j.id] = j; });
        const rows = (Storage.getAll(LOG_STORE) || []).filter(l => _isResetWorkType(l.workType)).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        container.innerHTML = `
            <div class="fade-in-up jig-page">
                ${renderMenu('jig-change-history', '조치 이력', '수명 초기화와 교체/박리 세척 기록을 조회합니다.')}
                <div class="card"><div class="card-body">
                    <table class="data-table">
                        <thead><tr><th>일자</th><th>차종</th><th>품명</th><th>라인</th><th>내용</th><th>작업자</th><th>사진</th></tr></thead>
                        <tbody>
                            ${rows.length ? rows.map(row => {
                                const jig = jigMap[row.jigId] || {};
                                const photoCell = row.photoUrl
                                    ? `<button type="button" class="btn btn-outline btn-sm" style="padding:2px 8px;" onclick="JigModule.viewResetPhoto('${_js(row.photoUrl)}')">보기</button>`
                                    : '<span style="color:var(--text-muted);">-</span>';
                                return `<tr><td>${_esc(row.date || '-')}</td><td>${_esc(jig.carModel || '-')}</td><td>${_esc(jig.partName || '-')}</td><td>${_esc(jig.line || '-')}</td><td>${_esc(row.note || '교체')}</td><td>${_esc(row.worker || '-')}</td><td>${photoCell}</td></tr>`;
                            }).join('') : `<tr><td colspan="7" style="text-align:center;padding:32px;color:var(--text-muted);">조치 이력이 없습니다.</td></tr>`}
                        </tbody>
                    </table>
                </div></div>
            </div>`;
    }

    /* 발주 상태: 대기(등록) → [발주 처리] 입고 대기중 → [입고 처리] 완료.
       '진행중'은 예전 수동 상태값 — 입고 대기중과 같이 취급한다. */
    const ORDER_STATUS_WAIT = '대기';
    const ORDER_STATUS_INCOMING = '입고 대기중';
    const ORDER_STATUS_DONE = '완료';

    function _orderStatusBadge(status) {
        const st = status || ORDER_STATUS_WAIT;
        const bg = st === ORDER_STATUS_DONE ? 'var(--accent-green)'
            : (st === ORDER_STATUS_INCOMING || st === '진행중') ? 'var(--accent-blue)'
            : 'var(--accent-orange)';
        return '<span style="background:' + bg + ';color:#fff;padding:2px 8px;border-radius:4px;font-size:0.75rem;font-weight:600;white-space:nowrap;">' + _esc(st) + '</span>';
    }

    // 필요 수량 기본값 — 지그 대장의 '발주 수량'(필요 수량 × 101%, 지그 대장에서 CVT·라인 기준으로 계산해 둔 값)
    function _defaultOrderNeedQty(jig) {
        return Math.max(0, Number(jig && jig.orderQty) || 0);
    }

    async function renderOrderingPage(container) {
        _scheduleAutoOrder(0); // 이미 수명을 넘긴 지그의 발주 누락을 메운다(등록되면 이 화면을 다시 그림)
        const orderings = (Storage.getAll(DB.STORES.JIG_ORDERING) || []).slice();
        const jigs = Storage.getAll(STORE) || [];
        const jigMap = {};
        jigs.forEach(j => { jigMap[j.id] = j; });
        const td = 'style="white-space:nowrap;"';

        container.innerHTML = `
            <div class="fade-in-up jig-page">
                ${renderMenu('jig-ordering', '지그 발주 관리', '지그 발주 일자, 납기일, 상태를 관리합니다.')}
                <div class="page-header">
                    <div class="page-actions">
                        <button class="btn btn-primary btn-sm" onclick="JigModule.openOrderingModal()">
                            <span class="material-symbols-outlined">add</span> 발주 등록
                        </button>
                    </div>
                </div>
                <div class="card"><div class="card-body" style="overflow-x:auto;">
                    <table class="data-table" style="width:auto;min-width:100%;">
                        <thead><tr><th>발주일</th><th>납기일</th><th>차종</th><th>품명</th><th>라인</th><th>지그사진</th><th>결합사진</th><th>필요 수량</th><th>상태</th><th>비고</th><th>작업</th></tr></thead>
                        <tbody>
                            ${orderings.length ? orderings.sort((a, b) => (b.orderDate || '').localeCompare(a.orderDate || '')).map(row => {
                                const jig = jigMap[row.jigId] || {};
                                const hasQty = row.needQty != null && row.needQty !== '';
                                const qty = hasQty ? Number(row.needQty) || 0 : _defaultOrderNeedQty(jig);
                                const st = row.status || ORDER_STATUS_WAIT;
                                const flowBtn = st === ORDER_STATUS_WAIT
                                    ? `<button class="btn btn-sm btn-primary" onclick="JigModule.processOrdering('${_js(row.id)}')" title="발주 처리 — 상태를 '입고 대기중'으로 바꿉니다">발주 처리</button> `
                                    : (st === ORDER_STATUS_INCOMING || st === '진행중')
                                        ? `<button class="btn btn-sm btn-success" onclick="JigModule.receiveOrdering('${_js(row.id)}')" title="입고 처리 — 상태를 '완료'로 바꿉니다">입고 처리</button> `
                                        : '';
                                return `<tr>
                                    <td ${td}>${_esc(row.orderDate || '-')}</td>
                                    <td ${td}>${_esc(row.dueDate || '-')}</td>
                                    <td ${td}>${_esc(jig.carModel || '-')}</td>
                                    <td ${td}>${_esc(jig.partName || '-')}</td>
                                    <td ${td}>${_esc(jig.line || '-')}</td>
                                    <td>${jig.id ? _photoThumbs(jig, 'jigPhotos') : '-'}</td>
                                    <td>${jig.id ? _photoThumbs(jig, 'productFitPhotos') : '-'}</td>
                                    <td style="text-align:right;white-space:nowrap;font-weight:700;"${hasQty ? '' : ' title="지그 대장 발주 수량 기본값"'}>${qty ? _fmt(qty) + ' EA' : '-'}${hasQty ? '' : (qty ? ' <span style="font-size:0.68rem;color:var(--text-muted);font-weight:400;">(기본)</span>' : '')}</td>
                                    <td ${td}>${_orderStatusBadge(st)}${row.receivedDate ? '<div style="font-size:0.68rem;color:var(--text-muted);">입고 ' + _esc(row.receivedDate) + '</div>' : ''}</td>
                                    <td style="color:var(--text-muted);max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${_esc(row.note || '')}">${row.autoCreated ? '<span style="background:#fee2e2;color:#b91c1c;padding:1px 6px;border-radius:4px;font-size:0.7rem;font-weight:700;margin-right:4px;">자동</span>' : ''}${_esc(row.note || '')}</td>
                                    <td ${td}>${flowBtn}<button class="btn btn-sm btn-outline" onclick="JigModule.editOrdering('${_js(row.id)}')">수정</button> <button class="btn btn-sm btn-danger" onclick="JigModule.removeOrdering('${_js(row.id)}')">삭제</button></td>
                                </tr>`;
                            }).join('') : `<tr><td colspan="11" style="text-align:center;padding:32px;color:var(--text-muted);">등록된 발주가 없습니다.</td></tr>`}
                        </tbody>
                    </table>
                </div></div>
            </div>`;
    }

    async function _setOrderingStatus(id, patch, okMsg) {
        if (!Storage.getById(DB.STORES.JIG_ORDERING, id)) { UIUtils.toast('발주를 찾을 수 없습니다.', 'warning'); return; }
        try {
            await Storage.update(DB.STORES.JIG_ORDERING, id, patch);
            UIUtils.toast(okMsg, 'success');
            renderOrderingPage(document.getElementById('contentArea'));
        } catch (e) {
            UIUtils.toast('처리 실패: ' + e.message, 'error');
        }
    }

    /** 발주 처리 — 대기 → 입고 대기중. 발주일은 실제 발주한 날(오늘)로 기록하고, 처음 등록일은 registeredDate 로 남긴다. */
    function processOrdering(id) {
        const row = Storage.getById(DB.STORES.JIG_ORDERING, id);
        if (!row) return;
        const jig = Storage.getById(STORE, row.jigId) || {};
        const label = (jig.carModel || '-') + ' / ' + (jig.partName || '-') + (jig.line ? ' (' + jig.line + ')' : '');
        UIUtils.confirm(`[${label}] 발주 처리하시겠습니까?\n상태가 '${ORDER_STATUS_INCOMING}'으로 바뀝니다.`, () => {
            const patch = {
                status: ORDER_STATUS_INCOMING,
                orderDate: _today(),
                registeredDate: row.registeredDate || row.orderDate || '',
                processedBy: _currentUserName() || '',
                processedAt: new Date().toISOString()
            };
            if (row.needQty == null || row.needQty === '') patch.needQty = _defaultOrderNeedQty(jig);
            _setOrderingStatus(id, patch, '발주 처리되었습니다. (입고 대기중)');
        });
    }

    /** 입고 처리 — 입고 대기중 → 완료 (입고일 기록) */
    function receiveOrdering(id) {
        const row = Storage.getById(DB.STORES.JIG_ORDERING, id);
        if (!row) return;
        UIUtils.confirm(`입고 처리하시겠습니까?\n상태가 '${ORDER_STATUS_DONE}'로 바뀝니다.`, () => {
            _setOrderingStatus(id, {
                status: ORDER_STATUS_DONE,
                receivedDate: _today(),
                receivedBy: _currentUserName() || ''
            }, '입고 처리되었습니다.');
        });
    }

    /* ── 수명 도달 지그 발주 자동 등록 ──────────────────────────────
       기준: 수명관리 '조치 필요 (90% 사용)'과 같다(공용 지그 묶음, A/S 품목 제외).
       한 지그(공용 묶음)의 '현재 수명 주기'(마지막 교체·박리 세척 이후)에 발주는 1건만 둔다.
         - 미완료(대기/진행중) 발주가 있으면 → 이미 발주됨
         - 완료 발주라도 마지막 교체일 이후(교체 이력이 없으면 언제든) 발주한 것이면 → 이번 주기 발주로 본다
         - 교체로 수명이 리셋되면 이전 완료 발주는 지난 주기 → 다시 수명이 차면 새로 발주
       여러 PC가 동시에 등록해도 1건이 되게: 저장 직전 서버에서 발주 목록을 다시 받아 재확인하고,
       id 를 (지그 묶음 + 교체일)로 정해 서버 upsert 로 합쳐지게 한다. */
    const AUTO_ORDER_NOTE = '수명 도달 자동 등록';
    const _AUTO_ORDER_STORES = [STORE, LOG_STORE, DB.STORES.JIG_ORDERING, DB.STORES.PRODUCTS];

    function _lifeOrderTargets() {
        const itemTypeMap = _productItemTypeMap();
        const pool = _collapseCoUseJigs((_enrichedJigs() || []).filter(function (j) {
            return !_isAsItemType(_jigItemType(j, itemTypeMap));
        }));
        const orderings = Storage.getAll(DB.STORES.JIG_ORDERING) || [];
        return pool.filter(_needsLifeAction).map(function (j) {
            const ids = (Array.isArray(j._coUseIds) ? j._coUseIds : [j.id]).map(String);
            const resetDate = (Storage.getAll(LOG_STORE) || []).reduce(function (latest, log) {
                if (ids.indexOf(String(log.jigId)) < 0 || !_isResetWorkType(log.workType)) return latest;
                const d = String(log.date || '');
                return d && (!latest || d > latest) ? d : latest;
            }, '');
            // 묶음 대표(primary)는 사용률에 따라 바뀌므로, 키는 가장 작은 지그ID로 고정한다.
            const keyId = ids.slice().sort()[0];
            const autoKey = keyId + '|' + (resetDate || 'init');
            return { jig: j, ids: ids, resetDate: resetDate, autoKey: autoKey, orderId: 'jigord_auto_' + (keyId + '_' + (resetDate || 'init')).replace(/[^0-9A-Za-z_-]/g, '') };
        }).filter(function (t) {
            return !orderings.some(function (o) {
                if (o.id === t.orderId || o.autoKey === t.autoKey) return true;
                if (t.ids.indexOf(String(o.jigId || '')) < 0) return false;
                if (o.status !== '완료') return true;
                return !t.resetDate || String(o.orderDate || '') > t.resetDate;
            });
        });
    }

    let _autoOrderRunning = null;
    let _autoOrderTimer = null;

    /** 수명 도달 지그 중 이번 주기 발주가 없는 것을 발주 관리에 등록한다. 등록한 건수를 돌려준다.
     *  opts.silent: 토스트 생략 */
    function autoOrderLifeActionJigs(opts) {
        if (_autoOrderRunning) return _autoOrderRunning;
        _autoOrderRunning = (async function () {
            if (!Storage.areStoresReady(_AUTO_ORDER_STORES)) return 0;
            if (Storage.isOffline && Storage.isOffline()) return 0;
            // 캐시만 보고 후보가 없으면 서버 조회 없이 끝낸다(대시보드 등에서 자주 불림).
            if (!_lifeOrderTargets().length) return 0;
            await Storage.refresh(DB.STORES.JIG_ORDERING);
            const targets = _lifeOrderTargets();
            if (!targets.length) return 0;
            const today = _today();
            const created = [];
            for (const t of targets) {
                const pct = Math.min(100, Math.round(_lifePct(t.jig)));
                try {
                    await Storage.add(DB.STORES.JIG_ORDERING, {
                        id: t.orderId,
                        jigId: t.jig.id,
                        orderDate: today,
                        dueDate: '',
                        status: '대기',
                        note: AUTO_ORDER_NOTE + ' (수명 ' + pct + '%)',
                        registeredBy: '시스템',
                        autoKey: t.autoKey,
                        autoCreated: true
                    });
                    created.push(t.jig);
                } catch (e) {
                    console.warn('[JigModule] 지그 발주 자동 등록 실패:', t.jig.id, e);
                }
            }
            if (created.length && !(opts && opts.silent) && typeof UIUtils !== 'undefined') {
                const first = created[0];
                const label = (_jigCarKey(first) || '-') + ' ' + (first.partName || '') + (first.line ? ' (' + first.line + ')' : '');
                UIUtils.toast('지그 수명 도달 — 발주 관리에 자동 등록: ' + label + (created.length > 1 ? ' 외 ' + (created.length - 1) + '건' : ''), 'warning');
            }
            return created.length;
        })().finally(function () { _autoOrderRunning = null; });
        return _autoOrderRunning;
    }

    // 사용 이력 반영·화면 진입처럼 연달아 불리는 곳에서 쓴다 — 잠깐 모았다가 1번만 실행.
    function _scheduleAutoOrder(delayMs) {
        if (_autoOrderTimer) clearTimeout(_autoOrderTimer);
        _autoOrderTimer = setTimeout(function () {
            _autoOrderTimer = null;
            autoOrderLifeActionJigs().then(function (n) {
                if (!n) return;
                const area = document.getElementById('contentArea');
                if (area && document.querySelector('.jig-page') && typeof Router !== 'undefined' && Router.getCurrentPage && Router.getCurrentPage() === 'jig-ordering') {
                    renderOrderingPage(area);
                }
            }).catch(function (e) { console.warn('[JigModule] 지그 발주 자동 등록 오류:', e); });
        }, delayMs == null ? 800 : delayMs);
    }

    /** '발주 관리' 버튼 — 자동 등록을 즉시 한 번 돌리고 발주 관리 화면으로 이동한다. */
    async function autoRegisterActionOrders() {
        const n = await autoOrderLifeActionJigs({ silent: true });
        if (n) UIUtils.toast(n + '건 발주 등록 완료.', 'success');
        Router.navigate('jig-ordering');
    }

    function openOrderingModal(id) {
        const orderings = Storage.getAll(DB.STORES.JIG_ORDERING) || [];
        const jigs = (Storage.getAll(STORE) || []).sort((a, b) => (a.carModel || '').localeCompare(b.carModel || '', 'ko') || (a.partName || '').localeCompare(b.partName || '', 'ko'));
        const existing = id ? orderings.find(o => o.id === id) : null;
        const title = existing ? '발주 수정' : '발주 등록';

        UIUtils.showModal(title, `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group"><label class="form-label">지그</label><select class="form-select" id="orderingJigId"><option value="">선택</option>${jigs.map(j => `<option value="${_esc(j.id)}" ${existing && existing.jigId === j.id ? 'selected' : ''}>[${_esc(j.carModel || '-')}] ${_esc(j.partName || '-')}${j.line ? ' (' + _esc(j.line) + ')' : ''}</option>`).join('')}</select></div>
                <div class="form-group"><label class="form-label">발주일</label><input type="date" class="form-input" id="orderingOrderDate" value="${existing?.orderDate || _today()}"></div>
                <div class="form-group"><label class="form-label">납기일</label><input type="date" class="form-input" id="orderingDueDate" value="${existing?.dueDate || ''}"></div>
                <div class="form-group"><label class="form-label">상태</label><select class="form-select" id="orderingStatus"><option ${!existing || existing.status === '대기' ? 'selected' : ''}>대기</option><option ${existing?.status === '진행중' ? 'selected' : ''}>진행중</option><option ${existing?.status === '완료' ? 'selected' : ''}>완료</option></select></div>
            </div>
            <div class="form-group"><label class="form-label">비고</label><textarea class="form-textarea" id="orderingNote" rows="2">${existing?.note || ''}</textarea></div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button><button class="btn btn-primary" onclick="JigModule.saveOrdering('${id || ''}')">저장</button>`,
            'lg'
        );
    }

    function editOrdering(id) {
        openOrderingModal(id);
    }

    async function saveOrdering(id) {
        const jigId = document.getElementById('orderingJigId')?.value?.trim() || '';
        const orderDate = document.getElementById('orderingOrderDate')?.value?.trim() || '';
        const dueDate = document.getElementById('orderingDueDate')?.value?.trim() || '';
        const status = document.getElementById('orderingStatus')?.value?.trim() || '대기';
        const note = document.getElementById('orderingNote')?.value?.trim() || '';

        if (!jigId || !orderDate) {
            UIUtils.toast('지그와 발주일을 입력하세요.', 'warning');
            return;
        }

        const data = { jigId, orderDate, dueDate, status, note };
        try {
            if (id) {
                await Storage.update(DB.STORES.JIG_ORDERING, id, data);
            } else {
                await Storage.add(DB.STORES.JIG_ORDERING, data);
            }
            UIUtils.closeModal();
            UIUtils.toast(id ? '수정되었습니다.' : '등록되었습니다.', 'success');
            renderOrderingPage(document.getElementById('contentArea'));
        } catch (e) {
            UIUtils.toast('저장 실패: ' + e.message, 'error');
        }
    }

    async function removeOrdering(id) {
        UIUtils.confirm('발주를 삭제하시겠습니까?', async () => {
            try {
                await Storage.remove(DB.STORES.JIG_ORDERING, id);
                UIUtils.toast('삭제되었습니다.', 'success');
                renderOrderingPage(document.getElementById('contentArea'));
            } catch (e) {
                UIUtils.toast('삭제 실패: ' + e.message, 'error');
            }
        });
    }

    function openHistoryModal(type) {
        const meta = _historyMeta(type);
        const jigs = (Storage.getAll(STORE) || []).sort((a, b) => (a.carModel || '').localeCompare(b.carModel || '', 'ko') || (a.partName || '').localeCompare(b.partName || '', 'ko'));
        UIUtils.showModal(`${meta.title} 등록`, `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group"><label class="form-label">일자</label><input type="date" class="form-input" id="jigHistoryDate" value="${_today()}"></div>
                <div class="form-group"><label class="form-label">대상 지그</label><select class="form-select" id="jigHistoryJigId"><option value="">선택</option>${jigs.map(j => `<option value="${_esc(j.id)}">[${_esc(j.carModel || '-')}] ${_esc(j.partName || '-')}${j.line ? ' (' + _esc(j.line) + ')' : ''}</option>`).join('')}</select></div>
                <div class="form-group"><label class="form-label">구분</label><input type="text" class="form-input" id="jigHistoryCategory" value="${_esc(meta.action)}"></div>
                <div class="form-group"><label class="form-label">담당자</label><input type="text" class="form-input" id="jigHistoryWorker" value="${_esc(_currentUserName())}"></div>
                <div class="form-group"><label class="form-label">상태</label><select class="form-select" id="jigHistoryStatus"><option>완료</option><option>진행중</option><option>보류</option></select></div>
            </div>
            <div class="form-group"><label class="form-label">내용/사유</label><textarea class="form-textarea" id="jigHistoryNote" rows="3"></textarea></div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button><button class="btn btn-primary" onclick="JigModule.saveHistory('${type}')">저장</button>`,
            'lg'
        );
    }

    async function saveHistory(type) {
        const meta = _historyMeta(type);
        const jigId = document.getElementById('jigHistoryJigId')?.value || '';
        const jig = jigId ? Storage.getById(STORE, jigId) : {};
        const rows = await _loadConfigList(meta.key);
        rows.unshift({
            id: Storage.generateId ? Storage.generateId() : 'hist_' + Date.now(),
            date: document.getElementById('jigHistoryDate')?.value || _today(),
            jigId,
            carModel: jig?.carModel || '',
            partName: jig?.partName || '',
            category: document.getElementById('jigHistoryCategory')?.value.trim() || meta.action,
            worker: document.getElementById('jigHistoryWorker')?.value.trim() || '',
            status: document.getElementById('jigHistoryStatus')?.value || '완료',
            note: document.getElementById('jigHistoryNote')?.value.trim() || '',
            createdAt: new Date().toISOString()
        });
        await _saveConfigList(meta.key, rows);
        UIUtils.closeModal();
        UIUtils.toast('이력이 저장되었습니다.', 'success');
        Router.navigate(meta.route);
    }

    async function removeHistory(type, id) {
        const meta = _historyMeta(type);
        UIUtils.confirm('이력을 삭제하시겠습니까?', async () => {
            const rows = (await _loadConfigList(meta.key)).filter(row => row.id !== id);
            await _saveConfigList(meta.key, rows);
            UIUtils.toast('삭제되었습니다.', 'success');
            Router.navigate(meta.route);
        });
    }

    function openAddModal() {
        UIUtils.showModal('JIG 단건 등록', _formHtml(), `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button><button class="btn btn-primary" onclick="JigModule.saveNew()">등록</button>`, 'lg');
    }

    async function saveNew() {
        const data = _collectForm();
        if (!data) return;
        await Storage.add(STORE, data);
        UIUtils.closeModal();
        UIUtils.toast('JIG가 등록되었습니다.', 'success');
        loadAll();
    }

    function openEditModal(id) {
        const jig = Storage.getById(STORE, id);
        if (!jig) return;
        UIUtils.showModal('JIG 수정', _formHtml(jig), `<button class="btn btn-danger" onclick="JigModule.remove('${_js(id)}')">삭제</button><button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button><button class="btn btn-primary" onclick="JigModule.saveEdit('${_js(id)}')">저장</button>`, 'lg');
    }

    async function saveEdit(id) {
        const data = _collectForm();
        if (!data) return;
        const prev = Storage.getById(STORE, id) || {};
        await Storage.update(STORE, id, { ...prev, ...data });
        UIUtils.closeModal();
        UIUtils.toast('수정되었습니다.', 'success');
        loadAll();
    }

    function remove(id) {
        const jig = Storage.getById(STORE, id);
        UIUtils.confirm(`[${jig?.carModel || '-'}] ${jig?.partName || '-'} JIG를 삭제하시겠습니까?\n관련 이력도 함께 삭제됩니다.`, async () => {
            const logs = (Storage.getAll(LOG_STORE) || []).filter(l => l.jigId === id);
            for (const log of logs) await Storage.remove(LOG_STORE, log.id);
            await Storage.remove(STORE, id);
            UIUtils.closeModal();
            UIUtils.toast('삭제되었습니다.', 'success');
            loadAll();
            renderJigMaster();
        });
    }

    let _resetPhotoUrl = '';

    function resetCount(id) {
        const jig = Storage.getById(STORE, id);
        if (!jig) return;
        const action = _resetActionForJig(jig);
        _resetPhotoUrl = '';
        UIUtils.showModal(`[${jig.carModel}] ${jig.partName} JIG ${action} 초기화`, `
            <div style="margin-bottom:12px;font-size:0.85rem;color:var(--text-secondary);">
                [${_esc(jig.carModel)}] ${_esc(jig.partName)} (${_esc(jig.line || '-')}) JIG를 ${action} 초기화합니다.<br>
                기존 사용 이력은 삭제되고 ${action} 기록이 남습니다.
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group"><label class="form-label">${action}일 <span style="color:var(--accent-red)">*</span></label><input type="date" class="form-input" id="jigResetDate" value="${_today()}"></div>
                <div class="form-group"><label class="form-label">${action} 작업자 <span style="color:var(--accent-red)">*</span></label><input type="text" class="form-input" id="jigResetWorker" placeholder="작업자명 입력" value="${_esc(_currentUserName())}" ${_currentUserName() ? 'readonly title="현재 로그인 사용자로 자동 입력됩니다"' : ''}></div>
            </div>
            <div class="form-group">
                <label class="form-label">지그박스 ${action}일 작성 사진 <span style="color:var(--accent-red)">*</span></label>
                <div style="font-size:0.76rem;color:var(--text-muted);margin-bottom:6px;">지그박스에 ${action}일을 기재한 사진을 첨부하세요. (NAS 저장)</div>
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                    <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;padding:6px 12px;border:1px dashed var(--accent-blue);border-radius:6px;font-size:0.8rem;color:var(--accent-blue);white-space:nowrap;">
                        <span class="material-symbols-outlined" style="font-size:16px;">add_photo_alternate</span>
                        사진 선택
                        <input type="file" id="jigResetPhotoFile" accept="image/*" style="display:none;" onchange="JigModule.uploadResetPhoto()">
                    </label>
                    <span id="jigResetPhotoStatus" style="font-size:0.78rem;color:var(--text-muted);">선택된 사진 없음</span>
                </div>
                <div id="jigResetPhotoPreviewWrap" style="display:none;margin-top:8px;">
                    <img id="jigResetPhotoPreview" src="" alt="" style="max-width:100%;max-height:140px;border-radius:6px;border:1px solid var(--border-color);object-fit:cover;">
                </div>
            </div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button><button class="btn btn-primary" onclick="JigModule.confirmResetCount('${_js(id)}')">확인</button>`,
            'lg'
        );
    }

    async function uploadResetPhoto() {
        const input = document.getElementById('jigResetPhotoFile');
        if (!input || !input.files[0]) return;
        const file = input.files[0];
        const statusEl = document.getElementById('jigResetPhotoStatus');
        if (statusEl) statusEl.textContent = '업로드 중...';
        try {
            const url = await _uploadJigPhoto(file);
            _resetPhotoUrl = url;
            if (statusEl) statusEl.textContent = file.name;
            const wrap = document.getElementById('jigResetPhotoPreviewWrap');
            const img = document.getElementById('jigResetPhotoPreview');
            if (img) img.src = ApiClient.photoUrl(url);
            if (wrap) wrap.style.display = 'block';
        } catch (e) {
            _resetPhotoUrl = '';
            if (statusEl) statusEl.textContent = '업로드 실패';
            UIUtils.toast('사진 업로드 실패: ' + e.message, 'error');
        }
    }

    async function confirmResetCount(id) {
        const jig = Storage.getById(STORE, id);
        if (!jig) return;
        const action = _resetActionForJig(jig);
        const date = document.getElementById('jigResetDate')?.value || '';
        const worker = _currentUserName() || document.getElementById('jigResetWorker')?.value.trim() || '';
        if (!date) { UIUtils.toast(`${action}일을 입력하세요.`, 'warning'); return; }
        if (!worker) { UIUtils.toast(`${action} 작업자를 입력하세요.`, 'warning'); return; }
        if (!_resetPhotoUrl) { UIUtils.toast('지그박스 교체일 작성 사진을 첨부하세요.', 'warning'); return; }
        const ids = _coUseIdsFor(id);
        const logs = (Storage.getAll(LOG_STORE) || []).filter(l => ids.indexOf(l.jigId) >= 0 && !_isResetWorkType(l.workType));
        for (const log of logs) await Storage.remove(LOG_STORE, log.id);
        for (const jid of ids) {
            await Storage.add(LOG_STORE, { jigId: jid, date, workType: action, useCount: 0, note: `${action} 초기화`, worker, photoUrl: _resetPhotoUrl });
        }
        UIUtils.closeModal();
        UIUtils.toast('사용 횟수가 초기화되었습니다.', 'success');
        loadAll();
    }

    function openAddLogModal() {
        const jigs = (Storage.getAll(STORE) || []).sort((a, b) => (a.carModel || '').localeCompare(b.carModel || '', 'ko') || (a.partName || '').localeCompare(b.partName || '', 'ko'));
        UIUtils.showModal('JIG 사용 등록', `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group">
                    <label class="form-label">JIG 선택 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="logJigId">
                        <option value="">선택</option>
                        ${jigs.map(j => `<option value="${_esc(j.id)}">[${_esc(j.carModel || '-')}] ${_esc(j.partName || '-')}${j.line ? ' (' + _esc(j.line) + ')' : ''}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group"><label class="form-label">사용일</label><input type="date" class="form-input" id="logDate" value="${_today()}"></div>
                <div class="form-group"><label class="form-label">작업 내용</label><select class="form-select" id="logWorkType"><option>도장 작업</option><option>교체</option><option>점검</option><option>기타</option></select></div>
                <div class="form-group"><label class="form-label">사용 횟수</label><input type="number" class="form-input" id="logUseCount" value="1" min="0"></div>
            </div>
            <div class="form-group"><label class="form-label">비고</label><textarea class="form-textarea" id="logNote" rows="2"></textarea></div>`,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button><button class="btn btn-primary" onclick="JigModule.saveLog()">저장</button>`,
            'lg'
        );
    }

    async function saveLog() {
        const jigId = document.getElementById('logJigId')?.value;
        if (!jigId) { UIUtils.toast('JIG를 선택하세요.', 'warning'); return; }
        await Storage.add(LOG_STORE, {
            jigId,
            date: document.getElementById('logDate')?.value || _today(),
            workType: document.getElementById('logWorkType')?.value || '도장 작업',
            useCount: parseInt(document.getElementById('logUseCount')?.value || 0) || 0,
            note: document.getElementById('logNote')?.value.trim() || ''
        });
        UIUtils.closeModal();
        UIUtils.toast('사용 이력이 등록되었습니다.', 'success');
        loadAll();
    }

    function removeLog(id) {
        UIUtils.confirm('사용 이력을 삭제하시겠습니까?', async () => {
            await Storage.remove(LOG_STORE, id);
            UIUtils.toast('삭제되었습니다.', 'success');
            loadAll();
        });
    }

    function _normalizeLine(lineVal) {
        const s = String(lineVal || '').toUpperCase().replace(/\s/g, '');
        if (s.includes('B')) return 'B라인';
        if (s.includes('A')) return 'A라인';
        return null;
    }

    function _calcUseCount(spindle, line) {
        const cycle = line === 'A라인' ? A_LINE_CYCLE : B_LINE_CYCLE;
        if (spindle <= cycle) return 1;
        return Math.round(spindle / cycle);
    }

    // line을 주면 그 라인 도장 공정의 CVT를 쓴다 (A/B 둘 다 도장하는 품목은 라인마다 CVT가 다르다).
    function _getProductCvt(carModel, partName, line) {
        const prod = (Storage.getAll(DB.STORES.PRODUCTS) || []).find(p => p.carModel === carModel && p.partName === partName);
        if (!prod) return 0;
        if (line) {
            for (let i = 1; i <= 4; i++) {
                if (_lineFromProcessValue(prod['process' + i]) === line && Number(prod['cvt' + i])) return Number(prod['cvt' + i]);
            }
        }
        for (let i = 1; i <= 4; i++) {
            const proc = String(prod['process' + i] || '').toLowerCase();
            if (proc.includes('도장') || proc.includes('paint')) return Number(prod['cvt' + i]) || 0;
        }
        return Number(prod.cvt1) || 0;
    }

    /* 도장 실적 1건 → JIG 자동 사용 이력(source 'auto_painting')을 실적의 현재 값에 맞춘다.
       없으면 추가, 값이 다르면 수정, 계산 조건이 안 맞거나 실적이 삭제됐으면 이력을 지운다.
       같은 실적에 대한 처리가 겹치면(저장 직후 호출 + 수정 이벤트) 중복 추가되므로 실적별로 차례대로 실행한다. */
    const _usageSyncQueue = {};
    function _syncUsageForWork(workId, work) {
        const key = String(workId || (work && work.id) || '');
        if (!key) return Promise.resolve();
        const run = function () { return _doSyncUsageForWork(key, work); };
        const prev = _usageSyncQueue[key] || Promise.resolve();
        const next = prev.then(run, run);
        const tail = next.catch(function (e) {
            console.warn('[JigModule] JIG 사용 이력 동기화 실패:', key, e);
        }).then(function () {
            if (_usageSyncQueue[key] === tail) delete _usageSyncQueue[key];
            _scheduleAutoOrder(); // 사용 횟수가 늘어 수명에 도달했으면 발주 자동 등록
        });
        _usageSyncQueue[key] = tail;
        return tail; // 실패는 위에서 경고로 남긴다 — 호출하는 쪽(실적 저장)은 막지 않는다
    }

    function _usageTargetForWork(work) {
        if (!work) return null;
        const line = _normalizeLine(work.line);
        if (!line) return null;
        const cvt = _getProductCvt(work.carModel, work.partName, line);
        const inputQty = Number(work.inputQty) || 0;
        if (!cvt || !inputQty) return null;
        const jig = _findJigForProduct(Storage.getAll(STORE) || [], work.carModel, work.partName, line);
        if (!jig) return null;
        const replacementDate = _latestReplacementDate(Storage.getAll(LOG_STORE) || [], jig.id);
        if (!_isOnOrAfterReplacement(work.date, replacementDate)) return null;
        const spindle = Math.ceil(inputQty / cvt);
        return {
            jigId: jig.id,
            date: work.date,
            useCount: _calcUseCount(spindle, line),
            note: `자동: SPINDLE ${_fmt(spindle)}개 (투입 ${_fmt(inputQty)} ÷ CVT ${cvt}) 1CYCLE=${line === 'A라인' ? A_LINE_CYCLE : B_LINE_CYCLE}`
        };
    }

    async function _doSyncUsageForWork(workId, work) {
        const existing = (Storage.getAll(LOG_STORE) || []).filter(function (l) {
            return l.source === 'auto_painting' && String(l.paintingWorkId || '') === workId;
        });
        const target = work ? _usageTargetForWork(work) : null;
        if (!target) {
            for (const log of existing) await Storage.remove(LOG_STORE, log.id);
            return;
        }
        const keep = existing[0];
        for (const log of existing.slice(1)) await Storage.remove(LOG_STORE, log.id);
        if (!keep) {
            await Storage.add(LOG_STORE, Object.assign({
                workType: '도장 작업',
                source: 'auto_painting',
                paintingWorkId: workId
            }, target));
            return;
        }
        if (keep.jigId !== target.jigId || keep.date !== target.date ||
            (Number(keep.useCount) || 0) !== target.useCount || keep.note !== target.note) {
            await Storage.update(LOG_STORE, keep.id, target);
        }
    }

    async function addUsageFromWork(work) {
        if (!work || !work.id) return;
        return _syncUsageForWork(work.id, work);
    }

    // JIG 횟수 계산에 쓰이는 칸 — 이 칸이 바뀐 수정만 이력을 다시 맞춘다.
    // (출하 처리 등 다른 칸만 바뀐 수정에서 당시 CVT 기준 이력을 건드리지 않기 위함)
    const _USAGE_FIELDS = ['inputQty', 'date', 'line', 'carModel', 'partName'];
    if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('storage:changed', function (ev) {
            const d = ev && ev.detail;
            if (!d || d.storeName !== DB.STORES.PAINTING_WORK) return;
            if (d.op === 'remove') {
                _syncUsageForWork(d.id, null);
                return;
            }
            if (d.op !== 'update' || !d.item) return;
            const prev = d.previous || {};
            const changed = _USAGE_FIELDS.some(function (f) { return String(prev[f] ?? '') !== String(d.item[f] ?? ''); });
            if (!changed) return;
            _syncUsageForWork(d.id, d.item);
        });
    }

    async function syncFromPaintingWork() {
        if (!_isAdminUser()) {
            UIUtils.toast('데이터 보정/재계산은 관리자만 실행할 수 있습니다.', 'warning');
            return;
        }
        UIUtils.confirm('도장 작업 실적 전체를 기준으로 JIG 자동 사용 이력을 재계산합니다.\n기존 자동 생성 이력은 삭제 후 재등록됩니다.\n교체일 이전 실적은 제외됩니다.\n계속하시겠습니까?', async () => {
            const oldLogs = (Storage.getAll(LOG_STORE) || []).filter(l => l.source === 'auto_painting');
            for (const log of oldLogs) await Storage.remove(LOG_STORE, log.id);
            const works = Storage.getAll(DB.STORES.PAINTING_WORK) || [];
            const jigs = Storage.getAll(STORE) || [];
            const resetLogs = Storage.getAll(LOG_STORE) || [];
            let added = 0;
            let skipped = 0;
            for (const work of works) {
                const line = _normalizeLine(work.line);
                const cvt = _getProductCvt(work.carModel, work.partName, line);
                const inputQty = Number(work.inputQty) || 0;
                if (!line || !cvt || !inputQty) { skipped++; continue; }
                const spindle = Math.ceil(inputQty / cvt);
                const jig = _findJigForProduct(jigs, work.carModel, work.partName, line);
                if (!jig) { skipped++; continue; }
                const replacementDate = _latestReplacementDate(resetLogs, jig.id);
                if (!_isOnOrAfterReplacement(work.date, replacementDate)) { skipped++; continue; }
                await Storage.add(LOG_STORE, {
                    jigId: jig.id,
                    date: work.date,
                    workType: '도장 작업',
                    useCount: _calcUseCount(spindle, line),
                    note: `자동: SPINDLE ${_fmt(spindle)}개 (투입 ${_fmt(inputQty)} ÷ CVT ${cvt}) 1CYCLE=${line === 'A라인' ? A_LINE_CYCLE : B_LINE_CYCLE}`,
                    source: 'auto_painting',
                    paintingWorkId: work.id
                });
                added++;
            }
            UIUtils.toast(`동기화 완료: ${added}건 등록 / ${skipped}건 스킵`, 'success');
            loadAll();
        });
    }

    if (typeof AuthModule !== 'undefined' && typeof AuthModule.registerNotifyCollector === 'function') {
        AuthModule.registerNotifyCollector('laser_jig', function () {
            return {
                list: _collectLaserJigLifeActions(),
                opts: {
                    logLabel: '도장 지그 조치 (레이져 품목)',
                    title: '도장 지그 수명 조치 필요 (레이져 품목)',
                    intro: '레이져 공정 품목에 쓰는 도장 지그의 수명이 90%에 도달했거나 초과했습니다. 도장 지그 수명관리에서 발주·조치를 진행해 주세요.',
                    idOf: function (r) { return String((r && r.id) || ''); },
                    formatLine: function (r) {
                        const pct = Math.min(100, _lifePct(r));
                        const manage = _derivedJigLife(r).manage || Number(r.maxCount) || 0;
                        return '- ' + (_jigCarKey(r) || '-') + ' / ' + (r.partName || '-') +
                            (r.line ? ' · ' + r.line : '') +
                            ' · 누적 ' + _fmt(r.usedCount || 0) +
                            (manage ? ' / 수명 ' + _fmt(manage) : '') +
                            ' · ' + pct.toFixed(0) + '%';
                    }
                }
            };
        });
    }

    return {
        init: render,
        renderMenu,
        renderHub,
        renderLifeStandardPage,
        render,
        renderMasterPage,
        renderHistoryPage,
        renderOrderingPage,
        switchView,
        loadAll,
        filterLine,
        filterStatus,
        filterLifeCar,
        renderJigMaster,
        renderLog,
        onCarModelChange,
        onMasterCarModelChange,
        onMasterCarFilterChange,
        filterMasterCar,
        recalcAllJigMasterLife,
        fixUnmatchedJigPartNames,
        autoRegisterActionOrders,
        autoOrderLifeActionJigs,
        getLifeActionJigs,
        getAllJigLife,
        toggleShowAsItems,
        onLogCarChange,
        resetLogFilter,
        openJigMasterModal,
        enableJigMasterEdit,
        recalcMasterLifeFromThickness,
        recalcMasterOrderQty,
        onIntegratedJigToggle,
        viewJigMasterPhoto,
        openAddModal,
        openEditModal,
        openBatchRegisterModal,
        filterBatchCar,
        updateRegisteredMaxCount,
        openBatchMergeModal,
        saveBatchMerge,
        saveBatch,
        openAddLogModal,
        saveJigMaster,
        saveNew,
        saveEdit,
        saveLog,
        saveLifeStandard,
        focusLifeStandardPasteZone,
        handleLifeStandardPaste,
        printLifeStandardPage,
        readJigMasterPhoto,
        pasteJigMasterPhoto,
        clearJigMasterPhoto,
        viewJigPhoto,
        viewResetPhoto,
        openHistoryModal,
        saveHistory,
        removeHistory,
        openOrderingModal,
        editOrdering,
        saveOrdering,
        removeOrdering,
        remove,
        removeLog,
        resetCount,
        uploadResetPhoto,
        confirmResetCount,
        addUsageFromWork,
        syncFromPaintingWork,
        openUsageHistory,
        savePreMesUsedCount,
        openPreMesBaselineBulkModal,
        filterPreMesBulkCar,
        saveBulkPreMesUsedCount,
        openTodayUseForecast
    };
})();
