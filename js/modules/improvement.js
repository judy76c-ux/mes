/**
 * 공정품질 - 개선활동
 * 현장 제안 접수부터 PDCA 진행, 효과/비용, 유지관리 점검까지 관리한다.
 */
var ImprovementActivityModule = (function() {
    const STORE = DB.STORES.PROD_IMPROVEMENT_ACTIVITIES;
    const STAGES = [
        { key: 'proposal', label: '제안 접수', icon: 'lightbulb' },
        { key: 'approve', label: '관리자 검토', icon: 'how_to_vote' },
        { key: 'plan', label: 'P 계획', icon: 'event_note' },
        { key: 'do', label: 'D 원인/실행', icon: 'psychology' },
        { key: 'check', label: 'C 결과/효과', icon: 'fact_check' },
        { key: 'act', label: 'A 유지관리', icon: 'autorenew' }
    ];
    const STATUS = {
        draft: '제안',
        reviewing: '검토중',
        approved: '승인',
        rejected: '반려',
        planning: '계획수립',
        running: '진행중',
        checking: '효과확인',
        maintaining: '유지관리',
        closed: '완료'
    };
    // 활동 분류 — suggestion: 개선제안 활동(현장 제안, 기존 데이터 포함) / quality: 품질개선 활동(품질 실적 WORST 연계)
    const TYPES = {
        suggestion: { label: '개선제안 활동', icon: 'emoji_objects', accent: '#2563eb', subtitle: '현장 제안·PDCA' },
        quality: { label: '품질개선 활동', icon: 'verified', accent: '#dc2626', subtitle: '품질 실적 WORST 개선' }
    };
    let state = { type: 'suggestion', status: '', stage: '', q: '', month: (new Date()).toISOString().slice(0, 7) };
    let _iaPastedFiles = [];   // 제안 등록 클립보드 이미지
    let _doIaPastedFiles = []; // D단계 실시사항 클립보드 이미지

    function _esc(v) {
        return String(v || '').replace(/[&<>"']/g, m => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
    }
    function _js(v) { return String(v || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }
    function _fmtDate(v) { return v || '-'; }
    function _all() { return (Storage.getAll(STORE) || []).sort((a, b) => (b.createdAt || b.date || '').localeCompare(a.createdAt || a.date || '')); }
    function _stageIndex(stage) { return Math.max(0, STAGES.findIndex(s => s.key === (stage || 'proposal'))); }
    function _stageLabel(stage) { return (STAGES.find(s => s.key === stage) || STAGES[0]).label; }
    function _statusLabel(status) { return STATUS[status] || status || '제안'; }
    function _badge(text, bg, color) {
        return `<span style="display:inline-flex;align-items:center;padding:3px 8px;border-radius:999px;background:${bg};color:${color};font-size:0.72rem;font-weight:800;white-space:nowrap;">${_esc(text)}</span>`;
    }
    function _typeOf(r) { return r && r.activityType === 'quality' ? 'quality' : 'suggestion'; }
    function _ofType(type) { return _all().filter(r => _typeOf(r) === type); }
    function _filtered() {
        const q = (state.q || '').toLowerCase();
        return _ofType(state.type).filter(r => {
            if (state.status && r.status !== state.status) return false;
            if (state.stage && r.pdcaStage !== state.stage) return false;
            if (!q) return true;
            const ref = r.qualityRef || {};
            return [r.title, r.proposer, r.process, r.problem, r.proposal, r.owner, ref.line, ref.defectType]
                .some(v => String(v || '').toLowerCase().includes(q));
        });
    }
    function _monthRows() {
        return _ofType('suggestion').filter(r => String(r.date || r.createdAt || '').slice(0, 7) === state.month);
    }
    function _summary(rows) {
        return {
            total: rows.length,
            approved: rows.filter(r => r.approval === 'approved').length,
            running: rows.filter(r => ['planning','running','checking','maintaining'].includes(r.status)).length,
            checking: rows.filter(r => r.status === 'checking').length,
            closed: rows.filter(r => r.status === 'closed').length
        };
    }

    function render(container) {
        state.type = AuthModule.guardTab('improvement-activity', state.type);
        const rows = _filtered();
        const monthRows = _monthRows();
        const sum = _summary(_ofType(state.type));
        container.innerHTML = _renderApplePage(rows, monthRows, sum);
        if (state.type === 'quality') { _renderQualityWorst(); _renderEffectBoard(); }
        return;
        container.innerHTML = `
            <div class="fade-in-up">
                <div class="page-toolbar" style="display:flex;justify-content:flex-start;gap:8px;margin-bottom:12px;">
                    <button class="btn btn-primary" onclick="ImprovementActivityModule.openProposalModal()">
                        <span class="material-symbols-outlined">add</span> 제안 등록
                    </button>

                </div>

                <div style="display:grid;grid-template-columns:repeat(4,minmax(150px,1fr));gap:12px;margin-bottom:14px;">
                    ${_stat('전체 제안', sum.total, '#3b82f6')}
                    ${_stat('승인 제안', sum.approved, '#10b981')}
                    ${_stat('진행 과제', sum.running, '#f97316')}
                    ${_stat('완료 과제', sum.closed, '#6366f1')}
                </div>

                <div class="card" style="margin-bottom:14px;">
                    <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                        <div>
                            <h3 style="margin:0;font-size:1rem;">이달의 제안 활동</h3>
                            <p style="margin:4px 0 0;color:var(--text-muted);font-size:0.82rem;">우수사원 선정 참고용 제안/승인/완료 집계</p>
                        </div>
                        <input type="month" class="form-input" style="width:150px;" value="${state.month}" onchange="ImprovementActivityModule.setMonth(this.value)">
                    </div>
                    <div class="card-body">${_rankHtml(monthRows)}</div>
                </div>

                <div class="filter-bar" style="gap:10px;flex-wrap:wrap;">
                    <div class="form-group"><label class="form-label">상태</label>
                        <select class="form-select" id="iaStatus" onchange="ImprovementActivityModule.setFilter('status',this.value)">
                            <option value="">전체 상태</option>
                            ${Object.keys(STATUS).map(k => `<option value="${k}" ${state.status===k?'selected':''}>${STATUS[k]}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group"><label class="form-label">PDCA 단계</label>
                        <select class="form-select" id="iaStage" onchange="ImprovementActivityModule.setFilter('stage',this.value)">
                            <option value="">전체 단계</option>
                            ${STAGES.map(s => `<option value="${s.key}" ${state.stage===s.key?'selected':''}>${s.label}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group" style="min-width:260px;"><label class="form-label">검색</label>
                        <input class="form-input" id="iaQ" value="${_esc(state.q)}" placeholder="제목, 작업자, 공정, 내용 검색" oninput="ImprovementActivityModule.setFilter('q',this.value)">
                    </div>
                </div>

                <div class="card">
                    <div class="card-header"><h3 style="margin:0;font-size:1rem;">개선활동 목록</h3></div>
                    <div class="card-body" style="padding:0;">
                        <div class="data-table-wrapper">
                            <table class="data-table">
                                <thead><tr>
                                    <th style="width:95px;">등록일</th><th>제안자</th><th>구분</th><th>제목/공정</th>
                                    <th>PDCA</th><th>찬성/반대</th><th>상태</th><th style="width:170px;">작업</th>
                                </tr></thead>
                                <tbody>${rows.length ? rows.map(_rowHtml).join('') : '<tr><td colspan="8" style="text-align:center;padding:32px;color:var(--text-muted);">등록된 개선활동이 없습니다.</td></tr>'}</tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>`;
    }

    function _renderApplePage(rows, monthRows, sum) {
        return `
            <div class="fade-in-up">
                <div class="mes-apple-menu-hero" style="margin-bottom:8px;">${ProdAppleMenu.strip(Object.keys(TYPES).filter(k => AuthModule.canAccessTab('improvement-activity', k)).map(k => ({
                    label: TYPES[k].label, icon: TYPES[k].icon, subtitle: TYPES[k].subtitle, accent: TYPES[k].accent,
                    active: state.type === k, onClick: `ImprovementActivityModule.setType('${k}')`
                })))}</div>
                <div style="display:flex;justify-content:flex-end;gap:6px;margin-bottom:14px;">
                    ${state.type === 'quality'
                        ? `<button class="btn btn-primary btn-sm" style="background:#dc2626;border-color:#dc2626;" onclick="ImprovementActivityModule.openQualityFromWorst({})"><span class="material-symbols-outlined">add_task</span> 품질개선 등록</button>`
                        : `<button class="btn btn-primary btn-sm" onclick="ImprovementActivityModule.openProposalModal()"><span class="material-symbols-outlined">add_task</span> 개선 등록</button>`}
                </div>

                <div style="display:grid;grid-template-columns:repeat(4,minmax(150px,1fr));gap:12px;margin-bottom:14px;">
                    ${state.type === 'quality' ? `
                    ${_stat('전체 과제', sum.total, '#dc2626')}
                    ${_stat('진행 과제', sum.running, '#f97316')}
                    ${_stat('효과 확인', sum.checking, '#8b5cf6')}
                    ${_stat('완료 과제', sum.closed, '#6366f1')}` : `
                    ${_stat('전체 제안', sum.total, '#3b82f6')}
                    ${_stat('승인 제안', sum.approved, '#10b981')}
                    ${_stat('진행 과제', sum.running, '#f97316')}
                    ${_stat('완료 과제', sum.closed, '#6366f1')}`}
                </div>

                ${state.type === 'quality' ? `
                <div id="iaEffectBoard"></div>
                <div class="card" style="margin-bottom:14px;">
                    <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                        <div>
                            <h3 style="margin:0;font-size:1rem;">품질 실적 WORST 개선 대상</h3>
                            <p style="margin:4px 0 0;color:var(--text-muted);font-size:0.82rem;">품질 실적의 라인별 불량 유형 WORST 항목입니다. [개선 등록]으로 품질개선 활동을 시작합니다.</p>
                        </div>
                        <input type="month" class="form-input" style="width:150px;" value="${state.month}" onchange="ImprovementActivityModule.setMonth(this.value)">
                    </div>
                    <div class="card-body" id="iaQualityWorst"><div style="color:var(--text-muted);font-size:0.85rem;">품질 실적을 불러오는 중…</div></div>
                </div>
                <div id="iaDefectAnalysis"></div>` : `
                <div class="card" style="margin-bottom:14px;">
                    <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                        <div>
                            <h3 style="margin:0;font-size:1rem;">이달의 개선 활동</h3>
                            <p style="margin:4px 0 0;color:var(--text-muted);font-size:0.82rem;">우수 제안과 진행 현황을 월 단위로 빠르게 확인합니다.</p>
                        </div>
                        <input type="month" class="form-input" style="width:150px;" value="${state.month}" onchange="ImprovementActivityModule.setMonth(this.value)">
                    </div>
                    <div class="card-body">${_rankHtml(monthRows)}</div>
                </div>`}

                <div class="filter-bar" style="gap:10px;flex-wrap:wrap;">
                    <div class="form-group"><label class="form-label">상태</label>
                        <select class="form-select" id="iaStatus" onchange="ImprovementActivityModule.setFilter('status',this.value)">
                            <option value="">전체 상태</option>
                            ${Object.keys(STATUS).map(k => `<option value="${k}" ${state.status===k?'selected':''}>${STATUS[k]}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group"><label class="form-label">PDCA 단계</label>
                        <select class="form-select" id="iaStage" onchange="ImprovementActivityModule.setFilter('stage',this.value)">
                            <option value="">전체 단계</option>
                            ${STAGES.map(s => `<option value="${s.key}" ${state.stage===s.key?'selected':''}>${s.label}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group" style="min-width:260px;"><label class="form-label">검색</label>
                        <input class="form-input" id="iaQ" value="${_esc(state.q)}" placeholder="${state.type === 'quality' ? '제목, 담당자, 라인, 불량유형 검색' : '제목, 작업자, 공정, 내용 검색'}" oninput="ImprovementActivityModule.setFilter('q',this.value)">
                    </div>
                </div>

                <div class="card">
                    <div class="card-header"><h3 style="margin:0;font-size:1rem;">${TYPES[state.type].label} 목록</h3></div>
                    <div class="card-body" style="padding:0;">
                        <div class="data-table-wrapper">
                            <table class="data-table">
                                <thead><tr>
                                    <th style="width:95px;">등록일</th><th>${state.type === 'quality' ? '담당자' : '제안자'}</th><th>${state.type === 'quality' ? 'WORST 항목' : '구분'}</th><th>제목/공정</th>
                                    <th>PDCA</th><th>찬성/반려</th><th>상태</th><th style="width:170px;">작업</th>
                                </tr></thead>
                                <tbody>${rows.length ? rows.map(_rowHtml).join('') : `<tr><td colspan="8" style="text-align:center;padding:32px;color:var(--text-muted);">등록된 ${TYPES[state.type].label}이 없습니다.</td></tr>`}</tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>`;
    }

    // ── 품질개선 활동: 품질 실적 라인별 WORST 연계 ─────────────────────────
    /** 품질 실적에서 넘어온 PPM 값을 %로 보여준다 */
    function _pctPpm(ppm) { return ((Number(ppm) || 0) / 10000).toFixed(2) + '%'; }
    function _period(ref) { return ref ? ref.periodText || `${ref.year}년 ${ref.month ? ref.month + '월' : '연간'}` : ''; }
    function _qualityRefKey(ref) {
        return [ref.year || '', ref.month || '', ref.line || '', ref.defectType || '', ref.part || ''].concat(ref.periodText ? [ref.periodText] : []).join('|');
    }
    /** WORST 항목에 연결된 품질개선 활동 (같은 년·월·라인·불량유형) */
    function findQualityActivity(ref) {
        if (!ref || !ref.line || !ref.defectType) return null;
        const key = _qualityRefKey(ref);
        return _ofType('quality').find(r => r.qualityRef && _qualityRefKey(r.qualityRef) === key) || null;
    }

    async function _renderQualityWorst() {
        const el = document.getElementById('iaQualityWorst');
        if (!el) return;
        try {
            if (typeof QualityPerformanceModule === 'undefined' && typeof Router !== 'undefined' && Router.ensureLazyLoaded) {
                await Router.ensureLazyLoaded('quality-performance');
            }
        } catch (e) { console.warn('[Improvement] 품질 실적 모듈 로드 실패:', e); }
        const box = document.getElementById('iaQualityWorst');
        if (!box) return;
        if (typeof QualityPerformanceModule === 'undefined' || typeof QualityPerformanceModule.getLineWorst !== 'function') {
            box.innerHTML = '<div style="color:var(--text-muted);font-size:0.85rem;">품질 실적을 불러올 수 없습니다.</div>';
            return;
        }
        const [y, m] = String(state.month || '').split('-').map(Number);
        const lines = QualityPerformanceModule.getLineWorst(y, m);
        // 품질 실적과 같은 불량 분석(분석 기준·정렬 선택)을 고른 월 기준으로 아래에 그린다
        if (typeof QualityPerformanceModule.renderDefectAnalysisInto === 'function') {
            QualityPerformanceModule.renderDefectAnalysisInto('iaDefectAnalysis', y, m);
        }
        box.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:12px;">${lines.map(g => `
            <div style="border:1px solid var(--border-color);border-top:3px solid ${g.color};border-radius:8px;padding:10px 12px;">
                <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px;font-size:0.82rem;">
                    <strong style="color:${g.color};">${_esc(g.line)} 불량 유형 WORST</strong>
                    <span style="color:var(--text-muted);white-space:nowrap;">${y}년 ${m}월 · 불량 ${UIUtils.formatNumber(g.defect)} · 불량률 ${_pctPpm(g.ppm)}</span>
                </div>
                <table style="width:100%;border-collapse:collapse;font-size:0.8rem;"><tbody>
                ${g.items.length ? g.items.map(it => {
                    const ref = { year: y, month: m, line: g.line, defectType: it.defectType, rank: it.rank, qty: it.qty, ppm: it.ppm, share: it.share };
                    const act = findQualityActivity(ref);
                    const refArg = _esc(JSON.stringify(ref));
                    return `<tr style="border-top:1px solid var(--border-color);">
                        <td style="padding:4px 6px;width:28px;text-align:center;font-weight:800;color:${it.rank === 1 ? 'var(--accent-red)' : 'var(--text-secondary)'};">${it.rank}</td>
                        <td style="padding:4px 6px;font-weight:700;white-space:nowrap;">${_esc(it.defectType)}</td>
                        <td style="padding:4px 6px;text-align:right;white-space:nowrap;color:var(--accent-red);font-weight:700;">${UIUtils.formatNumber(it.qty)}</td>
                        <td style="padding:4px 6px;text-align:right;white-space:nowrap;">${_pctPpm(it.ppm)}</td>
                        <td style="padding:4px 6px;text-align:right;white-space:nowrap;color:var(--text-muted);">${it.share.toFixed(1)}%</td>
                        <td style="padding:4px 6px;text-align:right;white-space:nowrap;width:1%;">${act
                            ? `<button class="btn btn-xs btn-outline" style="white-space:nowrap;min-width:72px;padding:3px 10px;font-size:0.75rem;border-radius:999px;" onclick="ImprovementActivityModule.openDetail('${_js(act.id)}')">${_esc(_statusLabel(act.status))}</button>`
                            : `<button class="btn btn-xs btn-primary" style="background:#dc2626;border-color:#dc2626;white-space:nowrap;min-width:72px;padding:3px 10px;font-size:0.75rem;border-radius:999px;" data-ref="${refArg}" onclick="ImprovementActivityModule.openQualityFromWorst(JSON.parse(this.getAttribute('data-ref')))">개선 등록</button>`}</td>
                    </tr>`;
                }).join('') : '<tr><td style="padding:10px;text-align:center;color:var(--text-muted);">불량 내역이 없습니다.</td></tr>'}
                </tbody></table>
            </div>`).join('')}</div>`;
    }

    /** 품질 실적 WORST 항목(ref)으로 품질개선 활동 등록 창을 연다. ref가 비어 있으면 직접 입력. */
    function openQualityFromWorst(ref) {
        ref = ref && ref.line ? ref : null;
        if (ref) {
            const existing = findQualityActivity(ref);
            if (existing) { openDetail(existing.id); return; }
        }
        const period = ref ? _period(ref) : '';
        openProposalModal('', {
            activityType: 'quality',
            qualityRef: ref,
            category: 'problem',
            process: ref ? ref.line : '',
            title: ref ? `${ref.line} ${ref.defectType} 불량 개선` : '',
            problem: ref ? `${period} ${ref.line} 불량 유형 WORST ${ref.rank}위 — ${ref.defectType} ${UIUtils.formatNumber(ref.qty)}건 (불량률 ${_pctPpm(ref.ppm)}, 라인 불량 중 ${Number(ref.share || 0).toFixed(1)}%)` : ''
        });
    }

    /** 품질 실적 분석 화면의 조건(라인·품명·불량유형)으로 품질개선 활동 등록 창을 연다 */
    function openQualityFromAnalysis(ref) {
        if (!ref || !ref.line || !ref.defectType) return;
        const existing = findQualityActivity(ref);
        if (existing) { openDetail(existing.id); return; }
        const target = [ref.line, ref.part].filter(Boolean).join(' ');
        const rate = ref.input > 0 ? (ref.qty / ref.input * 100).toFixed(2) + '%' : '-';
        openProposalModal('', {
            activityType: 'quality',
            qualityRef: ref,
            category: 'problem',
            process: ref.line,
            title: `${target} ${ref.defectType} 불량 개선`,
            problem: `${_period(ref)} ${target} — ${ref.defectType} ${UIUtils.formatNumber(ref.qty)}건 / 검사수량 ${UIUtils.formatNumber(ref.input)} (불량률 ${rate})`
        });
    }

    // ── 개선 효과 (대책 적용일 전후 4주 비교) ─────────────────────────────
    const EFFECT_LABELS = {
        noapply:  { label: '적용일 미입력', color: '#64748b' },
        nobase:   { label: '판정 불가',     color: '#64748b' },
        watching: { label: '관찰 중',       color: '#2563eb' },
        hold:     { label: '판정 보류',     color: '#a16207' },
        good:     { label: '효과 있음',     color: '#047857', next: '표준화한 뒤 완료 처리하세요.' },
        partial:  { label: '일부 효과',     color: '#c2410c', next: '추가 대책이 필요합니다.' },
        none:     { label: '효과 없음',     color: '#b91c1c', next: '원인을 다시 분석하세요.' }
    };
    const FINAL_EFFECTS = ['good', 'partial', 'none'];
    let _effectChart = null;
    function _pct(rate) { return (rate * 100).toFixed(2) + '%'; }
    function _change(e) {
        if (e.reduction == null) return '-';
        const v = Math.abs(e.reduction * 100).toFixed(1) + '%';
        return e.reduction > 0 ? `${v} 감소` : e.reduction < 0 ? `${v} 증가` : '변화 없음';
    }
    function _effectBadge(status) {
        const m = EFFECT_LABELS[status] || EFFECT_LABELS.noapply;
        return `<span style="display:inline-flex;padding:3px 10px;border-radius:999px;border:1px solid ${m.color};color:${m.color};font-size:.75rem;font-weight:800;white-space:nowrap;">${m.label}</span>`;
    }
    function _canWrite() {
        return typeof AuthModule === 'undefined' || !AuthModule.canWritePage || AuthModule.canWritePage('improvement-activity');
    }
    /** 품질 실적 모듈(지연 로드)과 검사 기록이 준비됐으면 true */
    async function _ensureEffectEngine() {
        try {
            if (typeof QualityPerformanceModule === 'undefined' && typeof Router !== 'undefined' && Router.ensureLazyLoaded) {
                await Router.ensureLazyLoaded('quality-performance');
            }
        } catch (e) { console.warn('[Improvement] 품질 실적 모듈 로드 실패:', e); }
        return typeof QualityPerformanceModule !== 'undefined' && typeof QualityPerformanceModule.getEffect === 'function'
            && QualityPerformanceModule.isEffectDataReady();
    }
    function _effectOf(r, cache) {
        return QualityPerformanceModule.getEffect(r.qualityRef, r.applyDate, { closedAt: r.closedAt, cache });
    }
    const _NOT_READY = '<div style="color:var(--text-muted);font-size:.85rem;">검사 기록을 아직 불러오는 중입니다. 잠시 후 다시 열어 주세요.</div>';

    async function _renderEffectBoard() {
        if (!document.getElementById('iaEffectBoard')) return;
        const ready = await _ensureEffectEngine();
        const el = document.getElementById('iaEffectBoard');
        if (!el) return;
        const wrap = body => `<div class="card" style="margin-bottom:14px;"><div class="card-header"><h3 style="margin:0;font-size:1rem;">개선 효과 현황</h3><p style="margin:4px 0 0;color:var(--text-muted);font-size:0.82rem;">대책 적용일 전 4주와 후 4주의 불량률을 비교합니다. 30% 이상 줄면 「효과 있음」입니다.</p></div><div class="card-body">${body}</div></div>`;
        if (!ready) { el.innerHTML = wrap(_NOT_READY); return; }
        const cache = {};
        const items = _ofType('quality').filter(r => r.status !== 'rejected' && r.qualityRef).map(r => ({ r, e: _effectOf(r, cache) }));
        const count = fn => items.filter(fn).length;
        const tiles = [
            ['대책 진행 중', count(x => x.e.status === 'noapply' && x.r.status !== 'closed'), '#f97316'],
            ['효과 확인 대기', count(x => ['watching', 'hold', 'nobase'].includes(x.e.status)), '#2563eb'],
            ['성공', count(x => x.e.status === 'good' && !x.e.recurrence), '#047857'],
            ['재대책 필요', count(x => ['partial', 'none'].includes(x.e.status)), '#c2410c'],
            ['재발 경고', count(x => x.e.recurrence), '#b91c1c']
        ].map(([label, n, color]) => `<div style="border:1px solid var(--border-color);border-top:3px solid ${color};border-radius:8px;padding:8px 12px;"><div style="font-size:1.3rem;font-weight:900;color:${n ? color : 'var(--text-muted)'};">${n}</div><div style="font-size:.76rem;color:var(--text-muted);">${label}</div></div>`).join('');
        const rows = items.filter(x => x.e.status !== 'noapply');
        const table = rows.length ? `<div class="data-table-wrapper" style="margin-top:12px;overflow-x:auto;"><table class="data-table data-table--content" style="width:max-content;table-layout:auto;font-size:.8rem;">
            <thead><tr>${['개선 과제', '적용일', '개선 전', '개선 후', '증감', '판정'].map(h => `<th style="white-space:nowrap;">${h}</th>`).join('')}</tr></thead>
            <tbody>${rows.sort((a, b) => String(b.r.applyDate).localeCompare(String(a.r.applyDate))).map(({ r, e }) => `<tr style="cursor:pointer;" onclick="ImprovementActivityModule.openDetail('${_esc(_js(r.id))}')">
                <td style="white-space:nowrap;font-weight:700;">${_esc(r.title)}</td>
                <td style="white-space:nowrap;">${_esc(r.applyDate)}</td>
                <td style="white-space:nowrap;text-align:right;">${e.before.input ? _pct(e.before.rate) : '-'}</td>
                <td style="white-space:nowrap;text-align:right;">${e.after.input ? _pct(e.after.rate) : '-'}</td>
                <td style="white-space:nowrap;text-align:right;font-weight:700;">${_change(e)}</td>
                <td style="white-space:nowrap;">${_effectBadge(e.status)}${e.status === 'watching' ? ` <span style="font-size:.74rem;color:var(--text-muted);">${e.daysLeft}일 남음</span>` : ''}${e.recurrence ? ' <strong style="color:#b91c1c;">재발 경고</strong>' : ''}${FINAL_EFFECTS.includes(e.status) && !r.effectSnapshot ? ' <span style="font-size:.74rem;color:var(--text-muted);">확정 전</span>' : ''}</td>
            </tr>`).join('')}</tbody></table></div>` : '<div style="margin-top:10px;font-size:.82rem;color:var(--text-muted);">대책 적용일이 입력된 과제가 없습니다. 과제의 D 실행 단계에서 적용일을 입력하세요.</div>';
        el.innerHTML = wrap(`<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;">${tiles}</div>${table}`);
    }

    async function _renderEffectPanel(id) {
        if (!document.getElementById('iaEffectPanel')) return;
        const ready = await _ensureEffectEngine();
        const el = document.getElementById('iaEffectPanel');
        const r = Storage.getById(STORE, id);
        if (!el || !r) return;
        if (_effectChart) { try { _effectChart.destroy(); } catch (e) {} _effectChart = null; }
        const wrap = body => `<div class="card"><div class="card-body"><h4 style="margin-top:0;">개선 효과 (자동 비교)</h4>${body}</div></div>`;
        if (!ready) { el.innerHTML = wrap(_NOT_READY); return; }
        const e = _effectOf(r, {});
        if (e.status === 'noapply') { el.innerHTML = wrap('<div style="color:var(--text-muted);font-size:.85rem;">D 실행 또는 C 점검 단계에서 <strong>대책 적용일</strong>을 입력하고 저장하면 전후 4주 불량률을 자동으로 비교합니다.</div>'); return; }
        const m = EFFECT_LABELS[e.status];
        const note = e.status === 'watching' ? `적용 후 4주가 지나지 않았습니다. ${e.daysLeft}일 뒤에 판정합니다. 아래는 중간 수치입니다.`
            : e.status === 'hold' ? '적용 후 생산량이 적어 아직 판정할 수 없습니다. 데이터가 더 쌓이면 판정합니다.'
            : e.status === 'nobase' ? '적용일 전 4주에 이 불량 기록이 없어 비교할 수 없습니다. 적용일을 확인하세요.'
            : e.recurrence ? '효과를 본 뒤 다시 나빠졌습니다. 대책이 유지되는지 확인하세요.'
            : m.next;
        const box = (title, x, from, to) => `<div style="border:1px solid var(--border-color);border-radius:8px;padding:10px 14px;">
            <div style="font-size:.76rem;color:var(--text-muted);">${title} (${from} ~ ${to < from ? from : to})</div>
            <div style="font-size:1.3rem;font-weight:900;">${x.input ? _pct(x.rate) : '-'}</div>
            <div style="font-size:.76rem;color:var(--text-secondary);">불량 ${UIUtils.formatNumber(x.defect)} / 검사 ${UIUtils.formatNumber(x.input)}</div></div>`;
        const snap = r.effectSnapshot;
        el.innerHTML = wrap(`
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px;">${_effectBadge(e.status)}<strong>${_change(e)}</strong><span style="font-size:.82rem;color:var(--text-secondary);">${note}</span></div>
            ${e.recurrence ? `<div style="padding:8px 12px;border:1px solid #fca5a5;background:rgba(220,38,38,.08);color:#b91c1c;border-radius:8px;font-size:.84rem;margin-bottom:10px;"><strong>재발 경고</strong> — 최근 4주(${e.recurrence.from} ~ ${e.recurrence.to}) 불량률이 ${_pct(e.recurrence.rate)}로 다시 올라왔습니다.</div>` : ''}
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;">${box('개선 전', e.before, e.beforeFrom, e.beforeTo)}${box('개선 후', e.after, e.afterFrom, e.afterTo)}</div>
            ${e.side.length ? `<div style="margin-top:8px;font-size:.82rem;color:#c2410c;"><strong>다른 불량 증가:</strong> ${e.side.map(x => `${_esc(x.type)} ${_pct(x.before)} → ${_pct(x.after)}`).join(' · ')}</div>` : ''}
            <div style="font-size:.76rem;color:var(--text-muted);margin:10px 0 4px;">주별 ${_esc(r.qualityRef.defectType)} 불량률 — 빨간 점선이 대책 적용일</div>
            <div style="position:relative;height:200px;"><canvas id="iaEffectChart"></canvas></div>
            ${FINAL_EFFECTS.includes(e.status) ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px;">
                <span style="font-size:.78rem;color:var(--text-muted);">${snap ? `${_esc(String(snap.judgedAt).slice(0, 10))} 확정: ${(EFFECT_LABELS[snap.status] || {}).label || ''}` : '판정을 확정하면 결과가 과제에 저장되고 게시판에 업무알림이 등록됩니다.'}</span>
                ${_canWrite() ? `<button class="btn btn-sm btn-primary" id="iaConfirmEffect" onclick="ImprovementActivityModule.confirmEffect('${_esc(_js(id))}')">${snap ? '다시 확정' : '판정 확정'}</button>` : ''}
            </div>` : ''}`);
        const canvas = document.getElementById('iaEffectChart');
        if (!canvas || typeof Chart === 'undefined') return;
        const split = e.weeks.findIndex(w => w.isAfter);
        _effectChart = new Chart(canvas, {
            type: 'bar',
            data: { labels: e.weeks.map(w => w.label), datasets: [{ label: '불량률(%)', data: e.weeks.map(w => w.input ? Number((w.rate * 100).toFixed(2)) : null),
                backgroundColor: e.weeks.map(w => w.isAfter ? 'rgba(4,120,87,0.65)' : 'rgba(100,116,139,0.55)'), borderRadius: 3 }] },
            options: { responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false }, tooltip: { callbacks: { afterBody: items => { const w = e.weeks[items[0].dataIndex]; return `불량 ${w.defect} / 검사 ${w.input}`; } } } },
                scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { callback: v => v + '%' } } } },
            plugins: [{ id: 'applyLine', afterDraw(chart) {
                if (split <= 0) return;
                const { ctx, chartArea, scales } = chart;
                const x = (scales.x.getPixelForValue(split - 1) + scales.x.getPixelForValue(split)) / 2;
                ctx.save(); ctx.setLineDash([5, 4]); ctx.strokeStyle = '#dc2626'; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.moveTo(x, chartArea.top); ctx.lineTo(x, chartArea.bottom); ctx.stroke(); ctx.restore();
            } }]
        });
    }

    let _confirming = false;
    async function confirmEffect(id) {
        if (_confirming || !_canWrite()) return; // 연타하면 알림이 두 번 등록된다
        _confirming = true;
        try {
            if (!(await _ensureEffectEngine())) { UIUtils.toast('검사 기록을 아직 불러오는 중입니다.', 'warning'); return; }
            const old = Storage.getById(STORE, id); if (!old) return;
            // 화면에 입력 중인 내용도 함께 저장한다
            const { patch } = _getPdcaPatch(old);
            const r = { ...old, ...patch };
            const e = _effectOf(r, {});
            if (!FINAL_EFFECTS.includes(e.status)) { UIUtils.toast('바뀐 적용일로는 아직 판정할 수 없습니다.', 'warning'); return; }
            const label = EFFECT_LABELS[e.status].label;
            const text = `${label} — ${r.qualityRef.defectType} 불량률 ${_pct(e.before.rate)} → ${_pct(e.after.rate)} (${_change(e)}, 적용일 ${r.applyDate})`;
            patch.effectSnapshot = { status: e.status, applyDate: r.applyDate, before: e.before, after: e.after, reduction: e.reduction, judgedAt: new Date().toISOString() };
            if (!r.effect) patch.effect = text;
            await Storage.update(STORE, id, patch);
            try {
                const user = typeof AuthModule !== 'undefined' ? AuthModule.getCurrentUser() : null;
                await Storage.add(DB.STORES.BOARD_POSTS, {
                    id: Storage.generateId ? Storage.generateId() : `notif_${Date.now()}`,
                    category: '업무알림',
                    title: `[개선활동] 효과 판정: ${label} — ${r.title}`,
                    content: `${r.owner || r.proposer || '담당자'}님, 개선활동의 효과 판정이 확정되었습니다.

제목: ${r.title}
${text}
다음 조치: ${EFFECT_LABELS[e.status].next}`,
                    author: user?.name || '관리자',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                    replies: []
                });
                UIUtils.toast('판정을 확정하고 게시판에 알림을 등록했습니다.', 'success');
            } catch (err) {
                console.warn('알림 등록 실패:', err);
                UIUtils.toast('판정은 저장했지만 알림 등록에 실패했습니다.', 'warning');
            }
            _refreshHost();
            openDetail(id);
        } finally {
            _confirming = false;
        }
    }

    function setType(type) {
        state.type = TYPES[type] ? type : 'suggestion';
        state.status = ''; state.stage = '';
        render(document.getElementById('contentArea'));
    }

    function _stat(label, value, color) {
        return `<div class="stat-card" style="border-top:4px solid ${color};"><div class="stat-card-value">${UIUtils.formatNumber(value)}</div><div class="stat-card-label">${label}</div></div>`;
    }
    function _rankHtml(rows) {
        const map = {};
        rows.forEach(r => {
            const name = r.proposer || '미지정';
            if (!map[name]) map[name] = { proposed: 0, approved: 0, closed: 0, score: 0 };
            map[name].proposed++;
            if (r.approval === 'approved') map[name].approved++;
            if (r.status === 'closed') map[name].closed++;
            map[name].score += 1 + (r.approval === 'approved' ? 2 : 0) + (r.status === 'closed' ? 3 : 0);
        });
        const ranks = Object.entries(map).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.score - a.score || b.proposed - a.proposed).slice(0, 5);
        if (!ranks.length) return '<div style="color:var(--text-muted);font-size:0.9rem;">해당 월 제안 활동이 없습니다.</div>';
        return `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;">${ranks.map((r,i)=>`
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:12px;background:${i===0?'rgba(59,130,246,0.08)':'white'};">
                <div style="font-size:0.78rem;color:var(--text-muted);">#${i+1} · 점수 ${r.score}</div>
                <div style="font-weight:900;margin:4px 0;">${_esc(r.name)}</div>
                <div style="font-size:0.8rem;color:var(--text-secondary);">제안 ${r.proposed} / 승인 ${r.approved} / 완료 ${r.closed}</div>
            </div>`).join('')}</div>`;
    }
    function _rowHtml(r) {
        const votes = r.votes || { agree: 0, disagree: 0 };
        return `<tr>
            <td>${_fmtDate(r.date)}</td>
            <td><strong>${_esc(r.proposer || '-')}</strong>${r.recipient ? `<div style="font-size:0.75rem;color:var(--text-muted);">→ ${_esc(r.recipient)}</div>` : ''}</td>
            <td>${_typeOf(r) === 'quality'
                ? (r.qualityRef
                    ? `${_badge(r.qualityRef.line || '-', 'rgba(220,38,38,.12)', '#b91c1c')}<div style="font-size:0.75rem;margin-top:2px;"><strong>${_esc(r.qualityRef.defectType || '-')}</strong> <span style="color:var(--text-muted);">${_period(r.qualityRef)}${r.qualityRef.rank ? ' WORST ' + r.qualityRef.rank : ''}</span></div>${r.qualityRef.part ? `<div style="font-size:0.75rem;color:var(--text-muted);">${_esc(r.qualityRef.part)}</div>` : ''}`
                    : _badge('품질개선', 'rgba(220,38,38,.12)', '#b91c1c'))
                : (r.category === 'proposal' ? _badge('개선제안','rgba(16,185,129,.12)','#047857') : _badge('문제점','rgba(239,68,68,.12)','#b91c1c'))}</td>
            <td><strong>${_esc(r.title || '-')}</strong><div style="font-size:0.78rem;color:var(--text-muted);">${_esc(r.process || '-')}</div></td>
            <td>${_pdcaMini(r.pdcaStage, r)}</td>
            <td><span style="color:var(--accent-green);font-weight:800;">${votes.agree||0}</span> / <span style="color:var(--accent-red);font-weight:800;">${votes.disagree||0}</span></td>
            <td>${_statusBadge(r)}</td>
            <td style="white-space:nowrap;">
                <button class="btn btn-sm btn-outline" onclick="ImprovementActivityModule.openDetail('${_js(r.id)}')">상세</button>
                <button class="btn btn-sm btn-secondary" onclick="ImprovementActivityModule.openProposalModal('${_js(r.id)}')">수정</button>
                <button class="btn btn-sm btn-danger" onclick="ImprovementActivityModule.remove('${_js(r.id)}')">삭제</button>
            </td>
        </tr>`;
    }
    function _statusBadge(r) {
        if (r.status === 'rejected') return _badge('반려','rgba(239,68,68,.12)','#b91c1c');
        if (r.status === 'closed') return _badge('완료','rgba(99,102,241,.12)','#4338ca');
        if (r.approval === 'approved') return _badge(_statusLabel(r.status),'rgba(16,185,129,.12)','#047857');
        return _badge(_statusLabel(r.status),'rgba(59,130,246,.12)','#1d4ed8');
    }
    const PDCA_STEPS = [
        { key: 'plan',  label: 'P 계획', status: 'planning',    color: '#3b82f6' },
        { key: 'do',    label: 'D 실행', status: 'running',     color: '#8b5cf6' },
        { key: 'check', label: 'C 점검', status: 'checking',    color: '#f97316' },
        { key: 'act',   label: 'A 조치', status: 'maintaining', color: '#10b981' }
    ];

    function _pdcaMini(stage, r) {
        const idx = PDCA_STEPS.findIndex(s => s.key === stage);
        // 단계별 담당자: P→수신관리자, D→실행업무자, C→수신관리자, A→제안자
        const persons = r ? [
            r.recipient || '',
            r.owner || '',
            r.recipient || '',
            r.proposer || ''
        ] : ['','','',''];
        return `<div style="display:flex;gap:4px;align-items:flex-end;">${
            PDCA_STEPS.map((s, i) => {
                const done = i < idx && idx >= 0;
                const active = i === idx && idx >= 0;
                const bg = done ? s.color : active ? s.color : '#e5e7eb';
                const color = (done || active) ? 'white' : '#64748b';
                const name = persons[i];
                return `<div style="display:flex;flex-direction:column;align-items:center;gap:2px;">
                    <span style="font-size:0.6rem;color:${(done||active)?s.color:'var(--text-muted)'};white-space:nowrap;max-width:44px;overflow:hidden;text-overflow:ellipsis;" title="${_esc(name)}">${_esc(name)}</span>
                    <span title="${s.label}${name?' — '+name:''}" style="width:22px;height:22px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:0.68rem;font-weight:800;background:${bg};color:${color};">${s.label[0]}</span>
                </div>`;
            }).join('')
        }</div>`;
    }

    function setFilter(key, value) { state[key] = value; render(document.getElementById('contentArea')); }
    function setMonth(value) { state.month = value || state.month; render(document.getElementById('contentArea')); }

    function _peopleList() {
        const users = typeof AuthModule !== 'undefined' ? (AuthModule.getUsers() || []) : [];
        return users
            .filter(u => u.active !== false && u.displayName)
            .map(u => ({ id: u.id, name: u.displayName, personKey: `user:${u.id}`, roleLabel: u.role || '', deptText: '' }))
            .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
    }

    function _personOptions(selectedName = '', selectedRole = '') {
        const people = _peopleList();
        const selectedKey = people.find(p => p.name === selectedName && (!selectedRole || p.roleLabel === selectedRole))?.personKey || '';
        const legacy = selectedName && !selectedKey
            ? `<option value="legacy:${_esc(selectedName)}" selected>${_esc(selectedName)} (기존 등록명)</option>`
            : '';
        return `<option value="">제안자 선택</option>` + legacy + people.map(p => `
            <option value="${_esc(p.personKey)}" ${selectedKey === p.personKey ? 'selected' : ''}>
                ${_esc(p.name)} (${_esc(p.roleLabel)}${p.deptText ? ' · ' + _esc(p.deptText) : ''})
            </option>`).join('');
    }

    function selectPerson(key) {
        // Selection is kept as the registered proposer only.
    }

    function _recipientOptions(selectedKey = '') {
        const people = _peopleList();
        return `<option value="">수신자 선택 (선택사항)</option>` + people.map(p => `
            <option value="${_esc(p.personKey)}" ${selectedKey === p.personKey ? 'selected' : ''}>
                ${_esc(p.name)} (${_esc(p.roleLabel)}${p.deptText ? ' · ' + _esc(p.deptText) : ''})
            </option>`).join('');
    }

    function _form(r = {}) {
        const isQuality = _typeOf(r) === 'quality';
        const ref = r.qualityRef || null;
        return `<div style="display:grid;gap:12px;">
            ${isQuality ? `<div style="padding:10px 14px;background:rgba(220,38,38,0.06);border:1px solid #fecaca;border-radius:8px;font-size:0.85rem;">
                <strong style="color:#b91c1c;">품질개선 활동</strong> — ${ref
                    ? `품질 실적 ${_period(ref)} <strong>${_esc(ref.line)}${ref.part ? ' · ' + _esc(ref.part) : ''}</strong>${ref.rank ? ` 불량 유형 WORST ${ref.rank}위` : ''} <strong>${_esc(ref.defectType)}</strong> (${UIUtils.formatNumber(ref.qty)}건 · 불량률 ${_pctPpm(ref.ppm)})`
                    : '품질 실적 WORST 항목과 연결하지 않은 품질개선 과제입니다.'}
                <div style="margin-top:4px;font-size:0.78rem;color:var(--text-muted);">품질개선 활동은 관리자 검토 없이 P 계획 단계부터 진행합니다.</div>
            </div>` : ''}
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group"><label class="form-label">등록일</label><input type="date" class="form-input" id="iaDate" value="${r.date || UIUtils.today()}"></div>
                ${isQuality
                    ? `<input type="hidden" id="iaCategory" value="problem"><div class="form-group"><label class="form-label">구분</label><input class="form-input" value="품질개선 활동" readonly style="background:var(--bg-secondary);"></div>`
                    : `<div class="form-group"><label class="form-label">구분</label><select class="form-select" id="iaCategory"><option value="problem" ${r.category==='problem'?'selected':''}>문제점</option><option value="proposal" ${r.category==='proposal'?'selected':''}>개선제안</option></select></div>`}
                <div class="form-group"><label class="form-label">${isQuality ? '담당자' : '제안자'} <span style="color:var(--accent-red)">*</span></label><select class="form-select" id="iaProposer" onchange="ImprovementActivityModule.selectPerson(this.value)">${_personOptions(r.proposer || '', r.proposerRole || '')}</select></div>
                <div class="form-group"><label class="form-label">수신자 (관리자)</label><select class="form-select" id="iaRecipient">${_recipientOptions(r.recipientRef || '')}</select></div>
                <div class="form-group"><label class="form-label">공정/위치</label><input class="form-input" id="iaProcess" value="${_esc(r.process||'')}" placeholder="문제 발생 공정 또는 위치"></div>
                <div class="form-group"><label class="form-label">제목</label><input class="form-input" id="iaTitle" value="${_esc(r.title||'')}" placeholder="개선활동 제목"></div>
            </div>
            <div class="form-group"><label class="form-label">문제점</label><textarea class="form-textarea" id="iaProblem" rows="4" placeholder="현장 문제, 낭비, 불편, 품질 위험 등을 입력">${_esc(r.problem||'')}</textarea></div>
            <div class="form-group"><label class="form-label">개선 제안/아이디어</label><textarea class="form-textarea" id="iaProposal" rows="4" placeholder="개선 아이디어, 기대효과를 입력">${_esc(r.proposal||'')}</textarea></div>
            <div class="form-group"><label class="form-label">사진 첨부</label>
                <input type="file" class="form-input" id="iaPhotos" accept="image/*" multiple>
                <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;">기존 사진 ${r.photos ? r.photos.length : 0}개. 새 사진을 선택하거나 아래 영역에 Ctrl+V로 붙여넣으면 추가됩니다.</div>
                <div id="iaPasteZone" tabindex="0"
                     style="min-height:60px;border:2px dashed var(--border-color);border-radius:8px;margin-top:8px;padding:12px 16px;color:var(--text-muted);font-size:0.85rem;cursor:pointer;outline:none;display:flex;flex-wrap:wrap;gap:8px;align-items:center;"
                     onclick="document.getElementById('iaPasteZone').focus()"
                     onfocus="this.style.borderColor='var(--accent-blue)'"
                     onblur="this.style.borderColor='var(--border-color)'">
                    <span id="iaPasteHint" style="pointer-events:none;">여기를 클릭 후 Ctrl+V로 스크린샷 붙여넣기</span>
                </div>
            </div>
        </div>`;
    }
    function _iaPasteHandler(e) {
        const items = e.clipboardData && e.clipboardData.items;
        if (!items) return;
        let added = 0;
        for (let i = 0; i < items.length; i++) {
            if (items[i].type.startsWith('image/')) {
                const blob = items[i].getAsFile();
                if (!blob) continue;
                const ts = Date.now() + added;
                const file = new File([blob], `clipboard_${ts}.png`, { type: blob.type || 'image/png' });
                _iaPastedFiles.push(file);
                added++;
                const reader = new FileReader();
                reader.onload = function(ev) {
                    const zone = document.getElementById('iaPasteZone');
                    if (!zone) return;
                    const hint = document.getElementById('iaPasteHint');
                    if (hint) hint.style.display = 'none';
                    const thumb = document.createElement('div');
                    thumb.style.cssText = 'position:relative;display:inline-block;';
                    const img = document.createElement('img');
                    img.src = ev.target.result;
                    img.style.cssText = 'height:64px;width:auto;border-radius:4px;border:1px solid var(--border-color);object-fit:cover;';
                    const rmBtn = document.createElement('button');
                    rmBtn.type = 'button';
                    rmBtn.textContent = '×';
                    rmBtn.style.cssText = 'position:absolute;top:-4px;right:-4px;width:18px;height:18px;border-radius:50%;background:#ef4444;color:#fff;border:none;cursor:pointer;font-size:12px;line-height:18px;padding:0;text-align:center;';
                    const fileRef = file;
                    rmBtn.onclick = function() {
                        const idx = _iaPastedFiles.indexOf(fileRef);
                        if (idx !== -1) _iaPastedFiles.splice(idx, 1);
                        thumb.remove();
                        if (!document.querySelectorAll('#iaPasteZone img').length) {
                            const h = document.getElementById('iaPasteHint');
                            if (h) h.style.display = '';
                        }
                    };
                    thumb.appendChild(img);
                    thumb.appendChild(rmBtn);
                    zone.appendChild(thumb);
                };
                reader.readAsDataURL(blob);
            }
        }
        if (added) e.preventDefault();
    }

    // preset: 새 등록 시 미리 채울 값 (품질개선 활동: activityType·qualityRef 등)
    let _pendingPreset = null;
    function openProposalModal(id = '', preset) {
        _iaPastedFiles = [];
        const r = id ? (Storage.getById(STORE, id) || {}) : Object.assign({}, preset || {});
        _pendingPreset = id ? null : (preset || null);
        const isQuality = _typeOf(r) === 'quality';
        const title = id ? (isQuality ? '품질개선 활동 수정' : '개선활동 수정') : (isQuality ? '품질개선 활동 등록' : '개선활동 제안 등록');
        UIUtils.showModal(title, _form(r), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="ImprovementActivityModule.saveProposal('${_js(id)}')">저장</button>`, 'xl');
        setTimeout(() => {
            document.addEventListener('paste', _iaDocPasteHandler);
        }, 50);
    }

    function _iaDocPasteHandler(e) {
        const zone = document.getElementById('iaPasteZone');
        if (!zone) { document.removeEventListener('paste', _iaDocPasteHandler); return; }
        _iaPasteHandler(e);
    }

    // D단계 사진 붙여넣기
    function _doIaPasteHandler(e) {
        const items = e.clipboardData && e.clipboardData.items;
        if (!items) return;
        let added = 0;
        for (let i = 0; i < items.length; i++) {
            if (items[i].type.startsWith('image/')) {
                const blob = items[i].getAsFile();
                if (!blob) continue;
                const file = new File([blob], `do_clipboard_${Date.now() + added}.png`, { type: blob.type || 'image/png' });
                _doIaPastedFiles.push(file);
                added++;
                const reader = new FileReader();
                reader.onload = function(ev) {
                    const zone = document.getElementById('iaDoPhotoZone');
                    if (!zone) return;
                    const hint = document.getElementById('iaDoPhotoHint');
                    if (hint) hint.style.display = 'none';
                    const thumb = document.createElement('div');
                    thumb.style.cssText = 'position:relative;display:inline-block;';
                    const img = document.createElement('img');
                    img.src = ev.target.result;
                    img.style.cssText = 'height:64px;width:auto;border-radius:4px;border:1px solid var(--border-color);object-fit:cover;';
                    const rmBtn = document.createElement('button');
                    rmBtn.type = 'button'; rmBtn.textContent = '×';
                    rmBtn.style.cssText = 'position:absolute;top:-4px;right:-4px;width:18px;height:18px;border-radius:50%;background:#ef4444;color:#fff;border:none;cursor:pointer;font-size:12px;line-height:18px;padding:0;text-align:center;';
                    const fileRef = file;
                    rmBtn.onclick = function() {
                        const idx = _doIaPastedFiles.indexOf(fileRef);
                        if (idx !== -1) _doIaPastedFiles.splice(idx, 1);
                        thumb.remove();
                        if (!document.querySelectorAll('#iaDoPhotoZone img').length) {
                            const h = document.getElementById('iaDoPhotoHint');
                            if (h) h.style.display = '';
                        }
                    };
                    thumb.appendChild(img); thumb.appendChild(rmBtn);
                    zone.appendChild(thumb);
                };
                reader.readAsDataURL(blob);
            }
        }
        if (added) e.preventDefault();
    }
    function _doIaDocPasteHandler(e) {
        const zone = document.getElementById('iaDoPhotoZone');
        if (!zone) { document.removeEventListener('paste', _doIaDocPasteHandler); return; }
        _doIaPasteHandler(e);
    }
    async function _readPhotos(input) {
        const files = Array.from(input?.files || []);
        if (!files.length) return [];
        const results = [];
        for (const file of files) {
            try {
                const url = await ApiClient.uploadPhoto(file, 'improvement');
                results.push({ name: file.name, url });
            } catch (e) {
                UIUtils.toast(`사진 업로드 실패: ${file.name} — ${e.message}`, 'error');
            }
        }
        return results;
    }
    async function saveProposal(id = '') {
        document.removeEventListener('paste', _iaDocPasteHandler);
        const old = id ? Storage.getById(STORE, id) : (_pendingPreset || {});
        const isNew = !id;
        const activityType = _typeOf(old);
        const photos = await _readPhotos(document.getElementById('iaPhotos'));
        const pastedPhotos = [];
        for (const file of _iaPastedFiles) {
            try {
                const url = await ApiClient.uploadPhoto(file, 'improvement');
                pastedPhotos.push({ name: file.name, url });
            } catch (e) {
                UIUtils.toast(`붙여넣기 사진 업로드 실패: ${e.message}`, 'error');
            }
        }
        _iaPastedFiles = [];
        const personKey = document.getElementById('iaProposer').value;
        const person = _peopleList().find(p => p.personKey === personKey);
        const legacyName = personKey.startsWith('legacy:') ? personKey.replace(/^legacy:/, '') : '';
        const recipientKey = document.getElementById('iaRecipient')?.value || '';
        const recipient = _peopleList().find(p => p.personKey === recipientKey);
        const data = {
            date: document.getElementById('iaDate').value || UIUtils.today(),
            category: document.getElementById('iaCategory').value,
            proposer: person?.name || legacyName,
            proposerRole: person?.roleLabel || (legacyName ? old.proposerRole || '' : ''),
            proposerRef: personKey,
            recipientRef: recipientKey,
            recipient: recipient?.name || '',
            recipientRole: recipient?.roleLabel || '',
            department: '',
            process: document.getElementById('iaProcess').value.trim(),
            title: document.getElementById('iaTitle').value.trim(),
            problem: document.getElementById('iaProblem').value.trim(),
            proposal: document.getElementById('iaProposal').value.trim(),
            photos: [...(old.photos || []), ...photos, ...pastedPhotos],
            // 품질개선 활동은 WORST 개선 과제라 검토·투표 없이 P 계획부터 시작한다
            status: old.status || (activityType === 'quality' ? 'planning' : 'reviewing'),
            approval: old.approval || (activityType === 'quality' ? 'approved' : 'pending'),
            pdcaStage: old.pdcaStage || (activityType === 'quality' ? 'plan' : 'proposal'),
            votes: old.votes || { agree: 0, disagree: 0 },
            activityType,
            qualityRef: old.qualityRef || null,
            createdAt: old.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        if (!data.title || !data.proposer) { UIUtils.toast(`제목과 ${activityType === 'quality' ? '담당자' : '제안자'}를 입력하세요.`, 'warning'); return; }
        if (isNew && activityType === 'quality' && data.qualityRef && findQualityActivity(data.qualityRef)) {
            UIUtils.toast('이 WORST 항목에는 이미 품질개선 활동이 있습니다.', 'warning'); return;
        }
        if (id) await Storage.update(STORE, id, data); else await Storage.add(STORE, data);
        _pendingPreset = null;
        UIUtils.closeModal();
        UIUtils.toast(activityType === 'quality' ? '품질개선 활동이 등록되었습니다.' : '개선활동 제안이 저장되었습니다.', 'success');
        _refreshHost();
    }

    // 품질 실적 화면에서 등록한 경우 그 화면을, 아니면 개선활동 화면을 다시 그린다
    function _refreshHost() {
        const page = (typeof Router !== 'undefined' && Router.getCurrentPage) ? Router.getCurrentPage() : '';
        if (page === 'quality-performance' && typeof QualityPerformanceModule !== 'undefined' && QualityPerformanceModule.search) {
            QualityPerformanceModule.search();
            return;
        }
        if (!page || page === 'improvement-activity') render(document.getElementById('contentArea'));
    }

    function _ownerOptions(selected) {
        const people = _peopleList();
        return `<option value="">담당자 선택</option>` +
            people.map(p => `<option value="${_esc(p.name)}" ${p.name === selected ? 'selected' : ''}>${_esc(p.name)}${p.deptText ? ' · ' + _esc(p.deptText) : ''}</option>`).join('');
    }

    function openDetail(id) {
        const r = Storage.getById(STORE, id);
        if (!r) return;
        const votes = r.votes || { agree: 0, disagree: 0 };
        const isApproved = r.approval === 'approved';
        const isRejected = r.approval === 'rejected';
        const footerBtns = `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">닫기</button>`;

        UIUtils.showModal('개선활동 상세', `
            <div style="display:grid;gap:14px;">
                <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap;">
                    <div><h3 style="margin:0 0 6px;">${_esc(r.title)}</h3>
                        <div style="color:var(--text-muted);font-size:0.85rem;">${_esc(r.proposer)} · ${_esc(r.process||'-')} · ${_fmtDate(r.date)}${r.recipient ? ` · 수신: ${_esc(r.recipient)}` : ''}</div>
                    </div>
                    <div>${_statusBadge(r)}</div>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                    <div class="card"><div class="card-body"><h4 style="margin-top:0;">문제점</h4><div style="white-space:pre-wrap;">${_esc(r.problem||'-')}</div></div></div>
                    <div class="card"><div class="card-body"><h4 style="margin-top:0;">개선제안</h4><div style="white-space:pre-wrap;">${_esc(r.proposal||'-')}</div></div></div>
                </div>
                ${_photosHtml(r.photos)}
                ${!isRejected && !isApproved ? `<div class="card"><div class="card-body">
                    <h4 style="margin-top:0;">관리자 검토</h4>
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <button class="btn btn-sm btn-primary" onclick="ImprovementActivityModule.setApproval('${_js(id)}','approved')">찬성 승인</button>
                        <button class="btn btn-sm btn-danger" onclick="ImprovementActivityModule.setApproval('${_js(id)}','rejected')">반려</button>
                    </div>
                </div></div>` : ''}
                ${isApproved && _typeOf(r) === 'quality' && r.qualityRef ? '<div id="iaEffectPanel"></div>' : ''}
                ${isApproved ? _pdcaForm(r) : ''}
            </div>`, footerBtns, 'xxl');
        _renderEffectPanel(id);
        if (r.pdcaStage === 'do') {
            _doIaPastedFiles = [];
            setTimeout(() => { document.addEventListener('paste', _doIaDocPasteHandler); }, 50);
        }
    }

    function _photosHtml(photos = []) {
        if (!photos.length) return '';
        const imgs = photos.map(p => {
            const src = p.url ? ApiClient.photoUrl(p.url) : (p.dataUrl || '');
            return src ? `<img src="${src}" alt="${_esc(p.name||'')}" style="width:120px;height:90px;object-fit:cover;border:1px solid var(--border-color);border-radius:8px;">` : '';
        }).join('');
        return `<div class="card"><div class="card-body"><h4 style="margin-top:0;">첨부 사진</h4><div style="display:flex;gap:10px;flex-wrap:wrap;">${imgs}</div></div></div>`;
    }

    function _participantCheckboxes(selected, prefix = '') {
        const sel = Array.isArray(selected) ? selected : [];
        const people = _peopleList();
        if (!people.length) return '<span style="font-size:.8rem;color:var(--text-muted);">등록된 사용자 없음</span>';
        return people.map(p => {
            const checked = sel.includes(p.name);
            return `<label style="display:flex;align-items:center;gap:4px;font-size:.82rem;cursor:pointer;padding:3px 8px;border-radius:4px;background:${checked?'rgba(59,130,246,.1)':'transparent'};border:1px solid ${checked?'#93c5fd':'transparent'};">
                <input type="checkbox" value="${_esc(p.name)}" ${checked?'checked':''}
                    style="margin:0;" onchange="this.parentElement.style.background=this.checked?'rgba(59,130,246,.1)':'transparent';this.parentElement.style.border=this.checked?'1px solid #93c5fd':'1px solid transparent';">
                ${_esc(p.name)}
            </label>`;
        }).join('');
    }

    function _collectParticipants() {
        const box = document.getElementById('iaParticipantsBox');
        if (!box) return [];
        return Array.from(box.querySelectorAll('input[type=checkbox]:checked')).map(cb => cb.value);
    }

    function _collectDoParticipants() {
        const box = document.getElementById('iaDoParticipantsBox');
        if (!box) return null;
        return Array.from(box.querySelectorAll('input[type=checkbox]:checked')).map(cb => cb.value);
    }

    function _pdcaForm(r) {
        const stage = r.pdcaStage || 'plan';
        const stepIdx = PDCA_STEPS.findIndex(s => s.key === stage);
        const step = PDCA_STEPS[stepIdx] || PDCA_STEPS[0];
        const hasNext = stepIdx < PDCA_STEPS.length - 1;
        const isFinal = stepIdx === PDCA_STEPS.length - 1;

        // 단계 진행 바
        const progressBar = `<div style="display:flex;gap:0;margin-bottom:16px;border-radius:8px;overflow:hidden;border:1px solid var(--border-color);">
            ${PDCA_STEPS.map((s, i) => {
                const isDone = i < stepIdx;
                const isActive = i === stepIdx;
                return `<div style="flex:1;padding:7px 4px;text-align:center;font-size:.78rem;font-weight:${isActive?'800':'600'};
                    background:${isDone?'#dbeafe':isActive?s.color:'var(--bg-secondary)'};
                    color:${isDone?'#1d4ed8':isActive?'white':'var(--text-muted)'};
                    border-right:${i<PDCA_STEPS.length-1?'1px solid var(--border-color)':'none'};">
                    ${s.label}${isDone?' ✓':''}
                </div>`;
            }).join('')}
        </div>`;

        // 이전 단계 내용 요약 (읽기 전용)
        function _prevSummary() {
            if (stepIdx === 0) return '';
            const empty = '<span style="font-size:.8rem;color:var(--text-muted);">입력 내용 없음</span>';
            const prevItems = [];
            if (stepIdx > 0) {
                const planParts = [
                    r.owner      && `<b>실행 업무자:</b> ${_esc(r.owner)}`,
                    r.participants?.length && `<b>참여자:</b> ${r.participants.map(_esc).join(', ')}`,
                    r.goal       && `<b>개선 목표:</b> ${_esc(r.goal)}`,
                    r.rootCause  && `<b>원인분석:</b> ${_esc(r.rootCause)}`,
                    r.actionPlan && `<b>실행계획:</b> ${_esc(r.actionPlan)}`,
                    r.dueDate    && `<b>완료 예정일:</b> ${_esc(r.dueDate)}`
                ].filter(Boolean);
                prevItems.push({ label: 'P 계획', color: '#3b82f6', html: planParts.length ? planParts.join('<br>') : empty });
            }
            if (stepIdx > 1) {
                const doParts = [
                    r.doParticipants?.length && `<b>실제 참여자:</b> ${r.doParticipants.map(_esc).join(', ')}`,
                    r.doActions  && `<b>실행/개선 실시:</b> ${_esc(r.doActions)}`,
                    r.result     && `<b>수집 데이터:</b> ${_esc(r.result)}`
                ].filter(Boolean);
                let doHtml = doParts.length ? doParts.join('<br>') : empty;
                if (r.doPhotos?.length) {
                    doHtml += `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">${r.doPhotos.map(p => {
                        const src = p.url ? ApiClient.photoUrl(p.url) : '';
                        return src ? `<img src="${src}" style="height:48px;width:auto;border-radius:4px;border:1px solid var(--border-color);object-fit:cover;">` : '';
                    }).join('')}</div>`;
                }
                prevItems.push({ label: 'D 실행', color: '#8b5cf6', html: doHtml });
            }
            if (stepIdx > 2) {
                const checkParts = [
                    r.result      && `<b>성과 평가:</b> ${_esc(r.result)}`,
                    r.effect      && `<b>효과:</b> ${_esc(r.effect)}`,
                    r.sustainCheck && `<b>개선 포인트:</b> ${_esc(r.sustainCheck)}`
                ].filter(Boolean);
                prevItems.push({ label: 'C 점검', color: '#f97316', html: checkParts.length ? checkParts.join('<br>') : empty });
            }
            return `<details style="margin-bottom:12px;" open>
                <summary style="cursor:pointer;font-size:.82rem;font-weight:600;color:var(--text-secondary);padding:6px 0;list-style:none;display:flex;align-items:center;gap:6px;">
                    <span class="material-symbols-outlined" style="font-size:16px;">history</span> 이전 단계 내용
                </summary>
                <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
                    ${prevItems.map(item => `<div style="padding:10px 12px;border-radius:8px;background:var(--bg-secondary);border-left:3px solid ${item.color};">
                        <div style="font-size:.75rem;font-weight:700;color:${item.color};margin-bottom:6px;">${item.label}</div>
                        <div style="font-size:.82rem;color:var(--text-secondary);line-height:1.7;">${item.html}</div>
                    </div>`).join('')}
                </div>
            </details>`;
        }
        const prevHtml = _prevSummary();

        // 단계별 입력 필드
        const currentUser = typeof AuthModule !== 'undefined' ? AuthModule.getCurrentUser() : null;
        const currentUserKey = currentUser ? `user:${currentUser.id}` : '';
        const isAdmin = currentUser?.role === 'admin';
        const isRecipient = r.recipientRef && currentUserKey && r.recipientRef === currentUserKey;
        const planReadOnly = (stage === 'plan') && r.recipientRef && !isRecipient && !isAdmin;

        const applyDateField = _typeOf(r) === 'quality' && r.qualityRef ? `
                <div class="form-group"><label class="form-label">대책 적용일</label>
                    <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:4px;">현장에 대책을 적용한 날입니다. 이 날의 전후 4주 불량률을 자동으로 비교합니다.</div>
                    <input type="date" class="form-input" id="iaApplyDate" value="${_esc(r.applyDate || '')}">
                </div>` : '';

        let fields = prevHtml;
        if (stage === 'plan') {
            if (r.recipient && !isRecipient && !isAdmin) {
                fields += `<div style="padding:10px 14px;border-radius:8px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.3);color:#92400e;font-size:.85rem;margin-bottom:12px;display:flex;align-items:center;gap:8px;">
                    <span class="material-symbols-outlined" style="font-size:18px;color:#f59e0b;">lock</span>
                    계획 단계는 수신 관리자 <strong>${_esc(r.recipient)}</strong>님만 작성할 수 있습니다.
                </div>`;
            }
            if (!r.recipientRef || isRecipient || isAdmin) {
                fields += `
                <div class="form-group">
                    <label class="form-label">실행 업무자 <span style="color:var(--accent-red)">*</span></label>
                    <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:4px;">계획을 실행할 담당자를 지정합니다.</div>
                    <select class="form-select" id="iaOwner">${_ownerOptions(r.owner||'')}</select>
                </div>
                <div class="form-group"><label class="form-label">참여자</label>
                    <div id="iaParticipantsBox" style="display:flex;flex-wrap:wrap;gap:6px;padding:8px;border:1px solid var(--border-color);border-radius:8px;min-height:42px;background:var(--bg-secondary);">
                        ${_participantCheckboxes(r.participants||[])}
                    </div>
                </div>
                <div class="form-group"><label class="form-label">개선 목표</label>
                    <textarea class="form-textarea" id="iaGoal" rows="2" placeholder="무엇을 어느 수준까지 개선할 것인지 목표를 구체적으로 작성">${_esc(r.goal||'')}</textarea>
                </div>
                <div class="form-group"><label class="form-label">원인분석</label>
                    <textarea class="form-textarea" id="iaRootCause" rows="3" placeholder="문제의 근본 원인을 분석 (5-Why, 특성요인도 등)">${_esc(r.rootCause||'')}</textarea>
                </div>
                <div class="form-group"><label class="form-label">실행 계획 / 추진 일정</label>
                    <textarea class="form-textarea" id="iaPlan" rows="3" placeholder="원인 제거를 위한 구체적인 실행 방법과 일정">${_esc(r.actionPlan||'')}</textarea>
                </div>
                <div class="form-group"><label class="form-label">완료 예정일</label>
                    <input type="date" class="form-input" id="iaDue" value="${r.dueDate||''}">
                </div>`;
            } else {
                // 읽기 전용: 이미 작성된 내용이 있으면 표시
                fields += `
                <div style="display:grid;gap:10px;">
                    ${r.owner ? `<div class="form-group"><label class="form-label">실행 업무자</label><div class="form-input" style="background:var(--bg-secondary);color:var(--text-secondary);">${_esc(r.owner)}</div></div>` : ''}
                    ${r.dueDate ? `<div class="form-group"><label class="form-label">완료 예정일</label><div class="form-input" style="background:var(--bg-secondary);color:var(--text-secondary);">${_esc(r.dueDate)}</div></div>` : ''}
                    ${r.goal ? `<div class="form-group"><label class="form-label">개선 목표</label><div style="padding:8px 12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-secondary);white-space:pre-wrap;">${_esc(r.goal)}</div></div>` : ''}
                    ${r.rootCause ? `<div class="form-group"><label class="form-label">원인분석</label><div style="padding:8px 12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-secondary);white-space:pre-wrap;">${_esc(r.rootCause)}</div></div>` : ''}
                    ${r.actionPlan ? `<div class="form-group"><label class="form-label">실행 계획</label><div style="padding:8px 12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-secondary);white-space:pre-wrap;">${_esc(r.actionPlan)}</div></div>` : ''}
                    ${!r.goal && !r.rootCause && !r.actionPlan ? '<div style="font-size:.85rem;color:var(--text-muted);padding:8px 0;">아직 작성된 계획 내용이 없습니다.</div>' : ''}
                </div>`;
            }
        } else if (stage === 'do') {
            const existDoPhotos = (r.doPhotos||[]).map(p => {
                const src = p.url ? ApiClient.photoUrl(p.url) : '';
                return src ? `<div style="position:relative;display:inline-block;">
                    <img src="${src}" style="height:64px;width:auto;border-radius:4px;border:1px solid var(--border-color);object-fit:cover;">
                </div>` : '';
            }).join('');
            fields += `
                <div class="form-group"><label class="form-label">실제 참여자</label>
                    <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:6px;">계획과 다를 수 있습니다. 실제 참여한 인원을 선택하세요.</div>
                    <div id="iaDoParticipantsBox" style="display:flex;flex-wrap:wrap;gap:6px;padding:8px;border:1px solid var(--border-color);border-radius:8px;min-height:42px;background:var(--bg-secondary);">
                        ${_participantCheckboxes(r.doParticipants || r.participants || [], 'do')}
                    </div>
                </div>
                ${applyDateField}
                <div class="form-group"><label class="form-label">실행/개선 실시 사항 <span style="color:var(--accent-red)">*</span></label>
                    <textarea class="form-textarea" id="iaDoActions" rows="3" placeholder="실제 실행하거나 개선한 내용을 구체적으로 기록">${_esc(r.doActions||'')}</textarea>
                </div>
                <div class="form-group"><label class="form-label">수집 데이터 / 관찰 사항</label>
                    <textarea class="form-textarea" id="iaResult" rows="3" placeholder="실행 중 수집한 데이터, 관찰된 변화 사항 기록">${_esc(r.result||'')}</textarea>
                </div>
                <div class="form-group"><label class="form-label">실시 사진 첨부</label>
                    <input type="file" class="form-input" id="iaDoPhotos" accept="image/*" multiple>
                    <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;">기존 ${(r.doPhotos||[]).length}장. 파일 선택 또는 아래 영역에 Ctrl+V 붙여넣기</div>
                    <div id="iaDoPhotoZone" tabindex="0"
                         style="min-height:60px;border:2px dashed var(--border-color);border-radius:8px;margin-top:8px;padding:10px 14px;color:var(--text-muted);font-size:0.85rem;cursor:pointer;outline:none;display:flex;flex-wrap:wrap;gap:8px;align-items:center;"
                         onclick="document.getElementById('iaDoPhotoZone').focus()"
                         onfocus="this.style.borderColor='var(--accent-blue)'"
                         onblur="this.style.borderColor='var(--border-color)'">
                        ${existDoPhotos}
                        <span id="iaDoPhotoHint" style="pointer-events:none;${existDoPhotos?'display:none':''}">여기를 클릭 후 Ctrl+V로 스크린샷 붙여넣기</span>
                    </div>
                </div>`;
        } else if (stage === 'check') {
            fields += `
                ${applyDateField}
                <div class="form-group"><label class="form-label">성과 평가 / 결과 분석</label>
                    <textarea class="form-textarea" id="iaResult" rows="4" placeholder="목표 대비 실제 결과를 평가하고 데이터로 분석">${_esc(r.result||'')}</textarea>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                    <div class="form-group"><label class="form-label">개선 효과</label>
                        <textarea class="form-textarea" id="iaEffect" rows="3" placeholder="수치화된 개선 효과 (불량률, 시간 단축 등)">${_esc(r.effect||'')}</textarea>
                    </div>
                    <div class="form-group"><label class="form-label">소요 비용</label>
                        <textarea class="form-textarea" id="iaCost" rows="3">${_esc(r.cost||'')}</textarea>
                    </div>
                </div>
                <div class="form-group"><label class="form-label">추가 개선 포인트</label>
                    <textarea class="form-textarea" id="iaSustain" rows="2" placeholder="이번 사이클에서 발견된 추가 개선 필요 사항">${_esc(r.sustainCheck||'')}</textarea>
                </div>`;
        } else if (stage === 'act') {
            fields += `
                <div class="form-group"><label class="form-label">표준화 / 프로세스 개선 조치</label>
                    <textarea class="form-textarea" id="iaSustain" rows="4" placeholder="개선 내용을 표준화하고 재발 방지 프로세스 정리">${_esc(r.sustainCheck||'')}</textarea>
                </div>
                <div class="form-group"><label class="form-label">지속 관리 방법</label>
                    <textarea class="form-textarea" id="iaPlan" rows="3" placeholder="정기 점검 주기, 담당자, 확인 방법">${_esc(r.actionPlan||'')}</textarea>
                </div>`;
        }

        const actionBtns = isFinal
            ? `<button class="btn btn-primary" style="background:#10b981;border-color:#10b981;" onclick="ImprovementActivityModule.completePdca('${_js(r.id||'')}')">완료 처리</button>`
            : `<button class="btn btn-primary" onclick="ImprovementActivityModule.nextPdcaStage('${_js(r.id||'')}')">다음 단계 →</button>`;

        const prevBtn = stepIdx > 0
            ? `<button class="btn btn-outline" onclick="ImprovementActivityModule.prevPdcaStage('${_js(r.id||'')}')">← 이전 단계</button>`
            : '';

        const canEdit = stage !== 'plan' || !r.recipientRef || isRecipient || isAdmin;

        return `<div class="card" style="border-left:3px solid ${step.color};"><div class="card-body">
            <h4 style="margin-top:0;">PDCA 진행${r.recipient && stage === 'plan' ? `<span style="font-size:.78rem;font-weight:400;color:var(--text-muted);margin-left:10px;">계획 담당: ${_esc(r.recipient)}</span>` : ''}</h4>
            ${progressBar}
            ${fields}
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;">
                <div>${prevBtn}</div>
                ${canEdit ? `<div style="display:flex;gap:8px;">
                    <button class="btn btn-secondary" onclick="ImprovementActivityModule.savePdca('${_js(r.id||'')}')">저장</button>
                    ${actionBtns}
                </div>` : '<div></div>'}
            </div>
        </div></div>`;
    }

    async function _notifyOwner(r, ownerName) {
        try {
            const currentUser = typeof AuthModule !== 'undefined' ? AuthModule.getCurrentUser() : null;
            const post = {
                id: Storage.generateId ? Storage.generateId() : `notif_${Date.now()}`,
                category: '업무알림',
                title: `[개선활동] PDCA 담당자 지정 — ${_esc(r.title)}`,
                content: `${ownerName}님이 개선활동 실행 업무자로 지정되었습니다.\n\n제안자: ${r.proposer}\n제목: ${r.title}\n문제점: ${r.problem || ''}`,
                author: currentUser?.name || '관리자',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                replies: []
            };
            await Storage.add(DB.STORES.BOARD_POSTS, post);
            UIUtils.toast(`${ownerName}님께 게시판 알림이 등록되었습니다.`, 'info');
        } catch (e) {
            console.warn('알림 등록 실패:', e);
        }
    }

    async function vote(id, type) {
        const r = Storage.getById(STORE, id); if (!r) return;
        const votes = r.votes || { agree: 0, disagree: 0 };
        votes[type] = (Number(votes[type]) || 0) + 1;
        await Storage.update(STORE, id, { votes, updatedAt: new Date().toISOString() });
        UIUtils.closeModal(); openDetail(id);
    }
    async function setApproval(id, approval) {
        const patch = approval === 'approved'
            ? { approval, status: 'planning', pdcaStage: 'plan' }
            : { approval, status: 'rejected', pdcaStage: 'approve' };
        await Storage.update(STORE, id, { ...patch, approvedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        UIUtils.closeModal(); openDetail(id);
    }
    function _getPdcaPatch(old) {
        const g = id => document.getElementById(id)?.value ?? null;
        const trim = id => document.getElementById(id)?.value?.trim() ?? null;
        const newOwner = g('iaOwner');
        const patch = { updatedAt: new Date().toISOString() };
        if (newOwner !== null) patch.owner = newOwner;
        if (g('iaDue') !== null) patch.dueDate = g('iaDue');
        if (g('iaApplyDate') !== null) patch.applyDate = g('iaApplyDate');
        if (trim('iaGoal') !== null) patch.goal = trim('iaGoal');
        if (trim('iaPlan') !== null) patch.actionPlan = trim('iaPlan');
        if (trim('iaRootCause') !== null) patch.rootCause = trim('iaRootCause');
        if (trim('iaDoActions') !== null) patch.doActions = trim('iaDoActions');
        if (trim('iaResult') !== null) patch.result = trim('iaResult');
        if (trim('iaEffect') !== null) patch.effect = trim('iaEffect');
        if (trim('iaCost') !== null) patch.cost = trim('iaCost');
        if (trim('iaSustain') !== null) patch.sustainCheck = trim('iaSustain');
        const participants = _collectParticipants();
        if (participants.length || document.getElementById('iaParticipantsBox')) patch.participants = participants;
        const doParticipants = _collectDoParticipants();
        if (doParticipants !== null) patch.doParticipants = doParticipants;
        return { patch, newOwner };
    }

    async function _uploadDoPhotos(old) {
        document.removeEventListener('paste', _doIaDocPasteHandler);
        const fileInput = document.getElementById('iaDoPhotos');
        const files = Array.from(fileInput?.files || []);
        const newPhotos = [];
        for (const file of [...files, ..._doIaPastedFiles]) {
            try {
                const url = await ApiClient.uploadPhoto(file, 'improvement');
                newPhotos.push({ name: file.name, url });
            } catch (e) {
                UIUtils.toast(`사진 업로드 실패: ${e.message}`, 'error');
            }
        }
        _doIaPastedFiles = [];
        return [...(old?.doPhotos || []), ...newPhotos];
    }

    async function _notifyProposer(r) {
        try {
            const users = typeof AuthModule !== 'undefined' ? (AuthModule.getUsers() || []) : [];
            const proposerUser = users.find(u => u.displayName === r.proposer);
            if (!proposerUser) return;
            const currentUser = typeof AuthModule !== 'undefined' ? AuthModule.getCurrentUser() : null;
            const post = {
                id: Storage.generateId ? Storage.generateId() : `notif_${Date.now()}`,
                category: '업무알림',
                title: `[개선활동] C 점검 단계 시작 — ${_esc(r.title)}`,
                content: `${r.proposer}님이 제안하신 개선활동의 점검(C) 단계가 시작되었습니다.\n\n제목: ${r.title}\n실행자: ${r.owner || '-'}`,
                author: currentUser?.name || '관리자',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                replies: []
            };
            await Storage.add(DB.STORES.BOARD_POSTS, post);
            UIUtils.toast(`${r.proposer}님께 점검 단계 알림이 등록되었습니다.`, 'info');
        } catch (e) {
            console.warn('알림 등록 실패:', e);
        }
    }

    async function savePdca(id) {
        const old = Storage.getById(STORE, id);
        if (old?.pdcaStage === 'do') {
            const doActions = document.getElementById('iaDoActions')?.value?.trim();
            if (!doActions) { UIUtils.toast('실행/개선 실시 사항을 입력하세요.', 'warning'); return; }
        }
        const { patch, newOwner } = _getPdcaPatch(old);
        if (old?.pdcaStage === 'do') patch.doPhotos = await _uploadDoPhotos(old);
        await Storage.update(STORE, id, patch);
        if (newOwner && newOwner !== (old?.owner || '')) await _notifyOwner(old || {}, newOwner);
        UIUtils.toast('저장되었습니다.', 'success');
        _refreshHost();
        openDetail(id);
    }

    async function nextPdcaStage(id) {
        const old = Storage.getById(STORE, id);
        if (old?.pdcaStage === 'do') {
            const doActions = document.getElementById('iaDoActions')?.value?.trim();
            if (!doActions) { UIUtils.toast('실행/개선 실시 사항을 입력하세요.', 'warning'); return; }
        }
        const { patch, newOwner } = _getPdcaPatch(old);
        if (old?.pdcaStage === 'do') patch.doPhotos = await _uploadDoPhotos(old);
        const curIdx = PDCA_STEPS.findIndex(s => s.key === (old?.pdcaStage || 'plan'));
        const next = PDCA_STEPS[curIdx + 1];
        if (next) {
            patch.pdcaStage = next.key;
            patch.status = next.status;
        }
        await Storage.update(STORE, id, patch);
        if (newOwner && newOwner !== (old?.owner || '')) await _notifyOwner(old || {}, newOwner);
        if (old?.pdcaStage === 'do' && next?.key === 'check') await _notifyProposer({ ...old, ...patch });
        _refreshHost();
        openDetail(id);
    }

    async function prevPdcaStage(id) {
        const old = Storage.getById(STORE, id);
        const curIdx = PDCA_STEPS.findIndex(s => s.key === (old?.pdcaStage || 'plan'));
        if (curIdx <= 0) return;
        const prev = PDCA_STEPS[curIdx - 1];
        await Storage.update(STORE, id, {
            pdcaStage: prev.key,
            status: prev.status,
            updatedAt: new Date().toISOString()
        });
        _refreshHost();
        openDetail(id);
    }

    async function completePdca(id) {
        const old = Storage.getById(STORE, id);
        const { patch } = _getPdcaPatch(old);
        patch.status = 'closed';
        patch.closedAt = new Date().toISOString();
        await Storage.update(STORE, id, patch);
        UIUtils.closeModal();
        UIUtils.toast('개선활동이 완료 처리되었습니다.', 'success');
        _refreshHost();
    }
    function remove(id) {
        UIUtils.confirm('개선활동 기록을 삭제하시겠습니까?', async () => {
            await Storage.remove(STORE, id);
            _refreshHost();
        });
    }
    function exportData() {
        const rows = _filtered().map(r => [r.date, r.proposer, _typeOf(r) === 'quality' ? '품질개선' + (r.qualityRef ? ' ' + (r.qualityRef.line || '') + ' ' + (r.qualityRef.defectType || '') : '') : (r.category === 'proposal' ? '개선제안' : '문제점'), r.process, r.title, _stageLabel(r.pdcaStage), _statusLabel(r.status), r.approval, r.owner || '', r.dueDate || '', r.goal || '', r.effect || '', r.cost || '']);
        Storage.exportToCSV(['등록일','제안자','구분','공정','제목','PDCA','상태','승인','실행업무자','예정일','목표','효과','비용'], rows, '개선활동');
    }

    return { render, setFilter, setMonth, setType, openQualityFromWorst, openQualityFromAnalysis, confirmEffect, findQualityActivity, selectPerson, openProposalModal, saveProposal, openDetail, vote, setApproval, savePdca, nextPdcaStage, prevPdcaStage, completePdca, remove, exportData };
})();
