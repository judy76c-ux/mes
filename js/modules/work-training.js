/**
 * 작업교육 (공정 품질)
 *  - 교육 자료: 공정별 교육 자료(내용/링크) + 교육 주기(개월) + 대상 인원
 *  - 교육 기록: 교육 실시일·강사·참석자
 *  - 교육 현황: 자료별 대상 인원의 최근 교육일 → 주기 초과/임박/미실시 체크
 * 저장: Storage Config (work_training_materials_v1 / work_training_records_v1)
 */
var WorkTrainingModule = (function () {
    const KEY_MATERIALS = 'work_training_materials_v1';
    const KEY_RECORDS = 'work_training_records_v1';
    const PROCESSES = ['공통', '수입검사', '사출', '배합', '도장-A', '도장-B', '레이저', '출하검사', '포장/출하'];
    const DUE_SOON_DAYS = 30;

    let _tab = 'status';
    let _process = '';
    let _materials = [];
    let _records = [];

    function _esc(v) {
        return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function _js(v) { return String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' '); }
    function _today() { return UIUtils.today(); }
    function _genId() { return 'wt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

    async function _load(key) {
        try {
            const rows = await Storage.getConfigValue(key);
            return Array.isArray(rows) ? rows : [];
        } catch (e) { return []; }
    }
    async function _save(key, rows) { await Storage.setConfigValue(key, rows); }

    function _people() {
        const ops = (Storage.getAll(DB.STORES.OPERATORS) || []).map(o => o.name);
        const ins = (Storage.getAll(DB.STORES.INSPECTORS) || []).map(i => i.name);
        return Array.from(new Set(ops.concat(ins).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ko'));
    }

    function _addMonths(ymd, months) {
        const d = new Date(ymd + 'T00:00:00');
        if (isNaN(d.getTime())) return '';
        d.setMonth(d.getMonth() + Number(months || 0));
        const p = n => String(n).padStart(2, '0');
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    }
    function _daysBetween(fromYmd, toYmd) {
        return Math.round((new Date(toYmd + 'T00:00:00') - new Date(fromYmd + 'T00:00:00')) / 86400000);
    }

    // 자료 1건 × 대상 1명 → 상태
    function _personStatus(material, name) {
        const last = _records
            .filter(r => r.materialId === material.id && (r.attendees || []).includes(name))
            .map(r => r.date).sort().pop() || '';
        if (!last) return { key: 'none', label: '미실시', last: '', due: '' };
        const due = _addMonths(last, material.cycleMonths || 6);
        const left = _daysBetween(_today(), due);
        if (left < 0) return { key: 'over', label: '주기 초과 ' + (-left) + '일', last: last, due: due };
        if (left <= DUE_SOON_DAYS) return { key: 'soon', label: 'D-' + left, last: last, due: due };
        return { key: 'ok', label: '정상', last: last, due: due };
    }

    function _badge(st) {
        const map = {
            ok:   'background:#dcfce7;color:#15803d;border:1px solid #86efac;',
            soon: 'background:#fef3c7;color:#b45309;border:1px solid #fcd34d;',
            over: 'background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;',
            none: 'background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;'
        };
        return `<span style="display:inline-block;padding:2px 9px;border-radius:999px;font-size:0.76rem;font-weight:700;white-space:nowrap;${map[st.key]}">${_esc(st.label)}</span>`;
    }

    function _nav() {
        const tabs = [
            { id: 'status', label: '교육 현황', icon: 'fact_check' },
            { id: 'materials', label: '교육 자료', icon: 'menu_book' },
            { id: 'records', label: '교육 기록', icon: 'history_edu' }
        ];
        return '<div class="mes-apple-menu-hero" style="padding:14px 18px;margin-bottom:16px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;">' +
            tabs.filter(t => AuthModule.canAccessTab('work-training', t.id)).map(t => {
                const a = t.id === _tab;
                return `<button type="button" onclick="WorkTrainingModule.setTab('${t.id}')"
                    style="display:flex;align-items:center;gap:8px;padding:10px 16px;border-radius:12px;cursor:pointer;
                    border:${a ? '2px solid var(--accent-blue)' : '1.5px solid var(--border-color)'};background:var(--bg-primary);color:var(--text-primary);font-weight:700;">
                    <span class="material-symbols-outlined" style="font-size:22px;color:${a ? 'var(--accent-blue)' : 'var(--text-muted)'};">${t.icon}</span>${t.label}</button>`;
            }).join('') +
            `<select class="form-select" style="margin-left:auto;min-width:140px;" onchange="WorkTrainingModule.setProcess(this.value)">
                <option value="">전체 공정</option>
                ${PROCESSES.map(p => `<option value="${_esc(p)}" ${p === _process ? 'selected' : ''}>${_esc(p)}</option>`).join('')}
            </select></div>`;
    }

    function _filteredMaterials() {
        return _materials.filter(m => !_process || m.process === _process);
    }

    /* ── 교육 현황 ── */
    function _statusHtml() {
        const mats = _filteredMaterials();
        if (!mats.length) {
            return '<div class="card"><div class="card-body" style="text-align:center;padding:40px;color:var(--text-muted);">등록된 교육 자료가 없습니다. 「교육 자료」 탭에서 공정별 교육 자료를 먼저 등록하세요.</div></div>';
        }
        const counts = { ok: 0, soon: 0, over: 0, none: 0 };
        const blocks = mats.map(m => {
            const targets = m.targets || [];
            const rows = targets.map(n => ({ name: n, st: _personStatus(m, n) }));
            rows.forEach(r => { counts[r.st.key]++; });
            const body = rows.length ? rows.map(r => `<tr>
                    <td style="padding:7px 10px;white-space:nowrap;"><strong>${_esc(r.name)}</strong></td>
                    <td style="padding:7px 10px;white-space:nowrap;">${_esc(r.st.last || '-')}</td>
                    <td style="padding:7px 10px;white-space:nowrap;">${_esc(r.st.due || '-')}</td>
                    <td style="padding:7px 10px;white-space:nowrap;">${_badge(r.st)}</td></tr>`).join('')
                : '<tr><td colspan="4" style="padding:12px;color:var(--text-muted);">대상 인원이 지정되지 않았습니다. 교육 자료에서 대상 인원을 선택하세요.</td></tr>';
            return `<div class="card" style="margin-bottom:12px;">
                <div class="card-header" style="flex-wrap:wrap;gap:8px;">
                    <h4 style="margin:0;"><span class="badge badge-info">${_esc(m.process)}</span> ${_esc(m.title)}</h4>
                    <span style="font-size:0.8rem;color:var(--text-muted);">교육 주기 ${_esc(m.cycleMonths || 6)}개월 · 대상 ${targets.length}명</span>
                    <button class="btn btn-sm btn-primary" style="margin-left:auto;" onclick="WorkTrainingModule.openRecord('${_js(m.id)}')">교육 실시 등록</button>
                </div>
                <div class="card-body" style="padding:0;"><div class="data-table-wrapper" style="overflow-x:auto;">
                    <table class="data-table" style="width:max-content;min-width:420px;">
                        <thead><tr><th>성명</th><th>최근 교육일</th><th>다음 교육 예정</th><th>상태</th></tr></thead>
                        <tbody>${body}</tbody></table></div></div></div>`;
        }).join('');
        const stat = (tone, v, l) => `<div class="stat-card ${tone}"><div class="stat-card-value">${v}</div><div class="stat-card-label">${l}</div></div>`;
        return `<div class="stat-cards" style="margin-bottom:14px;">
            ${stat('green', counts.ok, '정상')}${stat('orange', counts.soon, '임박(' + DUE_SOON_DAYS + '일 이내)')}
            ${stat('red', counts.over, '주기 초과')}${stat('purple', counts.none, '미실시')}</div>` + blocks;
    }

    /* ── 교육 자료 ── */
    function _materialsHtml() {
        const mats = _filteredMaterials();
        const rows = mats.length ? mats.map(m => `<tr>
                <td style="padding:8px 10px;white-space:nowrap;"><span class="badge badge-info">${_esc(m.process)}</span></td>
                <td style="padding:8px 10px;"><strong>${_esc(m.title)}</strong>${m.rev ? ` <span style="font-size:0.75rem;color:var(--text-muted);">Rev.${_esc(m.rev)}</span>` : ''}
                    ${m.content ? `<div style="font-size:0.8rem;color:var(--text-secondary);white-space:pre-wrap;max-width:520px;">${_esc(m.content)}</div>` : ''}</td>
                <td style="padding:8px 10px;white-space:nowrap;">${m.link ? `<a href="${_esc(m.link)}" target="_blank" rel="noopener">자료 열기</a>` : '-'}</td>
                <td style="padding:8px 10px;text-align:center;white-space:nowrap;">${_esc(m.cycleMonths || 6)}개월</td>
                <td style="padding:8px 10px;text-align:center;white-space:nowrap;">${(m.targets || []).length}명</td>
                <td style="padding:8px 10px;white-space:nowrap;">
                    <button class="btn btn-sm btn-outline" onclick="WorkTrainingModule.openMaterial('${_js(m.id)}')">수정</button>
                    <button class="btn btn-sm btn-danger" onclick="WorkTrainingModule.removeMaterial('${_js(m.id)}')">삭제</button></td></tr>`).join('')
            : '<tr><td colspan="6" style="text-align:center;padding:30px;color:var(--text-muted);">등록된 교육 자료가 없습니다.</td></tr>';
        return `<div class="card"><div class="card-header">
                <h4 style="margin:0;">공정별 교육 자료</h4>
                <button class="btn btn-primary" style="margin-left:auto;" onclick="WorkTrainingModule.openMaterial()"><span class="material-symbols-outlined">add</span> 교육 자료 등록</button></div>
            <div class="card-body" style="padding:0;"><div class="data-table-wrapper" style="overflow-x:auto;">
                <table class="data-table" style="width:100%;"><thead><tr><th>공정</th><th>교육 자료</th><th>링크</th><th>교육 주기</th><th>대상 인원</th><th>작업</th></tr></thead>
                <tbody>${rows}</tbody></table></div></div></div>`;
    }

    function _checkboxes(selected, idPrefix) {
        const people = _people();
        if (!people.length) return '<span style="font-size:.8rem;color:var(--text-muted);">등록된 작업자/검사자가 없습니다.</span>';
        return people.map(n => `<label style="display:flex;align-items:center;gap:4px;font-size:.82rem;cursor:pointer;padding:3px 8px;">
                <input type="checkbox" value="${_esc(n)}" ${selected.includes(n) ? 'checked' : ''} style="margin:0;">${_esc(n)}</label>`).join('');
    }

    function openMaterial(id) {
        const m = _materials.find(x => x.id === id) || {};
        const body = `<div style="display:grid;gap:12px;">
            <div style="display:grid;grid-template-columns:1fr 2fr 1fr;gap:12px;">
                <div class="form-group"><label class="form-label">공정 *</label>
                    <select class="form-select" id="wtProcess">${PROCESSES.map(p => `<option ${p === (m.process || _process) ? 'selected' : ''}>${_esc(p)}</option>`).join('')}</select></div>
                <div class="form-group"><label class="form-label">교육 자료명 *</label>
                    <input class="form-input" id="wtTitle" value="${_esc(m.title || '')}" placeholder="예) 도장 작업 표준 교육"></div>
                <div class="form-group"><label class="form-label">교육 주기(개월) *</label>
                    <input type="number" min="1" class="form-input" id="wtCycle" value="${_esc(m.cycleMonths || 6)}"></div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 3fr;gap:12px;">
                <div class="form-group"><label class="form-label">개정</label><input class="form-input" id="wtRev" value="${_esc(m.rev || '')}" placeholder="예) 0"></div>
                <div class="form-group"><label class="form-label">자료 링크/경로</label><input class="form-input" id="wtLink" value="${_esc(m.link || '')}" placeholder="https://... (문서·영상 위치)"></div>
            </div>
            <div class="form-group"><label class="form-label">교육 내용</label>
                <textarea class="form-textarea" id="wtContent" rows="5" placeholder="교육 항목·핵심 내용을 입력하세요.">${_esc(m.content || '')}</textarea></div>
            <div class="form-group"><label class="form-label">대상 인원 (주기 교육을 받아야 하는 인원)</label>
                <div id="wtTargets" style="display:flex;flex-wrap:wrap;gap:6px;padding:8px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-secondary);">${_checkboxes(m.targets || [])}</div></div></div>`;
        UIUtils.showModal(m.id ? '교육 자료 수정' : '교육 자료 등록', body,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="WorkTrainingModule.saveMaterial('${_js(m.id || '')}')">저장</button>`, 'xl');
    }

    async function saveMaterial(id) {
        if (_denyWrite()) return;
        const g = i => (document.getElementById(i)?.value || '').trim();
        const title = g('wtTitle');
        const cycle = Number(g('wtCycle'));
        if (!title) { UIUtils.toast('교육 자료명을 입력하세요.', 'warning'); return; }
        if (!(cycle >= 1)) { UIUtils.toast('교육 주기(개월)를 입력하세요.', 'warning'); return; }
        const targets = Array.from(document.querySelectorAll('#wtTargets input:checked')).map(c => c.value);
        const row = { id: id || _genId(), process: g('wtProcess'), title: title, rev: g('wtRev'), link: g('wtLink'),
            content: g('wtContent'), cycleMonths: cycle, targets: targets, updatedAt: new Date().toISOString() };
        const i = _materials.findIndex(x => x.id === id);
        if (i >= 0) _materials[i] = row; else _materials.unshift(row);
        await _save(KEY_MATERIALS, _materials);
        UIUtils.closeModal();
        UIUtils.toast('교육 자료가 저장되었습니다.', 'success');
        _draw();
    }

    function removeMaterial(id) {
        if (_denyWrite()) return;
        UIUtils.confirm('이 교육 자료를 삭제하시겠습니까? (교육 기록은 유지됩니다)', async function () {
            _materials = _materials.filter(x => x.id !== id);
            await _save(KEY_MATERIALS, _materials);
            _draw();
        });
    }

    /* ── 교육 기록 ── */
    function _recordsHtml() {
        const matById = new Map(_materials.map(m => [m.id, m]));
        const list = _records
            .filter(r => !_process || (matById.get(r.materialId) || {}).process === _process)
            .sort((a, b) => String(b.date).localeCompare(String(a.date)));
        const rows = list.length ? list.map(r => {
            const m = matById.get(r.materialId) || {};
            return `<tr>
                <td style="padding:8px 10px;white-space:nowrap;">${_esc(r.date)}</td>
                <td style="padding:8px 10px;white-space:nowrap;"><span class="badge badge-info">${_esc(m.process || '-')}</span></td>
                <td style="padding:8px 10px;">${_esc(m.title || '(삭제된 자료)')}</td>
                <td style="padding:8px 10px;white-space:nowrap;">${_esc(r.trainer || '-')}</td>
                <td style="padding:8px 10px;font-size:0.82rem;">${(r.attendees || []).length}명 · ${_esc((r.attendees || []).join(', '))}</td>
                <td style="padding:8px 10px;white-space:nowrap;"><button class="btn btn-sm btn-danger" onclick="WorkTrainingModule.removeRecord('${_js(r.id)}')">삭제</button></td></tr>`;
        }).join('') : '<tr><td colspan="6" style="text-align:center;padding:30px;color:var(--text-muted);">교육 기록이 없습니다.</td></tr>';
        return `<div class="card"><div class="card-header">
                <h4 style="margin:0;">교육 실시 기록</h4>
                <button class="btn btn-primary" style="margin-left:auto;" onclick="WorkTrainingModule.openRecord()"><span class="material-symbols-outlined">add</span> 교육 실시 등록</button></div>
            <div class="card-body" style="padding:0;"><div class="data-table-wrapper" style="overflow-x:auto;">
                <table class="data-table" style="width:100%;"><thead><tr><th>교육일</th><th>공정</th><th>교육 자료</th><th>강사</th><th>참석자</th><th>작업</th></tr></thead>
                <tbody>${rows}</tbody></table></div></div></div>`;
    }

    function openRecord(materialId) {
        if (!_materials.length) { UIUtils.toast('교육 자료를 먼저 등록하세요.', 'warning'); return; }
        const sel = materialId || (_filteredMaterials()[0] || _materials[0]).id;
        const m = _materials.find(x => x.id === sel) || {};
        const body = `<div style="display:grid;gap:12px;">
            <div style="display:grid;grid-template-columns:1fr 2fr 1fr;gap:12px;">
                <div class="form-group"><label class="form-label">교육일 *</label><input type="date" class="form-input" id="wtrDate" value="${_today()}"></div>
                <div class="form-group"><label class="form-label">교육 자료 *</label>
                    <select class="form-select" id="wtrMaterial" onchange="WorkTrainingModule.onRecordMaterialChange(this.value)">
                        ${_materials.map(x => `<option value="${_esc(x.id)}" ${x.id === sel ? 'selected' : ''}>[${_esc(x.process)}] ${_esc(x.title)}</option>`).join('')}</select></div>
                <div class="form-group"><label class="form-label">강사</label><input class="form-input" id="wtrTrainer" placeholder="강사 성명"></div>
            </div>
            <div class="form-group"><label class="form-label">참석자 (대상 인원이 기본 선택됩니다)</label>
                <div id="wtrAttendees" style="display:flex;flex-wrap:wrap;gap:6px;padding:8px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-secondary);">${_checkboxes(m.targets || [])}</div></div>
            <div class="form-group"><label class="form-label">비고</label><input class="form-input" id="wtrNote"></div></div>`;
        UIUtils.showModal('교육 실시 등록', body,
            `<button class="btn btn-secondary" onclick="UIUtils.closeModal()">취소</button>
             <button class="btn btn-primary" onclick="WorkTrainingModule.saveRecord()">저장</button>`, 'xl');
    }

    function onRecordMaterialChange(id) {
        const m = _materials.find(x => x.id === id) || {};
        const box = document.getElementById('wtrAttendees');
        if (box) box.innerHTML = _checkboxes(m.targets || []);
    }

    async function saveRecord() {
        if (_denyWrite()) return;
        const g = i => (document.getElementById(i)?.value || '').trim();
        const materialId = g('wtrMaterial');
        const date = g('wtrDate');
        const attendees = Array.from(document.querySelectorAll('#wtrAttendees input:checked')).map(c => c.value);
        if (!materialId || !date) { UIUtils.toast('교육일과 교육 자료를 선택하세요.', 'warning'); return; }
        if (!attendees.length) { UIUtils.toast('참석자를 1명 이상 선택하세요.', 'warning'); return; }
        _records.unshift({ id: _genId(), materialId: materialId, date: date, trainer: g('wtrTrainer'),
            attendees: attendees, note: g('wtrNote'), createdAt: new Date().toISOString() });
        await _save(KEY_RECORDS, _records);
        UIUtils.closeModal();
        UIUtils.toast('교육 실시가 등록되었습니다.', 'success');
        _draw();
    }

    function removeRecord(id) {
        if (_denyWrite()) return;
        UIUtils.confirm('이 교육 기록을 삭제하시겠습니까?', async function () {
            _records = _records.filter(x => x.id !== id);
            await _save(KEY_RECORDS, _records);
            _draw();
        });
    }

    function _draw() {
        const el = document.getElementById('workTrainingRoot');
        if (!el) return;
        _tab = AuthModule.guardTab('work-training', _tab);
        el.innerHTML = _nav() + (_tab === 'materials' ? _materialsHtml() : _tab === 'records' ? _recordsHtml() : _statusHtml());
    }

    /* 저장·삭제 전에 호출 — 관리/설정 > 역할별 접근 권한의 "입력"(열린 탭 기준)이 없으면 막는다 */
    function _denyWrite() {
        if (typeof AuthModule !== 'undefined' && AuthModule.canWritePage('work-training')) return false;
        UIUtils.toast('입력 권한이 없습니다.', 'warning');
        return true;
    }

    function setTab(t) { _tab = t; _draw(); }
    function setProcess(p) { _process = p; _draw(); }

    async function render(container) {
        container.innerHTML = '<div class="fade-in-up" id="workTrainingRoot"></div>';
        _materials = await _load(KEY_MATERIALS);
        _records = await _load(KEY_RECORDS);
        _draw();
    }

    // 대시보드 등에서 쓸 수 있는 요약: 주기 초과/미실시 건수
    function getOverdueCount() {
        let n = 0;
        _materials.forEach(m => (m.targets || []).forEach(p => {
            const k = _personStatus(m, p).key;
            if (k === 'over' || k === 'none') n++;
        }));
        return n;
    }

    return { render, setTab, setProcess, openMaterial, saveMaterial, removeMaterial, openRecord,
        onRecordMaterialChange, saveRecord, removeRecord, getOverdueCount };
})();
