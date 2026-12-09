/**
 * 도료컨트롤 — 로봇별 도료 컨트롤(컬러/패턴 조건) 기준값 관리
 * 화면: 도장로봇 페이지(paint-robot)의 「도료 컨트롤」 보기. render(host, line) 로 그린다 (라인 탭은 도장로봇 것을 쓴다)
 * 도료 컨트롤 1건 = 라인 + 로봇 + 도료 컨트롤명, CH 1~5 각각 무화 · 패턴 · 도료 압력(bar).
 * 저장: app_config 의 'paint_controller_data' (서버·DB 변경 없음). 이름 후보는 「로봇 프로그램 기준서」 도료 컨트롤 칸.
 */
var PaintControllerModule = (function () {
    'use strict';

    const KEY = 'paint_controller_data';
    const PAGE_ID = 'paint-robot';   // 도장로봇 페이지 안의 화면 — 권한도 도장로봇과 같다
    const CH = 5;
    const ROBOT_COUNT = { A: 6, B: 4 };
    let _line = 'A', _robot = 0, _search = '';
    let _items = null;     // [{id,line,robot,name,ch:[{atom,pattern,pressure}],note,updatedAt,updatedBy}]
    let _container = null;
    let _editId = null;

    const _esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const _canWrite = () => typeof AuthModule !== 'undefined' && AuthModule.canWritePage && AuthModule.canWritePage(PAGE_ID);
    const _emptyCh = () => Array.from({ length: CH }, () => ({ atom: '', pattern: '', pressure: '' }));

    async function render(container, line) {
        _container = container;
        if (line) _line = line === 'B' ? 'B' : 'A';
        _robot = 0;
        container.innerHTML = '<div style="padding:60px;text-align:center;color:var(--text-muted);">불러오는 중...</div>';
        try {
            const v = await Storage.getConfigValue(KEY);
            _items = Array.isArray(v) ? v : [];
        } catch (e) {
            container.innerHTML = `<div class="empty-state"><p style="color:#dc2626;">${_esc(e.message || e)}</p></div>`;
            return;
        }
        _draw();
    }

    async function _persist() {
        await Storage.setConfigValue(KEY, _items);
    }

    // 기준서 데이터(저장본 또는 기본값)에서 로봇별 도료 컨트롤 이름. 기준서가 아직 로드되지 않았으면 빈 목록.
    async function _stdNames() {
        const rows = (typeof RobotPgStdModule !== 'undefined' && Storage.isStoreReady(DB.STORES.ROBOT_PG_STD_DATA))
            ? await RobotPgStdModule.getLineRows(_line) : [];
        const out = {};
        for (let n = 1; n <= ROBOT_COUNT[_line]; n++) {
            const set = new Set();
            rows.forEach(r => {
                const v = r['r' + n + 'c'];
                if (v != null && String(v).trim() && !/^x$/i.test(String(v).trim())) set.add(String(v).trim());
            });
            out[n] = [...set];
        }
        return out;
    }

    function _draw() {
        if (!_container) return;
        const n = ROBOT_COUNT[_line];
        const q = _search.trim().toUpperCase();
        const rows = _items.filter(x => x.line === _line && (!_robot || x.robot === _robot) && (!q || String(x.name).toUpperCase().includes(q)))
            .sort((a, b) => a.robot - b.robot || String(a.name).localeCompare(String(b.name), 'ko', { numeric: true }));
        const canW = _canWrite();
        const TH = 'style="white-space:nowrap;padding:6px 8px;text-align:center;"';
        const TDn = 'style="white-space:nowrap;padding:5px 8px;text-align:right;"';
        const robotBtn = (no, label) => `<button type="button" class="btn btn-sm ${_robot === no ? 'btn-primary' : 'btn-outline'}" onclick="PaintControllerModule.setRobot(${no})" style="white-space:nowrap;">${label}</button>`;
        const head2 = Array.from({ length: CH }, () => `<th ${TH}>무화</th><th ${TH}>패턴</th><th ${TH}>압력(bar)</th>`).join('');
        const head1 = Array.from({ length: CH }, (_, i) => `<th colspan="3" ${TH} style="white-space:nowrap;padding:6px 8px;text-align:center;border-left:2px solid var(--border-color);">CH ${i + 1}</th>`).join('');
        const body = rows.map(x => `<tr>
            <td style="white-space:nowrap;padding:5px 8px;">Robot #${x.robot}</td>
            <td style="white-space:nowrap;padding:5px 8px;"><b>${_esc(x.name)}</b></td>
            ${Array.from({ length: CH }, (_, i) => {
                const c = (x.ch || [])[i] || {};
                return `<td ${TDn.replace('padding:5px 8px;', 'padding:5px 8px;border-left:2px solid var(--border-color);')}>${_esc(c.atom)}</td><td ${TDn}>${_esc(c.pattern)}</td><td ${TDn}>${_esc(c.pressure)}</td>`;
            }).join('')}
            <td style="white-space:nowrap;padding:5px 8px;color:var(--text-muted);font-size:.74rem;">${_esc(x.note || '')}</td>
            ${canW ? `<td style="white-space:nowrap;padding:5px 8px;">
                <button class="btn btn-outline btn-sm" style="padding:1px 8px;" onclick="PaintControllerModule.openEdit('${x.id}')">수정</button>
                <button class="btn btn-outline btn-sm" style="padding:1px 8px;color:#dc2626;" onclick="PaintControllerModule.remove('${x.id}')">삭제</button></td>` : ''}
        </tr>`).join('');
        _container.innerHTML = `
        <div class="fade-in-up">
            <div style="font-size:.78rem;color:var(--text-muted);padding:8px 4px 0;">로봇별 도료 컨트롤의 CH 1~5 무화 · 패턴 · 도료 압력(bar) 기준값</div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 4px;">
                ${robotBtn(0, '전체')}${Array.from({ length: n }, (_, i) => robotBtn(i + 1, `Robot #${i + 1}`)).join('')}
                <input class="form-input" placeholder="도료 컨트롤 검색" value="${_esc(_search)}" oninput="PaintControllerModule.setSearch(this.value)" style="width:11em;">
                <span style="margin-left:auto;display:flex;gap:6px;">
                ${canW ? `<button class="btn btn-outline btn-sm" style="white-space:nowrap;" onclick="PaintControllerModule.importFromStd()" title="로봇 프로그램 기준서의 도료 컨트롤 이름 중 아직 없는 것을 빈 값으로 추가"><span class="material-symbols-outlined">playlist_add</span> 기준서에서 이름 가져오기</button>
                <button class="btn btn-primary btn-sm" style="white-space:nowrap;" onclick="PaintControllerModule.openEdit('')"><span class="material-symbols-outlined">add</span> 도료 컨트롤 추가</button>` : ''}</span>
            </div>
            <div class="card" style="padding:0;overflow:hidden;"><div style="overflow-x:auto;">
            ${rows.length ? `<table class="data-table data-table--content" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;font-size:.8rem;">
                <thead><tr><th rowspan="2" ${TH}>로봇</th><th rowspan="2" ${TH}>도료 컨트롤</th>${head1}<th rowspan="2" ${TH}>비고</th>${canW ? `<th rowspan="2" ${TH}></th>` : ''}</tr>
                <tr>${head2}</tr></thead><tbody>${body}</tbody></table>`
                : '<div style="padding:40px;text-align:center;color:var(--text-muted);">등록된 도료 컨트롤이 없습니다. 「기준서에서 이름 가져오기」 또는 「도료 컨트롤 추가」로 시작하세요.</div>'}
            </div></div>
        </div>`;
    }

    let _names = {};
    async function openEdit(id) {
        _names = await _stdNames();
        if (!_canWrite()) { UIUtils.toast('도료컨트롤 쓰기 권한이 없습니다.', 'warning'); return; }
        _editId = id || null;
        const x = id ? _items.find(i => i.id === id) : null;
        const names = _names;
        const robot = x ? x.robot : (_robot || 1);
        const inp = (cls, v, w) => `<input class="form-input ${cls}" inputmode="decimal" value="${_esc(v)}" style="width:${w};text-align:right;">`;
        const label = 'font-size:.78rem;font-weight:700;color:var(--text-secondary);white-space:nowrap;';
        UIUtils.openModal({
            title: `도료 컨트롤 ${x ? '수정' : '추가'} — ${_line}라인`,
            size: 'lg',
            body: `
            <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px;">
                <div style="display:flex;flex-direction:column;gap:4px;"><span style="${label}">로봇 *</span>
                    <select class="form-select" id="pcRobot" style="width:auto;" onchange="PaintControllerModule.refreshNames()">
                        ${Array.from({ length: ROBOT_COUNT[_line] }, (_, i) => `<option value="${i + 1}" ${robot === i + 1 ? 'selected' : ''}>Robot #${i + 1}</option>`).join('')}
                    </select></div>
                <div style="display:flex;flex-direction:column;gap:4px;"><span style="${label}">도료 컨트롤 *</span>
                    <input class="form-input" id="pcName" list="pcNames" value="${_esc(x ? x.name : '')}" style="min-width:12em;" autocomplete="off">
                    <datalist id="pcNames">${(names[robot] || []).map(v => `<option value="${_esc(v)}">`).join('')}</datalist></div>
                <div style="display:flex;flex-direction:column;gap:4px;flex:1;min-width:10em;"><span style="${label}">비고</span>
                    <input class="form-input" id="pcNote" value="${_esc(x ? x.note : '')}"></div>
            </div>
            <table class="data-table data-table--content" style="width:auto;table-layout:auto;border-collapse:collapse;">
                <thead><tr><th style="padding:6px 10px;white-space:nowrap;">CH</th><th style="padding:6px 10px;white-space:nowrap;">무화</th><th style="padding:6px 10px;white-space:nowrap;">패턴</th><th style="padding:6px 10px;white-space:nowrap;">도료 압력 (bar)</th></tr></thead>
                <tbody>${Array.from({ length: CH }, (_, i) => {
                    const c = (x && x.ch && x.ch[i]) || {};
                    return `<tr><td style="padding:4px 10px;white-space:nowrap;text-align:center;"><b>CH ${i + 1}</b></td>
                        <td style="padding:4px 10px;">${inp('pc-atom', c.atom, '7em')}</td>
                        <td style="padding:4px 10px;">${inp('pc-pat', c.pattern, '7em')}</td>
                        <td style="padding:4px 10px;">${inp('pc-prs', c.pressure, '8em')}</td></tr>`;
                }).join('')}</tbody></table>`,
            buttons: [
                { label: '저장', class: 'btn-primary', onClick: (e) => UIUtils.guardClick('pc-save', _save, e) },
                { label: '취소', class: 'btn-secondary', onClick: () => UIUtils.closeModal() }
            ]
        });
    }

    function refreshNames() {
        const no = Number(document.getElementById('pcRobot').value);
        const dl = document.getElementById('pcNames');
        if (dl) dl.innerHTML = (_names[no] || []).map(v => `<option value="${_esc(v)}">`).join('');
    }

    async function _save() {
        const robot = Number(document.getElementById('pcRobot').value);
        const name = document.getElementById('pcName').value.trim();
        if (!robot || !name) { UIUtils.toast('로봇과 도료 컨트롤 이름을 입력하세요.', 'warning'); return; }
        const val = cls => [...document.querySelectorAll('.' + cls)].map(e => e.value.trim());
        const at = val('pc-atom'), pt = val('pc-pat'), pr = val('pc-prs');
        for (const v of pr) {
            if (v !== '' && !Number.isFinite(Number(v))) { UIUtils.toast('도료 압력은 숫자(bar)로 입력하세요.', 'warning'); return; }
        }
        const ch = Array.from({ length: CH }, (_, i) => ({ atom: at[i], pattern: pt[i], pressure: pr[i] }));
        const dup = _items.find(i => i.line === _line && i.robot === robot && i.name === name && i.id !== _editId);
        if (dup) { UIUtils.toast('같은 로봇에 같은 이름의 도료 컨트롤이 이미 있습니다.', 'warning'); return; }
        const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser && AuthModule.getCurrentUser()) || {};
        const meta = { updatedAt: new Date().toISOString(), updatedBy: user.name || user.id || '' };
        const next = _items.slice();
        const note = document.getElementById('pcNote').value.trim();
        if (_editId) {
            const i = next.findIndex(x => x.id === _editId);
            next[i] = { ...next[i], robot, name, ch, note, ...meta };
        } else {
            next.push({ id: 'pc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), line: _line, robot, name, ch, note, ...meta });
        }
        const prev = _items; _items = next;
        try { await _persist(); } catch (e) { _items = prev; UIUtils.toast('저장 실패: ' + (e.message || e), 'error'); return; }
        UIUtils.closeModal(); UIUtils.toast('저장되었습니다.', 'success'); _draw();
    }

    async function remove(id) {
        if (!_canWrite()) return;
        const x = _items.find(i => i.id === id);
        if (!x || !confirm(`Robot #${x.robot} '${x.name}' 도료 컨트롤을 삭제할까요?`)) return;
        const prev = _items; _items = _items.filter(i => i.id !== id);
        try { await _persist(); } catch (e) { _items = prev; UIUtils.toast('삭제 실패: ' + (e.message || e), 'error'); return; }
        _draw();
    }

    async function importFromStd() {
        if (!_canWrite()) return;
        const names = await _stdNames();
        const add = [];
        Object.keys(names).forEach(no => names[no].forEach(nm => {
            if (!_items.some(i => i.line === _line && i.robot === Number(no) && i.name === nm))
                add.push({ id: 'pc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), line: _line, robot: Number(no), name: nm, ch: _emptyCh(), note: '', updatedAt: new Date().toISOString(), updatedBy: '' });
        }));
        if (!add.length) { UIUtils.toast('추가할 이름이 없습니다.', 'info'); return; }
        if (!confirm(`${_line}라인 기준서의 도료 컨트롤 ${add.length}건을 빈 값으로 추가할까요?`)) return;
        const prev = _items; _items = _items.concat(add);
        try { await _persist(); } catch (e) { _items = prev; UIUtils.toast('저장 실패: ' + (e.message || e), 'error'); return; }
        _draw();
    }

    function setRobot(n) { _robot = Number(n) || 0; _draw(); }
    function setSearch(v) { _search = v; _draw(); const i = _container.querySelector('input[oninput]'); if (i) { i.focus(); i.setSelectionRange(v.length, v.length); } }

    return { render, setRobot, setSearch, openEdit, refreshNames, remove, importFromStd };
})();
