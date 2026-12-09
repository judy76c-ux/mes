/**
 * 도료 컨트롤 값 입력 — 도장로봇 프로그램 리스트 행의 「도료 컨트롤」 버튼에서 연다.
 * 도료 컨트롤 1건 = 라인 + 로봇 + 도료 컨트롤명, CH 1~5 각각 무화 · 패턴 · 도료 압력(bar).
 * 저장: app_config 의 'paint_controller_data' (서버·DB 변경 없음). 권한은 도장로봇(paint-robot) 쓰기 권한.
 */
var PaintControllerModule = (function () {
    'use strict';

    const KEY = 'paint_controller_data';
    const PAGE_ID = 'paint-robot';
    const CH = 5;
    let _items = null;     // [{id,line,robot,name,ch:[{atom,pattern,pressure}],note,updatedAt,updatedBy}]
    let _ctx = null;       // 열려 있는 입력 창 {line, robot, names, onSaved}

    const _esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const _canWrite = () => typeof AuthModule !== 'undefined' && AuthModule.canWritePage && AuthModule.canWritePage(PAGE_ID);
    const _find = (line, robot, name) => (_items || []).find(i => i.line === line && i.robot === robot && i.name === name);
    const _filled = it => !!it && (it.ch || []).some(c => c && (c.atom !== '' || c.pattern !== '' || c.pressure !== ''));

    async function load() {
        if (_items) return _items;
        const v = await Storage.getConfigValue(KEY);
        _items = Array.isArray(v) ? v : [];
        return _items;
    }

    // 프로그램 리스트 표시용: 이 로봇의 이 이름들 중 값이 입력된 것이 있는가
    function hasData(line, robot, names) {
        return (names || []).some(n => _filled(_find(line, robot, n)));
    }

    // 이 도료 컨트롤에 값이 들어 있는 CH 수 (0~5)
    function chCount(line, robot, name) {
        const it = _find(line, robot, name);
        return it ? (it.ch || []).filter(c => c && (c.atom !== '' || c.pattern !== '' || c.pressure !== '')).length : 0;
    }

    // names: 이 행의 도료 컨트롤 이름들 (예: ['A3 HIGH','A3 BC','A3 LOW'])
    async function openFor(line, robot, names, onSaved) {
        if (!_canWrite()) { UIUtils.toast('도장로봇 쓰기 권한이 없습니다.', 'warning'); return; }
        try { await load(); } catch (e) { UIUtils.toast('불러오기 실패: ' + (e.message || e), 'error'); return; }
        names = (names || []).filter(Boolean);
        if (!names.length) { UIUtils.toast('이 프로그램에는 도료 컨트롤 이름이 없습니다. 로봇 프로그램 기준서에서 먼저 입력하세요.', 'warning'); return; }
        _ctx = { line, robot, names, onSaved };
        const label = 'font-size:.78rem;font-weight:700;color:var(--text-secondary);white-space:nowrap;';
        const inp = (cls, w) => `<input class="form-input ${cls}" inputmode="decimal" style="width:${w};text-align:right;">`;
        UIUtils.openModal({
            title: `도료 컨트롤 입력 — ${line}라인 Robot #${robot}`,
            size: 'lg',
            body: `
            <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px;">
                <div style="display:flex;flex-direction:column;gap:4px;"><span style="${label}">도료 컨트롤 *</span>
                    <select class="form-select" id="pcName" style="width:auto;min-width:12em;" onchange="PaintControllerModule.fill()">
                        ${names.map(n => `<option value="${_esc(n)}">${_esc(n)}${_filled(_find(line, robot, n)) ? ' ✓' : ''}</option>`).join('')}
                    </select></div>
                <div style="display:flex;flex-direction:column;gap:4px;flex:1;min-width:10em;"><span style="${label}">비고</span>
                    <input class="form-input" id="pcNote"></div>
            </div>
            <table class="data-table data-table--content" style="width:auto;table-layout:auto;border-collapse:collapse;">
                <thead><tr><th style="padding:6px 10px;white-space:nowrap;">CH</th><th style="padding:6px 10px;white-space:nowrap;">무화</th><th style="padding:6px 10px;white-space:nowrap;">패턴</th><th style="padding:6px 10px;white-space:nowrap;">도료 압력 (bar)</th></tr></thead>
                <tbody>${Array.from({ length: CH }, (_, i) => `<tr><td style="padding:4px 10px;white-space:nowrap;text-align:center;"><b>CH ${i + 1}</b></td>
                    <td style="padding:4px 10px;">${inp('pc-atom', '7em')}</td><td style="padding:4px 10px;">${inp('pc-pat', '7em')}</td><td style="padding:4px 10px;">${inp('pc-prs', '8em')}</td></tr>`).join('')}</tbody>
            </table>`,
            buttons: [
                { label: '저장', class: 'btn-primary', onClick: (e) => UIUtils.guardClick('pc-save', _save, e) },
                { label: '취소', class: 'btn-secondary', onClick: () => UIUtils.closeModal() }
            ]
        });
        fill();
    }

    // 고른 도료 컨트롤의 저장값을 입력칸에 채운다
    function fill() {
        if (!_ctx) return;
        const it = _find(_ctx.line, _ctx.robot, document.getElementById('pcName').value);
        const set = (cls, key) => [...document.querySelectorAll('.' + cls)].forEach((e, i) => { e.value = (it && it.ch && it.ch[i] && it.ch[i][key]) || ''; });
        set('pc-atom', 'atom'); set('pc-pat', 'pattern'); set('pc-prs', 'pressure');
        document.getElementById('pcNote').value = (it && it.note) || '';
    }

    async function _save() {
        if (!_ctx) return;
        const { line, robot } = _ctx;
        const name = document.getElementById('pcName').value;
        const val = cls => [...document.querySelectorAll('.' + cls)].map(e => e.value.trim());
        const at = val('pc-atom'), pt = val('pc-pat'), pr = val('pc-prs');
        for (const v of at.concat(pt, pr)) {
            if (v !== '' && !Number.isFinite(Number(v))) { UIUtils.toast('무화·패턴·압력은 숫자로 입력하세요.', 'warning'); return; }
        }
        const ch = Array.from({ length: CH }, (_, i) => ({ atom: at[i], pattern: pt[i], pressure: pr[i] }));
        const user = (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser && AuthModule.getCurrentUser()) || {};
        const meta = { updatedAt: new Date().toISOString(), updatedBy: user.name || user.id || '' };
        const note = document.getElementById('pcNote').value.trim();
        const prev = _items;
        const next = _items.slice();
        const i = next.findIndex(x => x.line === line && x.robot === robot && x.name === name);
        if (i >= 0) next[i] = { ...next[i], ch, note, ...meta };
        else next.push({ id: 'pc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), line, robot, name, ch, note, ...meta });
        _items = next;
        try { await Storage.setConfigValue(KEY, _items); } catch (e) { _items = prev; UIUtils.toast('저장 실패: ' + (e.message || e), 'error'); return; }
        const cb = _ctx.onSaved;
        UIUtils.closeModal(); UIUtils.toast(`'${name}' 저장되었습니다.`, 'success');
        if (cb) cb();
    }

    return { load, hasData, chCount, openFor, fill };
})();
