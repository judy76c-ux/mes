/**
 * 소방 안전 관리
 *  - FireSafetyNavUI         : 소방 안전 공통 네비게이션
 *  - FireSafetyHubModule     : 소방관리 허브
 *  - FireFacilityCheckModule : 소방시설 점검
 *  - FireExtCheckModule      : 소화기 점검
 *  - FireEduModule           : 소방 안전 교육 일지
 */

/* ──────────────────────────────────────────────
   소방관리 허브
────────────────────────────────────────────── */
var FireSafetyHubModule = (function () {
    const MENUS = [
        { id: 'fire-ext-check',      label: '소화기 점검',    desc: '소화기 배치 및 점검 현황 관리', icon: 'fire_extinguisher',     accent: '#b91c1c', key: 'fire_ext_register_v1' },
        { id: 'fire-edu',            label: '소방안전 교육',  desc: '소방 안전 교육 일지 관리',      icon: 'co2',                   accent: '#c2410c', key: 'fire_edu'            }
    ];

    function _esc(v) { return SafetyCommon ? SafetyCommon.esc(v) : (v || '').replace(/[<>&"]/g, function(c){ return {'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c]; }); }

    function _extMapHtml() {
        const marker = (n, x, y, label) => `<button type="button" onclick="Router.navigate('fire-ext-check')" title="소화기 #${n} · ${label}"
            style="position:absolute;left:${x}%;top:${y}%;transform:translate(-50%,-50%);width:22px;height:22px;border:2px solid #fff;border-radius:50%;background:#dc2626;color:#fff;font-size:.62rem;font-weight:900;box-shadow:0 2px 4px rgba(127,29,29,.4);cursor:pointer;z-index:3;padding:0;">${n}</button>`;
        const zone = (title, subtitle, body, accent, extraStyle) => `<div style="border:1px solid var(--border-color);border-top:3px solid ${accent};border-radius:9px;overflow:hidden;background:#fff;${extraStyle || ''}"><div style="padding:7px 10px;background:#f8fafc;border-bottom:1px solid var(--border-color);"><strong style="font-size:.82rem;">${title}</strong><span style="display:block;margin-top:2px;color:var(--text-muted);font-size:.68rem;">${subtitle}</span></div>${body}</div>`;
        const rack = (text, left, top, color) => `<span style="position:absolute;left:${left}%;top:${top}%;width:20%;height:22%;border:1px solid ${color};border-radius:3px;background:${color}22;color:#1e293b;font-size:.58rem;font-weight:800;display:flex;align-items:center;justify-content:center;text-align:center;">${text}</span>`;
        const paintLine = `<div style="position:relative;height:142px;background:#e7e5e4;overflow:hidden;">${rack('도장 B라인',8,12,'#60a5fa')}${rack('IR / 건조로',32,12,'#f9a8d4')}${rack('도장 A라인',8,58,'#60a5fa')}${rack('IR / 건조로',32,58,'#f9a8d4')}<span style="position:absolute;left:57%;top:10%;width:17%;height:76%;background:#9dcc69;border:1px solid #65a30d;display:flex;align-items:center;justify-content:center;font-size:.62rem;font-weight:800;">레이저실</span><span style="position:absolute;left:78%;top:10%;width:16%;height:34%;background:#c7c7c7;border:1px solid #64748b;display:flex;align-items:center;justify-content:center;font-size:.6rem;font-weight:800;">지그창고</span><span style="position:absolute;left:78%;top:54%;width:16%;height:32%;background:#e9878c;border:1px solid #9f1239;display:flex;align-items:center;justify-content:center;font-size:.6rem;font-weight:800;">수입검사실</span><span style="position:absolute;left:0;top:32%;width:6%;height:38%;background:#2f4f6b;color:#fff;writing-mode:vertical-rl;display:flex;align-items:center;justify-content:center;font-size:.6rem;font-weight:800;">배합실</span>${marker(1,9,20,'현장 입구')}${marker(2,9,76,'현장 입구')}${marker(3,66,48,'레이저실')}${marker(4,18,68,'A라인')}${marker(5,18,23,'B라인')}${marker(6,29,23,'B라인')}${marker(7,3,42,'배합실')}${marker(8,3,63,'배합실')}${marker(9,86,28,'지그창고')}${marker(17,86,71,'수입검사실')}</div>`;
        const linePin = (n, label, x, y) => `<button type="button" onclick="Router.navigate('fire-ext-check')" title="소화기 #${n} · ${label}" style="position:absolute;left:${x}%;top:${y}%;transform:translate(-50%,-50%);z-index:5;border:0;background:transparent;padding:0;cursor:pointer;text-align:center;"><span style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:2px solid #fff;border-radius:50%;background:#dc2626;color:#fff;font-size:.68rem;font-weight:900;box-shadow:0 2px 4px rgba(127,29,29,.45);">${n}</span><span style="display:block;margin-top:1px;padding:1px 3px;border-radius:3px;background:#fff;color:#7f1d1d;font-size:.58rem;font-weight:800;white-space:nowrap;box-shadow:0 1px 2px #0002;">${label}</span></button>`;
        const paintDetail = `<div style="position:relative;height:250px;background:#e7e5e4;overflow:hidden;">\
            <div style="position:absolute;left:8%;top:9%;width:55%;height:32%;border:2px solid #475569;background:#f8fafc;"><div style="position:absolute;left:10%;top:10%;width:74%;height:23%;background:#f5c6d7;border:1px solid #dc2626;text-align:center;font-size:.7rem;font-weight:900;padding-top:3px;">도장 B라인 · IR #4~#8 / Main 건조로</div><div style="position:absolute;left:8%;bottom:8%;width:18%;height:26%;background:#8db5df;border:1px solid #2563eb;text-align:center;font-size:.6rem;font-weight:800;padding-top:6px;">B Booth</div><div style="position:absolute;left:34%;bottom:8%;width:18%;height:26%;background:#8db5df;border:1px solid #2563eb;text-align:center;font-size:.6rem;font-weight:800;padding-top:6px;">B IR</div><div style="position:absolute;left:60%;bottom:8%;width:18%;height:26%;background:#8db5df;border:1px solid #2563eb;text-align:center;font-size:.6rem;font-weight:800;padding-top:6px;">신규부스</div></div>\
            <div style="position:absolute;left:8%;bottom:10%;width:55%;height:32%;border:2px solid #475569;background:#f8fafc;"><div style="position:absolute;left:10%;bottom:10%;width:74%;height:23%;background:#f5c6d7;border:1px solid #dc2626;text-align:center;font-size:.7rem;font-weight:900;padding-top:3px;">도장 A라인 · IR #4~#8 / Main 건조로</div><div style="position:absolute;left:8%;top:8%;width:18%;height:26%;background:#8db5df;border:1px solid #2563eb;text-align:center;font-size:.6rem;font-weight:800;padding-top:6px;">A Booth</div><div style="position:absolute;left:34%;top:8%;width:18%;height:26%;background:#8db5df;border:1px solid #2563eb;text-align:center;font-size:.6rem;font-weight:800;padding-top:6px;">A IR</div><div style="position:absolute;left:60%;top:8%;width:18%;height:26%;background:#8db5df;border:1px solid #2563eb;text-align:center;font-size:.6rem;font-weight:800;padding-top:6px;">UV</div></div>\
            <div style="position:absolute;left:0;top:29%;width:7%;height:42%;background:#2f4f6b;color:#fff;font-size:.7rem;font-weight:900;display:flex;align-items:center;justify-content:center;writing-mode:vertical-rl;">배합실</div><div style="position:absolute;left:68%;top:9%;width:17%;height:32%;background:#9dcc69;border:2px solid #65a30d;color:#173b14;font-size:.7rem;font-weight:900;display:flex;align-items:center;justify-content:center;">레이저실</div><div style="position:absolute;left:68%;bottom:10%;width:17%;height:32%;background:#c7c7c7;border:1px solid #475569;color:#1f2937;font-size:.7rem;font-weight:900;display:flex;align-items:center;justify-content:center;">지그창고</div><div style="position:absolute;right:2%;top:9%;width:11%;height:32%;background:#e9878c;border:1px solid #9f1239;color:#450a0a;font-size:.65rem;font-weight:900;display:flex;align-items:center;justify-content:center;text-align:center;">수입<br>검사실</div>\
            ${linePin(1,'현장 입구',12,20)}${linePin(2,'현장 입구',12,78)}${linePin(3,'레이저실',76,28)}${linePin(4,'A라인',37,69)}${linePin(5,'B라인',34,35)}${linePin(6,'B라인',53,35)}${linePin(7,'배합실',4,37)}${linePin(8,'배합실',4,65)}${linePin(9,'지그창고',77,72)}${linePin(17,'수입검사실',93,28)}\
        </div>`;
        const material = `<div style="position:relative;height:142px;background:#d8e0e8;">${rack('완제품\nRACK 1',7,12,'#22c1dc')}${rack('완제품\nRACK 2',30,12,'#22c1dc')}${rack('소재\nRACK 1',54,12,'#f97316')}${rack('소재\nRACK 2',77,12,'#f97316')}${rack('완제품\nRACK 3',7,60,'#22c1dc')}${rack('완제품\nRACK 4',30,60,'#22c1dc')}${rack('소재 PLT',54,60,'#f97316')}${rack('소재 PLT',77,60,'#f97316')}<span style="position:absolute;left:36%;bottom:5%;font-size:.62rem;font-weight:800;color:#166534;">출입문 · 수입검사</span>${marker(10,8,88,'MES 완제품 창고')}${marker(11,92,88,'MES 소재 창고')}</div>`;
        const paintStore = `<div style="position:relative;height:142px;background:#d7dbe0;">${rack('도료\n선입선출 RACK',7,12,'#2563eb')}${rack('도료\n선입선출 RACK',30,12,'#2563eb')}${rack('도료\n선입선출 RACK',53,12,'#2563eb')}${rack('도료\n보관 RACK',76,12,'#2563eb')}<span style="position:absolute;left:8%;top:64%;width:70%;height:20%;border:1px solid #f59e0b;background:#fef3c7;display:flex;align-items:center;justify-content:center;font-size:.62rem;font-weight:800;color:#92400e;">선입선출 통로 · 보관 구역</span>${marker(14,20,86,'도료 창고')}${marker(15,50,86,'도료 창고')}${marker(16,81,86,'도료 창고')}</div>`;
        const injection = `<div style="position:relative;height:142px;background:#f8fafc;">${rack('사출기 1',8,14,'#94a3b8')}${rack('사출기 2',32,14,'#94a3b8')}${rack('사출기 3',56,14,'#94a3b8')}${rack('금형 RACK',80,14,'#84cc16')}${rack('RACK 1~5',24,59,'#93b4d9')}${rack('RACK 6~10',55,59,'#93b4d9')}<span style="position:absolute;left:7%;bottom:5%;font-size:.62rem;font-weight:800;color:#475569;">1층 사출실 · 자재 상하차 장소</span>${marker(12,7,48,'1층 사출실')}${marker(13,7,86,'1층 사출실')}</div>`;
        return `<div class="card" style="overflow:hidden;margin-bottom:16px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid var(--border-color);">
                <div><div style="font-weight:800;font-size:1rem;display:flex;align-items:center;gap:7px;"><span class="material-symbols-outlined" style="color:#dc2626;">map</span>소화기 위치도</div>
                    <div style="margin-top:3px;font-size:.76rem;color:var(--text-muted);">주요 현장만 단순화한 미니 레이아웃입니다. 번호를 누르면 점검표로 이동합니다.</div></div>
                <button class="btn btn-outline" onclick="Router.navigate('fire-ext-check')"><span class="material-symbols-outlined">fact_check</span>소화기 점검</button>
            </div>
            <div style="padding:10px;background:#f8fafc;">
                ${zone('도장라인 상세 위치도','소화기 #1~#9 · #17 — 각 번호 아래의 위치명을 확인하세요.',paintDetail,'#dc2626','width:100%;max-width:1500px;margin:0 auto;box-sizing:border-box;')}
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;margin-top:10px;">
                    ${zone('MES 소재 / 완제품 창고','소재·완제품 RACK 및 PLT 간단 배치',material,'#0ea5c7')}
                    ${zone('도료 창고','선입선출 RACK · 도료 보관 구역',paintStore,'#f97316')}
                    ${zone('1층 사출실','사출기 · 금형·자재 RACK · 상하차 장소',injection,'#2563eb')}
                </div>
            </div>
        </div>`;
    }

    async function render(container) {
        const counts = {};
        for (const m of MENUS) {
            try { counts[m.id] = ((await SafetyCommon.load(m.key)) || []).length; } catch(e) { counts[m.id] = 0; }
        }
        container.innerHTML = `<div class="fade-in-up">
            ${FireSafetyNavUI.renderSection('fire-safety-hub', '소방관리', '소화기 위치도, 월별 소화기 점검, 소방 안전 교육을 관리합니다.')}
            ${_extMapHtml()}
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px;">
                ${MENUS.map(function(m) {
                    return `<div onclick="Router.navigate('${m.id}')"
                                 style="cursor:pointer;border-radius:12px;border:1px solid var(--border-color);
                                        background:var(--bg-primary);padding:20px;
                                        border-top:4px solid ${m.accent};
                                        transition:box-shadow .15s;"
                                 onmouseover="this.style.boxShadow='0 4px 16px rgba(0,0,0,.10)'"
                                 onmouseout="this.style.boxShadow='none'">
                        <div style="display:flex;align-items:center;gap:12px;margin-bottom:10px;">
                            <div style="width:40px;height:40px;border-radius:10px;background:${m.accent};
                                        display:flex;align-items:center;justify-content:center;">
                                <span class="material-symbols-outlined" style="font-size:22px;color:#fff;">${m.icon}</span>
                            </div>
                            <div>
                                <div style="font-weight:700;font-size:.95rem;">${_esc(m.label)}</div>
                                <div style="font-size:.78rem;color:var(--text-muted);">${_esc(m.desc)}</div>
                            </div>
                        </div>
                        <div style="font-size:1.6rem;font-weight:800;color:${m.accent};">${counts[m.id] || 0}</div>
                        <div style="font-size:.75rem;color:var(--text-muted);">등록 건수</div>
                    </div>`;
                }).join('')}
            </div>
        </div>`;
    }

    return { render, init: function(container) { render(container); } };
})();

/* ──────────────────────────────────────────────
   공통 네비게이션
────────────────────────────────────────────── */
var FireSafetyNavUI = (function () {
    const MENUS = [
        { id: 'fire-safety-hub',     label: '메인',            icon: 'local_fire_department' },
        { id: 'fire-ext-check',      label: '소화기 점검',     icon: 'fire_extinguisher'     },
        { id: 'fire-edu',            label: '소방안전 교육',   icon: 'co2'                   }
    ];

    function renderSection(activePage, title, desc) {
        return '<div class="mes-apple-menu-hero" style="padding:16px 20px;margin-bottom:20px;display:flex;flex-wrap:wrap;gap:10px;">' +
            MENUS.map(function (m) {
                const active = m.id === activePage;
                return '<button type="button" onclick="Router.navigate(\'' + m.id + '\')"' +
                    ' style="display:flex;align-items:center;gap:12px;padding:12px 18px;border-radius:14px;' +
                    'border:' + (active ? '2px solid var(--accent-blue)' : '1.5px solid var(--border-color)') + ';' +
                    'background:var(--bg-primary);color:var(--text-primary);cursor:pointer;min-width:140px;text-align:left;box-shadow:0 1px 4px rgba(0,0,0,.06);">' +
                    '<span style="display:inline-flex;align-items:center;justify-content:center;width:42px;height:42px;border-radius:10px;flex-shrink:0;' +
                    'background:' + (active ? 'var(--accent-blue)' : 'var(--bg-secondary)') + ';">' +
                    '<span class="material-symbols-outlined" style="font-size:24px;color:' + (active ? '#fff' : 'var(--text-muted)') + ';">' + m.icon + '</span></span>' +
                    '<span style="font-size:0.88rem;font-weight:700;white-space:nowrap;">' + m.label + '</span></button>';
            }).join('') + '</div>';
    }

    return { renderSection };
})();


/* ──────────────────────────────────────────────
   1. 구 소방시설 점검 경로 (소화기 점검으로 통합)
────────────────────────────────────────────── */
var FireFacilityCheckModule = (function () {
    const KEY = 'fire_facility_check';
    const FACILITY_TYPES = ['스프링클러', '화재감지기', '유도등', '비상경보설비', '소화전', '방화문', '비상조명', '기타'];
    const RESULT_LIST    = ['정상', '불량', '보수필요', '교체필요'];
    let _rows = [], _month = new Date().toISOString().slice(0, 7), _q = '';

    function _esc(v) { return SafetyCommon.esc(v); }
    function _js(v)  { return SafetyCommon.js(v); }

    async function render(container) {
        // 기존 권한·즐겨찾기에서 진입해도 새 소화기 점검표로 연결한다.
        Router.navigate('fire-ext-check');
    }

    function _resultBadge(s) {
        const map = {
            '정상':    ['#10b981', 'rgba(16,185,129,.1)'],
            '불량':    ['#ef4444', 'rgba(239,68,68,.1)'],
            '보수필요':['#f59e0b', 'rgba(245,158,11,.1)'],
            '교체필요':['#dc2626', 'rgba(220,38,38,.1)']
        };
        const [c, bg] = map[s] || ['#64748b', 'var(--bg-secondary)'];
        return `<span style="padding:2px 8px;border-radius:999px;font-size:.75rem;font-weight:700;color:${c};background:${bg};">${_esc(s)}</span>`;
    }

    function _draw(container) {
        const filtered = _rows.filter(r => {
            if (_month && String(r.date || '').slice(0, 7) !== _month) return false;
            if (_q) { const q = _q.toLowerCase(); return [r.facilityType, r.location, r.inspector].some(v => (v || '').toLowerCase().includes(q)); }
            return true;
        });
        container.innerHTML = FireSafetyNavUI.renderSection('fire-facility-check', '소방시설 점검', '소방 시설 정기 점검 결과를 기록합니다.') + `
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px;">
            <div class="form-group" style="margin:0;"><label class="form-label">월</label>
                <input type="month" class="form-input" value="${_month}" onchange="FireFacilityCheckModule._setMonth(this.value)" style="min-width:140px;"></div>
            <div class="form-group" style="margin:0;flex:1;min-width:180px;"><label class="form-label">검색</label>
                <input class="form-input" value="${_esc(_q)}" placeholder="시설 종류, 위치, 점검자" oninput="FireFacilityCheckModule._setQ(this.value)"></div>
            <button class="btn btn-primary" onclick="FireFacilityCheckModule._openAdd()">
                <span class="material-symbols-outlined">add</span> 점검 등록
            </button>
        </div>
        <div class="card">
            <div class="card-body" style="padding:0;">
                <div class="data-table-wrapper">
                    <table class="data-table">
                        <thead><tr>
                            <th>점검일</th><th>시설 종류</th><th>설치 위치</th>
                            <th>점검자</th><th>점검 결과</th><th>다음 점검일</th><th>비고</th>
                            <th style="width:110px;">작업</th>
                        </tr></thead>
                        <tbody>${filtered.length ? filtered.map(_rowHtml).join('') :
                            '<tr><td colspan="8" style="text-align:center;padding:32px;color:var(--text-muted);">점검 기록이 없습니다.</td></tr>'}</tbody>
                    </table>
                </div>
            </div>
        </div>`;
    }

    function _rowHtml(r) {
        return `<tr>
            <td>${_esc(r.date)}</td>
            <td><strong>${_esc(r.facilityType)}</strong></td>
            <td>${_esc(r.location || '-')}</td>
            <td>${_esc(r.inspector || '-')}</td>
            <td>${_resultBadge(r.result || '정상')}</td>
            <td>${_esc(r.nextDate || '-')}</td>
            <td style="font-size:.82rem;color:var(--text-muted);">${_esc(r.notes || '')}</td>
            <td style="white-space:nowrap;">
                <button class="btn btn-sm btn-outline" onclick="FireFacilityCheckModule._edit('${_js(r.id)}')">수정</button>
                <button class="btn btn-sm btn-danger" onclick="FireFacilityCheckModule._del('${_js(r.id)}')">삭제</button>
            </td>
        </tr>`;
    }

    function _selOpts(val, list) {
        return list.map(o => `<option value="${_esc(o)}" ${val === o ? 'selected' : ''}>${_esc(o)}</option>`).join('');
    }

    function _formHtml(r = {}) {
        return `<div style="display:grid;gap:12px;">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group"><label class="form-label">점검일 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="ffcDate" value="${_esc(r.date || SafetyCommon.today())}"></div>
                <div class="form-group"><label class="form-label">점검자 <span style="color:var(--accent-red)">*</span></label>
                    <input class="form-input" id="ffcInspector" value="${_esc(r.inspector || '')}" placeholder="점검자 성명"></div>
                <div class="form-group"><label class="form-label">시설 종류 <span style="color:var(--accent-red)">*</span></label>
                    <select class="form-select" id="ffcFacilityType">
                        <option value="">선택</option>${_selOpts(r.facilityType, FACILITY_TYPES)}
                    </select></div>
                <div class="form-group"><label class="form-label">설치 위치</label>
                    <input class="form-input" id="ffcLocation" value="${_esc(r.location || '')}" placeholder="예) 1층 복도, 2층 사무실"></div>
                <div class="form-group"><label class="form-label">점검 결과</label>
                    <select class="form-select" id="ffcResult">
                        ${_selOpts(r.result || '정상', RESULT_LIST)}
                    </select></div>
                <div class="form-group"><label class="form-label">다음 점검 예정일</label>
                    <input type="date" class="form-input" id="ffcNextDate" value="${_esc(r.nextDate || '')}"></div>
            </div>
            <div class="form-group"><label class="form-label">점검 내용 / 조치 사항</label>
                <textarea class="form-textarea" id="ffcNotes" rows="3">${_esc(r.notes || '')}</textarea></div>
        </div>`;
    }

    function _openAdd() {
        UIUtils.showModal('소방시설 점검 등록', _formHtml(), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="FireFacilityCheckModule._save()">저장</button>`, 'lg');
    }

    function _edit(id) {
        const r = _rows.find(x => x.id === id);
        if (!r) return;
        UIUtils.showModal('소방시설 점검 수정', _formHtml(r), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="FireFacilityCheckModule._save('${_js(id)}')">저장</button>`, 'lg');
    }

    async function _save(id = '') {
        const g = i => document.getElementById(i)?.value?.trim() || '';
        const date = g('ffcDate'), inspector = g('ffcInspector'), facilityType = g('ffcFacilityType');
        if (!date || !inspector || !facilityType) { UIUtils.toast('점검일, 점검자, 시설 종류는 필수입니다.', 'warning'); return; }
        const row = { id: id || SafetyCommon.genId(), date, inspector, facilityType,
            location: g('ffcLocation'), result: g('ffcResult') || '정상',
            nextDate: g('ffcNextDate'), notes: g('ffcNotes'),
            updatedAt: new Date().toISOString() };
        if (id) { const i = _rows.findIndex(x => x.id === id); if (i !== -1) _rows[i] = row; }
        else _rows.unshift(row);
        await SafetyCommon.save(KEY, _rows);
        UIUtils.closeModal();
        UIUtils.toast(id ? '수정되었습니다.' : '점검이 등록되었습니다.', 'success');
        _draw(document.getElementById('contentArea'));
    }

    function _del(id) {
        UIUtils.confirm('이 점검 기록을 삭제하시겠습니까?', async function () {
            _rows = _rows.filter(x => x.id !== id);
            await SafetyCommon.save(KEY, _rows);
            UIUtils.toast('삭제되었습니다.', 'success');
            _draw(document.getElementById('contentArea'));
        });
    }

    function _setMonth(v) { _month = v; _draw(document.getElementById('contentArea')); }
    function _setQ(v)     { _q = v;     _draw(document.getElementById('contentArea')); }

    return { render, _openAdd, _edit, _save, _del, _setMonth, _setQ };
})();


/* ──────────────────────────────────────────────
   2. 소화기 점검
────────────────────────────────────────────── */
var FireExtCheckModule = (function () {
    const KEY = 'fire_ext_register_v1';
    const MANAGER = '김도훈 차장';
    const CHECK_ITEMS = ['안전핀 이상 유무', '호스 파손·소화기 부식 여부', '공병 상태 비치 여부', '지정 장소 비치 여부', '주변 장애물 방치 여부', '청소 상태', '사용 가능 여부', '보관 상태 적정 여부'];
    const DEFAULT_UNITS = [
        ['1','현장 입구','2024-12','2034-11'],['2','현장 입구','2025-01','2034-12'],['3','레이저실','2018-03','2028-02'],['4','A라인','2025-01','2034-12'],['5','B라인','2019-04','2029-03'],['6','B라인','2024-04','2034-03'],['7','배합실','2024-04','2034-03'],['8','배합실','2018-06','2028-05'],['9','지그창고','2025-01','2034-12'],['10','제품창고','2024-06','2034-05'],['11','제품창고','2018-03','2028-02'],['12','사출실','2024-06','2034-05'],['13','사출실','2024-06','2034-05'],['14','도료창고','2018-04','2028-03'],['15','도료창고','2018-03','2028-02'],['16','도료창고','2019-04','2029-03'],['17','수입검사실','2018-03','2028-02']
    ];
    let _units = [], _year = 2026;
    function _esc(v) { return SafetyCommon.esc(v); }
    function _js(v) { return SafetyCommon.js(v); }
    function _defaultUnits() { return DEFAULT_UNITS.map(function (r) { return { id: SafetyCommon.genId(), no:r[0], location:r[1], manufactured:r[2], expires:r[3], checks:{}, updatedAt:new Date().toISOString() }; }); }
    async function render(container) { _units = await SafetyCommon.load(KEY); if (!_units.length) { _units = _defaultUnits(); await SafetyCommon.save(KEY, _units); } _draw(container); }
    function _months() { return Array.from({ length:12 }, function (_, i) { return String(i + 1) + '월'; }); }
    function _monthKey(index) { return String(_year) + '-' + String(index + 1).padStart(2, '0'); }
    function _cell(unit, index) { const c = (unit.checks || {})[_monthKey(index)]; const color = !c ? '#f8fafc' : c.pass === false ? '#fef2f2' : '#f0fdf4'; const icon = !c ? '' : c.pass === false ? '✕' : '✓'; const ink = c && c.pass === false ? '#dc2626' : '#16a34a'; return `<button type="button" onclick="FireExtCheckModule._openCheck('${_js(unit.id)}','${_monthKey(index)}')" title="${_monthKey(index)} 점검 ${c ? (c.pass === false ? '불합격' : '완료') : '등록'}" style="width:100%;min-width:28px;padding:7px 2px;border:0;border-left:1px solid #e2e8f0;background:${color};color:${ink};font-weight:900;cursor:pointer;">${icon || '·'}</button>`; }
    function _draw(container) { const completed = _units.reduce((sum, u) => sum + Object.keys(u.checks || {}).filter(k => k.startsWith(_year + '-')).length, 0); container.innerHTML = FireSafetyNavUI.renderSection('fire-ext-check', '소화기 점검', '매월 15일 소화기 정기 점검 및 위치·유효기한을 관리합니다.') + `
        <div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap;margin-bottom:12px;"><div class="form-group" style="margin:0;"><label class="form-label">점검 연도</label><input type="number" min="2020" max="2100" class="form-input" value="${_year}" onchange="FireExtCheckModule._setYear(this.value)" style="width:110px;"></div><div style="font-size:.82rem;color:var(--text-muted);padding-bottom:8px;">담당자: <strong style="color:var(--text-primary);">${MANAGER}</strong> · ${_units.length}대 · ${completed}/${_units.length * 12} 월 점검 완료</div><button class="btn btn-primary" style="margin-left:auto;" onclick="FireExtCheckModule._openUnit()"><span class="material-symbols-outlined">add</span>소화기 추가</button></div>
        <div class="card"><div class="card-body" style="padding:0;"><div class="data-table-wrapper"><table class="data-table" style="min-width:1180px;"><thead><tr><th rowspan="2">소화기 No.</th><th rowspan="2">위치</th><th rowspan="2">제조년월</th><th rowspan="2">유효기한</th><th colspan="12" style="background:#fee2e2;color:#991b1b;">${_year}년도 월별 점검 체크 리스트</th><th rowspan="2">관리</th></tr><tr>${_months().map(m => `<th style="min-width:44px;">${m}</th>`).join('')}</tr></thead><tbody>${_units.slice().sort((a,b) => Number(a.no)-Number(b.no)).map(u => `<tr><td style="font-weight:900;color:#b91c1c;">#${_esc(u.no)}</td><td>${_esc(u.location)}</td><td>${_esc(u.manufactured)}</td><td>${_esc(u.expires)}</td>${_months().map((_,i) => `<td style="padding:0;text-align:center;">${_cell(u,i)}</td>`).join('')}<td><button class="btn btn-sm btn-outline" onclick="FireExtCheckModule._openUnit('${_js(u.id)}')">수정</button></td></tr>`).join('')}</tbody></table></div></div></div>
        <div class="card" style="margin-top:14px;padding:15px 18px;border-left:4px solid #dc2626;"><strong>■ 소화기 정기 점검 확인 목록 (매월 15일)</strong><ol style="margin:9px 0 0;padding-left:20px;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:4px;font-size:.84rem;color:var(--text-secondary);">${CHECK_ITEMS.map(x => `<li>${x}</li>`).join('')}</ol></div>`; }
    function _openCheck(id, month) { const unit = _units.find(x => x.id === id); const check = unit && unit.checks ? (unit.checks[month] || {}) : {}; if (!unit) return; UIUtils.showModal(`소화기 #${unit.no} · ${month} 점검`, `<div style="display:grid;gap:12px;"><div style="padding:10px 12px;border-radius:7px;background:#fef2f2;color:#7f1d1d;font-size:.86rem;"><strong>${_esc(unit.location)}</strong> · 제조 ${_esc(unit.manufactured)} · 유효 ${_esc(unit.expires)}</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;"><div class="form-group"><label class="form-label">점검일</label><input id="fecDate" type="date" class="form-input" value="${_esc(check.date || month + '-15')}"></div><div class="form-group"><label class="form-label">점검자</label><input id="fecInspector" class="form-input" value="${_esc(check.inspector || MANAGER)}"></div></div><div style="display:grid;gap:6px;">${CHECK_ITEMS.map((x,i) => `<label style="display:flex;gap:7px;align-items:center;padding:7px 9px;border:1px solid var(--border-color);border-radius:6px;cursor:pointer;"><input id="fecItem${i}" type="checkbox" ${check.items?.[i] !== false ? 'checked' : ''}>${_esc(x)}</label>`).join('')}</div><div class="form-group"><label class="form-label">비고 / 조치 사항</label><textarea id="fecNotes" class="form-textarea" rows="2">${_esc(check.notes || '')}</textarea></div></div>`, `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button><button class="btn btn-primary" onclick="FireExtCheckModule._saveCheck('${_js(id)}','${month}')">저장</button>`, 'lg'); }
    async function _saveCheck(id, month) { const unit = _units.find(x => x.id === id); if (!unit) return; const items = CHECK_ITEMS.map((_,i) => document.getElementById('fecItem' + i)?.checked !== false); unit.checks = unit.checks || {}; unit.checks[month] = { date:document.getElementById('fecDate')?.value || month + '-15', inspector:document.getElementById('fecInspector')?.value?.trim() || MANAGER, notes:document.getElementById('fecNotes')?.value?.trim() || '', items, pass:items.every(Boolean) }; unit.updatedAt = new Date().toISOString(); await SafetyCommon.save(KEY, _units); UIUtils.closeModal(); UIUtils.toast('월 점검 결과가 저장되었습니다.', 'success'); _draw(document.getElementById('contentArea')); }
    function _unitForm(u) { return `<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;"><div class="form-group"><label class="form-label">소화기 No.</label><input id="feuNo" class="form-input" value="${_esc(u?.no || String(_units.length + 1))}"></div><div class="form-group"><label class="form-label">위치</label><input id="feuLocation" class="form-input" value="${_esc(u?.location || '')}"></div><div class="form-group"><label class="form-label">제조년월</label><input id="feuManufactured" type="month" class="form-input" value="${_esc(u?.manufactured || '')}"></div><div class="form-group"><label class="form-label">유효기한</label><input id="feuExpires" type="month" class="form-input" value="${_esc(u?.expires || '')}"></div></div>`; }
    function _openUnit(id = '') { const u = _units.find(x => x.id === id); UIUtils.showModal(u ? '소화기 정보 수정' : '소화기 추가', _unitForm(u), `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button><button class="btn btn-primary" onclick="FireExtCheckModule._saveUnit('${_js(id)}')">저장</button>`, 'md'); }
    async function _saveUnit(id = '') { const g = x => document.getElementById(x)?.value?.trim() || ''; if (!g('feuNo') || !g('feuLocation')) { UIUtils.toast('소화기 No.와 위치를 입력하세요.', 'warning'); return; } const i = _units.findIndex(x => x.id === id); const row = { ...(i >= 0 ? _units[i] : { id:SafetyCommon.genId(), checks:{} }), no:g('feuNo'), location:g('feuLocation'), manufactured:g('feuManufactured'), expires:g('feuExpires'), updatedAt:new Date().toISOString() }; if (i >= 0) _units[i] = row; else _units.push(row); await SafetyCommon.save(KEY, _units); UIUtils.closeModal(); _draw(document.getElementById('contentArea')); }
    function _setYear(v) { _year = Math.min(2100, Math.max(2020, Number(v) || 2026)); _draw(document.getElementById('contentArea')); }
    return { render, _openCheck, _saveCheck, _openUnit, _saveUnit, _setYear };
})();


/* ──────────────────────────────────────────────
   3. 소방 안전 교육 일지
────────────────────────────────────────────── */
var FireEduModule = (function () {
    const KEY = 'fire_edu';
    let _rows = [], _month = new Date().toISOString().slice(0, 7);

    function _esc(v) { return SafetyCommon.esc(v); }
    function _js(v)  { return SafetyCommon.js(v); }

    function _peopleList() {
        if (typeof AuthModule === 'undefined') return [];
        return (AuthModule.getUsers() || [])
            .filter(u => u.active !== false && u.displayName)
            .map(u => u.displayName)
            .sort((a, b) => a.localeCompare(b, 'ko'));
    }

    function _participantCheckboxes(selected = []) {
        const people = _peopleList();
        if (!people.length) return '<span style="font-size:.8rem;color:var(--text-muted);">등록된 사용자 없음</span>';
        return people.map(name => {
            const checked = selected.includes(name);
            return `<label style="display:flex;align-items:center;gap:4px;font-size:.82rem;cursor:pointer;padding:3px 8px;border-radius:4px;
                        background:${checked ? 'rgba(59,130,246,.1)' : 'transparent'};border:1px solid ${checked ? '#93c5fd' : 'transparent'};">
                <input type="checkbox" value="${_esc(name)}" ${checked ? 'checked' : ''} style="margin:0;"
                    onchange="this.parentElement.style.background=this.checked?'rgba(59,130,246,.1)':'transparent';this.parentElement.style.border=this.checked?'1px solid #93c5fd':'1px solid transparent';">
                ${_esc(name)}
            </label>`;
        }).join('');
    }

    async function render(container) {
        _rows = await SafetyCommon.load(KEY);
        _draw(container);
    }

    function _draw(container) {
        const filtered = _rows.filter(r => !_month || String(r.date || '').slice(0, 7) === _month);
        container.innerHTML = FireSafetyNavUI.renderSection('fire-edu', '소방 안전 교육 일지', '소방 안전 교육 실시 내역을 기록합니다.') + `
        <div style="display:flex;gap:8px;align-items:flex-end;margin-bottom:12px;flex-wrap:wrap;">
            <div class="form-group" style="margin:0;"><label class="form-label">월</label>
                <input type="month" class="form-input" value="${_month}" onchange="FireEduModule._setMonth(this.value)" style="min-width:140px;"></div>
            <button class="btn btn-primary" style="margin-left:auto;" onclick="FireEduModule._openAdd()">
                <span class="material-symbols-outlined">add</span> 교육 등록
            </button>
        </div>
        <div style="display:grid;gap:12px;">
            ${filtered.length ? filtered.map(_cardHtml).join('') :
                '<div style="text-align:center;padding:48px;color:var(--text-muted);">등록된 교육 일지가 없습니다.</div>'}
        </div>`;
    }

    function _cardHtml(r) {
        const parts = Array.isArray(r.participants) ? r.participants : [];
        return `<div class="card">
            <div class="card-body">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:10px;">
                    <div>
                        <div style="font-weight:700;font-size:1rem;">${_esc(r.topic)}</div>
                        <div style="font-size:.82rem;color:var(--text-muted);margin-top:3px;">
                            ${_esc(r.date)} · 강사: ${_esc(r.instructor || '-')} · 장소: ${_esc(r.location || '-')} · ${_esc(r.duration || '')}
                        </div>
                    </div>
                    <div style="display:flex;gap:6px;flex-shrink:0;">
                        <button class="btn btn-sm btn-outline" onclick="FireEduModule._edit('${_js(r.id)}')">수정</button>
                        <button class="btn btn-sm btn-danger" onclick="FireEduModule._del('${_js(r.id)}')">삭제</button>
                    </div>
                </div>
                ${r.content ? `<div style="font-size:.85rem;white-space:pre-wrap;margin-bottom:8px;">${_esc(r.content)}</div>` : ''}
                ${parts.length ? `<div style="font-size:.8rem;color:var(--text-muted);">참가자 (${parts.length}명): ${parts.map(_esc).join(', ')}</div>` : ''}
            </div>
        </div>`;
    }

    function _formHtml(r = {}) {
        return `<div style="display:grid;gap:12px;">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group"><label class="form-label">교육일 <span style="color:var(--accent-red)">*</span></label>
                    <input type="date" class="form-input" id="feDate" value="${_esc(r.date || SafetyCommon.today())}"></div>
                <div class="form-group"><label class="form-label">교육 주제 <span style="color:var(--accent-red)">*</span></label>
                    <input class="form-input" id="feTopic" value="${_esc(r.topic || '')}" placeholder="예) 소화기 사용법 교육"></div>
                <div class="form-group"><label class="form-label">강사</label>
                    <input class="form-input" id="feInstructor" value="${_esc(r.instructor || '')}" placeholder="강사 성명 또는 기관"></div>
                <div class="form-group"><label class="form-label">교육 장소</label>
                    <input class="form-input" id="feLocation" value="${_esc(r.location || '')}" placeholder="예) 회의실 A, 현장"></div>
                <div class="form-group"><label class="form-label">교육 시간</label>
                    <input class="form-input" id="feDuration" value="${_esc(r.duration || '')}" placeholder="예) 1시간, 30분"></div>
            </div>
            <div class="form-group"><label class="form-label">교육 내용</label>
                <textarea class="form-textarea" id="feContent" rows="4" placeholder="교육 내용을 입력하세요.">${_esc(r.content || '')}</textarea></div>
            <div class="form-group"><label class="form-label">참가자</label>
                <div id="feParticipantsBox" style="display:flex;flex-wrap:wrap;gap:6px;padding:8px;border:1px solid var(--border-color);border-radius:8px;min-height:42px;background:var(--bg-secondary);">
                    ${_participantCheckboxes(r.participants || [])}
                </div>
            </div>
        </div>`;
    }

    function _openAdd() {
        UIUtils.showModal('소방 안전 교육 등록', _formHtml(), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="FireEduModule._save()">저장</button>`, 'xl');
    }

    function _edit(id) {
        const r = _rows.find(x => x.id === id);
        if (!r) return;
        UIUtils.showModal('소방 안전 교육 수정', _formHtml(r), `
            <button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
            <button class="btn btn-primary" onclick="FireEduModule._save('${_js(id)}')">저장</button>`, 'xl');
    }

    async function _save(id = '') {
        const g = i => document.getElementById(i)?.value?.trim() || '';
        const date = g('feDate'), topic = g('feTopic');
        if (!date || !topic) { UIUtils.toast('교육일과 교육 주제는 필수입니다.', 'warning'); return; }
        const box = document.getElementById('feParticipantsBox');
        const participants = box ? Array.from(box.querySelectorAll('input[type=checkbox]:checked')).map(cb => cb.value) : [];
        const row = { id: id || SafetyCommon.genId(), date, topic,
            instructor: g('feInstructor'), location: g('feLocation'),
            duration: g('feDuration'), content: g('feContent'),
            participants, updatedAt: new Date().toISOString() };
        if (id) { const i = _rows.findIndex(x => x.id === id); if (i !== -1) _rows[i] = row; }
        else _rows.unshift(row);
        await SafetyCommon.save(KEY, _rows);
        UIUtils.closeModal();
        UIUtils.toast(id ? '수정되었습니다.' : '교육 일지가 등록되었습니다.', 'success');
        _draw(document.getElementById('contentArea'));
    }

    function _del(id) {
        UIUtils.confirm('이 교육 일지를 삭제하시겠습니까?', async function () {
            _rows = _rows.filter(x => x.id !== id);
            await SafetyCommon.save(KEY, _rows);
            UIUtils.toast('삭제되었습니다.', 'success');
            _draw(document.getElementById('contentArea'));
        });
    }

    function _setMonth(v) { _month = v; _draw(document.getElementById('contentArea')); }

    return { render, _openAdd, _edit, _save, _del, _setMonth };
})();
