/**
 * 로봇 프로그램 파일(야스카와 JBI) 판 이력 — 「도장로봇」 페이지(paint-robot, js/modules/paint-robot.js) 본문
 * DB 스토어: robot_program_files (원문 content/rawB64 는 목록 조회에서 빠지고 ApiClient.getById 로 받는다)
 *
 * 이력 키: 라인 + 로봇 번호 + 잡 이름(//NAME). 로봇은 A라인 #1~6, B라인 #1~4.
 * 기준 판(isBaseline)과 비교한 변경점, 직전 판과 비교한 변경점을 업로드 때 계산해 둔다.
 * 비교 엔진: js/jbi-diff.js (JbiDiff), 기획: docs/robot-program-file-plan.md
 */
var RobotPgFilesModule = (function () {
    'use strict';

    const STORE = DB.STORES.ROBOT_PROGRAM_FILES;
    const PAGE_ID = 'paint-robot';
    const ROBOT_COUNT = { A: 6, B: 4 };
    // 구분: 개발품은 개발 TRY-OUT, 양산 차종은 4M 변경 또는 정기 백업. (로봇 프로그램 변경이므로 4M 세부 항목은 받지 않는다)
    // 예전 값('TRY-OUT', '4M-Man' 등)으로 올린 판은 _normCat 으로 새 구분에 맞춰 읽는다.
    const CATEGORIES = ['개발 TRY-OUT', '4M 변경', '정기 백업'];
    const CATEGORY_STYLE = {
        '개발 TRY-OUT': 'background:rgba(124,58,237,.12);color:#6d28d9;',
        '4M 변경': 'background:rgba(219,39,119,.12);color:#be185d;',
        '정기 백업': 'background:rgba(100,116,139,.14);color:#475569;'
    };
    function _normCat(cat) {
        if (cat === 'TRY-OUT') return '개발 TRY-OUT';
        if (/^4M-/.test(cat || '')) return '4M 변경';
        return cat || '';
    }
    function _fourMOf(doc) {
        if (doc && doc.fourM) return doc.fourM;
        const m = /^4M-(w+)$/.exec((doc && doc.category) || '');
        return m ? m[1] : '';
    }
    function _catText(doc) {
        const c = _normCat(doc && doc.category);
        const m = c === '4M 변경' ? _fourMOf(doc) : '';
        return c + (m ? ' · ' + m : '');
    }

    let _el = null;
    let _line = 'A';
    let _robotFilter = 0;      // 0 = 전체
    let _search = '';
    let _openKey = '';         // 판 이력을 펼친 잡
    let _waitTimer = null;
    let _pending = [];         // 업로드 대화상자의 분석 결과
    let _analyzeSeq = 0;
    let _lastDiff = null;      // 변경점 창에서 마지막으로 계산한 비교 (보고서 인쇄용)
    const _contentCache = new Map();

    // ── 공용 ─────────────────────────────────────────────
    function _esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function _user() {
        return (typeof AuthModule !== 'undefined' && AuthModule.getCurrentUser) ? AuthModule.getCurrentUser() : null;
    }
    function _userName() {
        const u = _user();
        return u ? String(u.name || u.displayName || u.username || u.id || '') : '';
    }
    function _canWrite() {
        // 도장로봇 쓰기 권한, 또는 기존 로봇 프로그램 기준서 쓰기 권한이 있으면 업로드 가능
        return typeof AuthModule !== 'undefined' && AuthModule.canWritePage
            && (AuthModule.canWritePage(PAGE_ID) || AuthModule.canWritePage('robot-pg-std'));
    }
    function _fmtDate(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d)) return String(iso);
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }
    function _keyOf(line, robot, jobName) { return `${line}|${robot}|${jobName}`; }
    function _docKey(d) { return _keyOf(d.line, d.robot, d.jobName); }
    function _catBadge(doc) {
        const cat = _normCat(doc && doc.category);
        if (!cat) return '';
        return `<span style="display:inline-block;padding:1px 8px;border-radius:999px;font-size:.72rem;font-weight:700;white-space:nowrap;${CATEGORY_STYLE[cat] || ''}">${_esc(_catText(doc))}</span>`;
    }
    function _b64(buffer) {
        const bytes = new Uint8Array(buffer);
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return btoa(s);
    }

    // 라인의 잡별 판 목록 (판 번호 오름차순)
    function _groups(line) {
        const map = new Map();
        (Storage.getAll(STORE) || []).filter(d => d.line === line).forEach(d => {
            const k = _docKey(d);
            if (!map.has(k)) map.set(k, []);
            map.get(k).push(d);
        });
        map.forEach(list => list.sort((a, b) => (a.rev || 0) - (b.rev || 0)));
        return map;
    }
    function _versions(line, robot, jobName) {
        return _groups(line).get(_keyOf(line, robot, jobName)) || [];
    }
    function _baselineOf(list) {
        return list.find(v => v.isBaseline) || null;
    }

    // 원문 받기: 이 창에서 올린 판은 캐시에 원문이 있고, 나머지는 한 건씩 서버에서 받는다
    async function _getFull(doc) {
        if (!doc) return { content: '', rawB64: '' };
        if (doc.content) return { content: doc.content, rawB64: doc.rawB64 || '' };
        if (_contentCache.has(doc.id)) return _contentCache.get(doc.id);
        let full;
        try {
            full = await ApiClient.getById(STORE, doc.id);
        } catch (e) {
            throw new Error('프로그램 원문을 받지 못했습니다. API 서버가 최신인지 확인하세요. (' + (e.message || e) + ')');
        }
        const got = { content: full?.content || '', rawB64: full?.rawB64 || '' };
        _contentCache.set(doc.id, got);
        return got;
    }
    async function getContent(doc) {
        return (await _getFull(doc)).content;
    }
    function _isAdmin() {
        return typeof AuthModule !== 'undefined' && AuthModule.isAdminUser && AuthModule.isAdminUser();
    }
    function _findDoc(id) {
        return (Storage.getAll(STORE) || []).find(d => d.id === id) || null;
    }

    // ── 화면 ─────────────────────────────────────────────
    function render(el, line) {
        _el = el;
        if (line && line !== _line) { _line = line; _robotFilter = 0; _openKey = ''; }
        if (_waitTimer) { clearTimeout(_waitTimer); _waitTimer = null; }
        if (!Storage.isStoreReady(STORE)) {
            el.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;gap:8px;padding:60px 0;color:var(--text-muted);">
                <span class="material-symbols-outlined" style="animation:spin 1s linear infinite;">progress_activity</span> 프로그램 파일 이력 불러오는 중...</div>`;
            const started = Date.now();
            const poll = () => {
                if (!_el || !_el.isConnected) return;
                if (Storage.isStoreReady(STORE) || Date.now() - started > 60000) { _draw(); return; }
                _waitTimer = setTimeout(poll, 400);
            };
            _waitTimer = setTimeout(poll, 400);
            return;
        }
        _draw();
        if (_progOptsLine !== _line) _loadProgramOptions().then(() => _draw());
    }

    function _draw() {
        if (!_el || !_el.isConnected) return;
        const n = ROBOT_COUNT[_line] || 6;
        const groups = _groups(_line);
        const q = _search.trim().toUpperCase();
        const jobs = [...groups.values()]
            .filter(list => !_robotFilter || Number(list[0].robot) === _robotFilter)
            .filter(list => !q || String(list[0].jobName).toUpperCase().includes(q))
            .sort((a, b) => (Number(a[0].robot) - Number(b[0].robot)) || String(a[0].jobName).localeCompare(String(b[0].jobName)));

        const robotBtn = (no, label) => `<button type="button" class="btn btn-sm ${_robotFilter === no ? 'btn-primary' : 'btn-outline'}"
            onclick="RobotPgFilesModule.setRobotFilter(${no})" style="white-space:nowrap;">${label}</button>`;

        _el.innerHTML = `
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 4px;">
                ${robotBtn(0, '전체')}
                ${Array.from({ length: n }, (_, i) => robotBtn(i + 1, `Robot #${i + 1}`)).join('')}
                <input class="form-input" style="width:auto;min-width:12em;height:32px;" placeholder="잡 이름 검색"
                       value="${_esc(_search)}" oninput="RobotPgFilesModule.setSearch(this.value)" id="rpfSearch">
                <span style="margin-left:auto;font-size:.76rem;color:var(--text-muted);white-space:nowrap;">
                    ${_line}라인 잡 ${groups.size}개 · 판 ${[...groups.values()].reduce((s, l) => s + l.length, 0)}개
                </span>
                ${_canWrite() ? `<button class="btn btn-primary btn-sm" onclick="RobotPgFilesModule.openUpload()" style="white-space:nowrap;">
                    <span class="material-symbols-outlined">upload_file</span> JBI 업로드</button>` : ''}
            </div>
            <div style="overflow-x:auto;border:1px solid var(--border-color);border-radius:10px;background:var(--bg-primary, #fff);">
                ${jobs.length ? _jobTable(jobs) : `<div class="empty-state" style="padding:40px 0;">
                    <span class="material-symbols-outlined">description</span>
                    <h4>${groups.size ? '조건에 맞는 잡이 없습니다' : '올린 로봇 프로그램이 없습니다'}</h4>
                    <p style="color:var(--text-muted);">${groups.size ? '로봇 필터나 검색어를 바꿔 보세요.' : '「JBI 업로드」로 야스카와 프로그램 파일(.JBI)을 올리면 판 이력과 변경점이 쌓입니다.'}</p>
                </div>`}
            </div>`;
    }

    const TH = 'style="white-space:nowrap;padding:8px 10px;"';
    const TD = 'style="white-space:nowrap;padding:7px 10px;"';
    const TD_NUM = 'style="white-space:nowrap;padding:7px 10px;text-align:right;"';
    const TD_WRAP = 'style="white-space:pre-wrap;word-break:keep-all;padding:7px 10px;min-width:14em;max-width:34em;"';

    function _jobTable(jobs) {
        const rows = jobs.map(list => {
            const latest = list[list.length - 1];
            const base = _baselineOf(list);
            const key = _docKey(latest);
            const open = key === _openKey;
            let change;
            if (latest.isBaseline) change = '<span style="color:var(--text-muted);">최신 판이 기준</span>';
            else if (!base) change = '<span style="color:var(--accent-orange, #c2410c);">기준 판 없음</span>';
            else {
                const stale = latest.baseId && latest.baseId !== base.id;
                change = _esc(latest.baseSummary || '') + (stale ? ' <span style="color:var(--text-muted);font-size:.72rem;">(예전 기준 대비)</span>' : '');
            }
            return `
                <tr style="cursor:pointer;${open ? 'background:rgba(124,58,237,.06);' : ''}" onclick="RobotPgFilesModule.toggleJob('${_esc(key).replace(/'/g, '&#39;')}')">
                    <td ${TD}><span class="material-symbols-outlined" style="font-size:18px;vertical-align:-4px;color:var(--text-muted);">${open ? 'expand_more' : 'chevron_right'}</span> Robot #${_esc(latest.robot)}</td>
                    <td ${TD}><b>${_esc(latest.jobName)}</b></td>
                    <td ${TD_NUM}>${list.length}</td>
                    <td ${TD}>${base ? `${base.rev}판 · ${_fmtDate(base.uploadedAt).slice(0, 10)}` : '-'}</td>
                    <td ${TD}>${latest.rev}판 · ${_fmtDate(latest.uploadedAt)}</td>
                    <td ${TD}>${_catBadge(latest)}</td>
                    <td ${TD_WRAP}>${change}</td>
                    <td ${TD}>${_esc(latest.uploadedBy || '')}</td>
                </tr>
                ${open ? `<tr><td colspan="8" style="padding:6px 10px 14px 34px;background:rgba(124,58,237,.03);">${_linkBar(latest, list)}${_versionTable(list)}</td></tr>` : ''}`;
        }).join('');
        return `
            <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">
                <thead><tr>
                    <th ${TH}>로봇</th><th ${TH}>잡 이름</th><th ${TH}>판 수</th><th ${TH}>기준 판</th>
                    <th ${TH}>최신 판</th><th ${TH}>구분</th><th ${TH}>최신 판 변경점 (기준 대비)</th><th ${TH}>작성자</th>
                </tr></thead>
                <tbody>${rows}</tbody>
            </table>`;
    }

    function _actionButtons(v, list) {
        const btn = (icon, label, call, extra = '') =>
            `<button type="button" class="btn btn-outline btn-sm" onclick="event.stopPropagation();${call}" title="${label}"
                     style="padding:2px 7px;white-space:nowrap;${extra}"><span class="material-symbols-outlined" style="font-size:16px;">${icon}</span>${label}</button>`;
        const hasCompare = list.length > 1;
        const out = [];
        out.push(btn('analytics', '분석', `RobotPgFilesModule.openAnalysis('${v.id}')`, 'color:#0e7490;border-color:#a5f3fc;'));
        if (hasCompare) out.push(btn('difference', '변경점', `RobotPgFilesModule.openDiff('${v.id}')`));
        out.push(btn('download', '받기', `RobotPgFilesModule.download('${v.id}')`));
        if (_isAdmin() && !v.isBaseline) {
            out.push(btn('verified', '기준 지정', `RobotPgFilesModule.setBaseline('${v.id}')`, 'color:#6d28d9;border-color:#c4b5fd;'));
            out.push(btn('delete', '', `RobotPgFilesModule.deleteVersion('${v.id}')`, 'color:#dc2626;border-color:#fecaca;'));
        }
        return `<div style="display:flex;gap:4px;">${out.join('')}</div>`;
    }

    // 이 잡(모든 판)이 기준서의 어느 프로그램에 연결돼 있는지 보여 주고, 바꿀 수 있게 한다
    function _linkBar(latest, list) {
        const cur = latest.program || '';
        const names = _progOpts[latest.robot] || [];
        const canW = _canWrite();
        const sel = canW ? `<select class="form-select" id="rpfLink_${latest.id}" style="width:auto;max-width:18em;display:inline-block;">
                <option value="">연결 안 함</option>
                ${names.map(n => `<option value="${_esc(n)}" ${n === cur ? 'selected' : ''}>${_esc(n)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-primary btn-sm" style="padding:2px 10px;white-space:nowrap;" onclick="event.stopPropagation();RobotPgFilesModule.linkProgram('${latest.id}')">연결 저장</button>` : '';
        return `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;font-size:.8rem;">
            <span style="color:var(--text-muted);white-space:nowrap;">기준서 프로그램 연결</span>
            <b style="color:${cur ? '#6d28d9' : '#b45309'};white-space:nowrap;">${cur ? _esc(cur) : '연결 안 됨 (프로그램 리스트에 안 나옴)'}</b>
            ${sel}</div>`;
    }

    async function linkProgram(id) {
        const v = _findDoc(id);
        if (!v) return;
        if (!_canWrite()) { UIUtils.toast('도장로봇 쓰기 권한이 없습니다.', 'warning'); return; }
        const prog = (document.getElementById('rpfLink_' + id)?.value || '').trim();
        try {
            for (const x of _versions(v.line, v.robot, v.jobName)) {
                if ((x.program || '') !== prog) await Storage.update(STORE, x.id, { program: prog });
            }
        } catch (e) { UIUtils.toast('프로그램 연결 중 오류: ' + (e.message || e), 'error'); return; }
        UIUtils.toast(prog ? `'${v.jobName}' 파일을 '${prog}' 프로그램에 연결했습니다.` : '프로그램 연결을 해제했습니다.', 'success');
        _draw();
        window.dispatchEvent(new CustomEvent('rpf:saved'));
    }

    function _versionTable(list) {
        const rows = [...list].reverse().map(v => `
            <tr>
                <td ${TD}><b>${v.rev}판</b>${v.isBaseline ? ' <span style="display:inline-block;padding:1px 7px;border-radius:999px;font-size:.7rem;font-weight:800;background:#7c3aed;color:#fff;">기준</span>' : ''}</td>
                <td ${TD}>${_actionButtons(v, list)}</td>
                <td ${TD}>${_fmtDate(v.uploadedAt)}</td>
                <td ${TD}>${_catBadge(v)}</td>
                <td ${TD}>${_esc(v.carModel || '')}</td>
                <td ${TD}>${_esc(v.partName || '')}</td>
                <td ${TD_WRAP}>${_esc(v.reason || '')}</td>
                <td ${TD}>${_esc(v.uploadedBy || '')}</td>
                <td ${TD_WRAP}>${v.isBaseline
                    ? `<span style="color:#6d28d9;font-weight:700;" title="${_esc([v.baselineBy, _fmtDate(v.baselineAt), v.baselineNote].filter(Boolean).join(' · '))}">기준 판</span>${v.baselineNote ? ` <span style="color:var(--text-muted);font-size:.74rem;">${_esc(v.baselineNote)}</span>` : ''}`
                    : _esc(v.baseSummary || '')}</td>
                <td ${TD_WRAP}>${v.prevId ? _esc(v.prevSummary || '') : '<span style="color:var(--text-muted);">-</span>'}</td>
                <td ${TD} title="${_esc(v.encoding || '')} · 저장 시각 ${_esc(v.jobDate || '-')}">${_esc(v.fileName || '')} <span style="color:var(--text-muted);font-size:.72rem;">${v.size ? (v.size / 1024).toFixed(1) + 'KB' : ''}</span></td>
            </tr>`).join('');
        return `
            <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;font-size:.8rem;">
                <thead><tr>
                    <th ${TH}>판</th><th ${TH}>작업</th><th ${TH}>업로드</th><th ${TH}>구분</th><th ${TH}>차종</th><th ${TH}>품명</th>
                    <th ${TH}>사유</th><th ${TH}>작성자</th><th ${TH}>기준 판 대비</th><th ${TH}>직전 판 대비</th><th ${TH}>파일</th>
                </tr></thead>
                <tbody>${rows}</tbody>
            </table>`;
    }

    // 다른 화면(프로그램 리스트)에서 특정 로봇·잡으로 바로 들어올 때. 다음 render 에서 적용된다.
    function setFocus(line, robot, search) {
        _line = line === 'B' ? 'B' : 'A';
        _robotFilter = Number(robot) || 0;
        _search = String(search || '');
        const hit = _search && [..._groups(_line).keys()].find(k => k === _keyOf(_line, _robotFilter, _search));
        _openKey = hit || '';
    }

    function setRobotFilter(no) { _robotFilter = Number(no) || 0; _draw(); }
    function setSearch(v) {
        _search = String(v || '');
        _draw();
        const inp = document.getElementById('rpfSearch');
        if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    }
    function toggleJob(key) {
        const k = String(key).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        _openKey = _openKey === k ? '' : k;
        _draw();
    }

    // ── 업로드 ───────────────────────────────────────────
    function _carPartOptions() {
        const cars = new Set(), parts = new Set();
        const std = (Storage.getAll(DB.STORES.ROBOT_PG_STD_DATA) || []).find(d => d.id === 'ROBOT_PG_STD');
        const rows = std ? ((_line === 'A' ? std.lineA : std.lineB)?.rows || []) : [];
        rows.forEach(r => { if (r.car) cars.add(String(r.car).trim()); if (r.part) parts.add(String(r.part).trim()); });
        (Storage.getAll(STORE) || []).forEach(d => { if (d.carModel) cars.add(d.carModel); if (d.partName) parts.add(d.partName); });
        return { cars: [...cars].filter(Boolean).sort(), parts: [...parts].filter(Boolean).sort() };
    }

    // pre: {line, robot, car, part} — 프로그램 리스트에서 열 때 로봇·차종·품명을 미리 채운다
    // 업로드 창의 「로봇 프로그램」 선택 칸용: 기준서 동작 컨트롤(프로그램) 이름을 로봇별로 모은 것
    let _progOpts = {};
    let _progOptsLine = '';
    async function _loadProgramOptions() {
        _progOpts = {};
        _progOptsLine = _line;
        try {
            if (typeof RobotPgStdModule === 'undefined' || typeof PaintRobotModule === 'undefined' || !Storage.isStoreReady(DB.STORES.ROBOT_PG_STD_DATA)) return;
            const rows = await RobotPgStdModule.getLineRows(_line);
            const list = PaintRobotModule.buildProgramList(rows, ROBOT_COUNT[_line] || 6);
            Object.keys(list).forEach(no => { _progOpts[no] = list[no].map(it => it.program); });
        } catch (e) { _progOpts = {}; }
    }
    function _progOptionsHtml(robot, selected) {
        const names = _progOpts[robot] || [];
        return '<option value="">자동 (잡 이름이 같을 때만 연결)</option>' + names.map(n => `<option value="${_esc(n)}" ${n === selected ? 'selected' : ''}>${_esc(n)}</option>`).join('');
    }
    function onRobotChange() {
        const sel = document.getElementById('rpfProg');
        const robot = Number(document.getElementById('rpfRobot')?.value) || 0;
        if (sel) sel.innerHTML = _progOptionsHtml(robot, '');
        analyzeFiles();
    }

    async function openUpload(pre) {
        if (pre && pre.line) { _line = pre.line === 'B' ? 'B' : 'A'; _robotFilter = Number(pre.robot) || 0; }
        await _loadProgramOptions();
        if (!_canWrite()) { UIUtils.toast('도장로봇 쓰기 권한이 없습니다.', 'warning'); return; }
        if (typeof JbiDiff === 'undefined') { UIUtils.toast('JBI 비교 엔진(js/jbi-diff.js)을 불러오지 못했습니다. 새로고침하세요.', 'error'); return; }
        _pending = [];
        const n = ROBOT_COUNT[_line] || 6;
        const { cars, parts } = _carPartOptions();
        const label = 'font-size:.78rem;font-weight:700;color:var(--text-secondary);white-space:nowrap;';
        UIUtils.openModal({
            title: `로봇 프로그램(JBI) 업로드 — ${_line}라인`,
            size: 'xl',
            body: `
                <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;margin-bottom:10px;">
                    <div style="display:flex;flex-direction:column;gap:4px;"><span style="${label}">로봇 *</span>
                        <select class="form-select" id="rpfRobot" style="width:auto;" onchange="RobotPgFilesModule.onRobotChange()">
                            <option value="">선택</option>
                            ${Array.from({ length: n }, (_, i) => `<option value="${i + 1}" ${_robotFilter === i + 1 ? 'selected' : ''}>Robot #${i + 1}</option>`).join('')}
                        </select></div>
                    <div style="display:flex;flex-direction:column;gap:4px;"><span style="${label}">로봇 프로그램 (기준서)</span>
                        <select class="form-select" id="rpfProg" style="width:auto;max-width:16em;" onchange="RobotPgFilesModule.analyzeFiles()">${_progOptionsHtml(_robotFilter, (pre && pre.program) || '')}</select></div>
                    <div style="display:flex;flex-direction:column;gap:4px;"><span style="${label}">구분 *</span>
                        <select class="form-select" id="rpfCat" style="width:auto;">
                            <option value="">선택</option>
                            ${CATEGORIES.map(c => `<option value="${_esc(c)}">${_esc(c)}</option>`).join('')}
                        </select></div>
                    <div style="display:flex;flex-direction:column;gap:4px;"><span style="${label}">차종</span>
                        <input class="form-input" id="rpfCar" list="rpfCarList" value="${_esc((pre && pre.car) || '')}" style="width:auto;min-width:9em;" autocomplete="off">
                        <datalist id="rpfCarList">${cars.map(c => `<option value="${_esc(c)}">`).join('')}</datalist></div>
                    <div style="display:flex;flex-direction:column;gap:4px;"><span style="${label}">품명</span>
                        <input class="form-input" id="rpfPart" list="rpfPartList" value="${_esc((pre && pre.part) || '')}" style="width:auto;min-width:11em;" autocomplete="off">
                        <datalist id="rpfPartList">${parts.map(c => `<option value="${_esc(c)}">`).join('')}</datalist></div>
                </div>
                <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:10px;">
                    <span style="${label}">변경 사유 * <span style="font-weight:400;color:var(--text-muted);">(정기 백업은 생략 가능)</span></span>
                    <textarea class="form-input" id="rpfReason" rows="2" placeholder="예: A3 KNOB 도막 두께 부족 → Robot #3 궤적 P9~P12 조정 (TRY-OUT 2차)"></textarea>
                </div>
                <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:8px;">
                    <span style="${label}">JBI 파일 * <span style="font-weight:400;color:var(--text-muted);">여러 개를 한 번에 고를 수 있습니다. 잡 이름(//NAME)으로 기존 이력에 붙고, 내용이 같은 파일은 건너뜁니다.</span></span>
                    <div id="rpfDrop" ondragover="RobotPgFilesModule.dragOver(event)" ondragleave="RobotPgFilesModule.dragLeave(event)" ondrop="RobotPgFilesModule.drop(event)"
                         style="border:2px dashed var(--border-color);border-radius:10px;padding:12px 14px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;transition:background .15s,border-color .15s;">
                        <span class="material-symbols-outlined" style="font-size:26px;color:var(--text-muted);">upload_file</span>
                        <div style="display:flex;flex-direction:column;gap:4px;">
                            <span style="font-size:.82rem;font-weight:700;color:var(--text-secondary);">윈도우 폴더에서 JBI 파일을 여기로 끌어다 놓으세요</span>
                            <input type="file" id="rpfFiles" multiple accept=".jbi,.JBI" onchange="RobotPgFilesModule.analyzeFiles()">
                        </div>
                    </div>
                </div>
                <div id="rpfPreview" style="font-size:.8rem;color:var(--text-muted);">파일을 고르면 기준 판과 비교한 변경점이 여기에 나옵니다.</div>`,
            buttons: [
                { label: '업로드', class: 'btn-primary', onClick: (e) => UIUtils.guardClick('rpf-upload', _saveUpload, e) },
                { label: '취소', class: 'btn-secondary', onClick: () => UIUtils.closeModal() }
            ]
        });
    }

    // ── 끌어다 놓기 ───────────────────────────────────────
    // 윈도우 탐색기에서 파일을 끌어 오면 업로드 창의 파일 칸에 넣고 바로 분석한다. .jbi 만 받는다.
    function _hasFiles(e) {
        const t = e && e.dataTransfer && e.dataTransfer.types;
        return !!t && [...t].includes('Files');
    }
    // 닫힌 모달의 본문은 DOM에 남아 있으므로, 업로드 창이 실제로 열려 있는지는 #modal.active 로 본다
    function isUploadOpen() {
        const input = document.getElementById('rpfFiles');
        return !!(input && input.closest('#modal.active'));
    }
    function dragOver(e) {
        if (!_hasFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        const z = document.getElementById('rpfDrop');
        if (z) { z.style.background = 'rgba(124,58,237,.08)'; z.style.borderColor = '#7c3aed'; }
    }
    function dragLeave() {
        const z = document.getElementById('rpfDrop');
        if (z) { z.style.background = ''; z.style.borderColor = ''; }
    }
    function drop(e) {
        if (!_hasFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        dragLeave();
        setDroppedFiles(e.dataTransfer.files);
    }
    // 업로드 창이 열려 있으면 거기에 넣고, 없으면 업로드 창을 먼저 연다
    async function setDroppedFiles(fileList) {
        if (!_canWrite()) { UIUtils.toast('도장로봇 쓰기 권한이 없습니다.', 'warning'); return; }
        const all = [...(fileList || [])];
        const jbi = all.filter(f => /.jbi$/i.test(f.name));
        if (!jbi.length) { UIUtils.toast('JBI 파일(.JBI)만 올릴 수 있습니다.', 'warning'); return; }
        if (jbi.length < all.length) UIUtils.toast(`JBI가 아닌 파일 ${all.length - jbi.length}개는 제외했습니다.`, 'info');
        if (!isUploadOpen()) await openUpload();
        const input = document.getElementById('rpfFiles');
        if (!input) return;
        const dt = new DataTransfer();
        jbi.forEach(f => dt.items.add(f));
        input.files = dt.files;
        analyzeFiles();
    }

    async function analyzeFiles() {
        const seq = ++_analyzeSeq;
        const input = document.getElementById('rpfFiles');
        const preview = document.getElementById('rpfPreview');
        if (!input || !preview) return;
        const files = [...(input.files || [])];
        const robot = Number(document.getElementById('rpfRobot')?.value) || 0;
        if (!files.length) { _pending = []; preview.innerHTML = '파일을 고르면 기준 판과 비교한 변경점이 여기에 나옵니다.'; return; }
        preview.innerHTML = '<span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;animation:spin 1s linear infinite;">progress_activity</span> 파일 분석 중...';

        const items = [];
        for (const f of files) {
            const it = { fileName: f.name, size: f.size, status: '', note: '' };
            try {
                const buf = await f.arrayBuffer();
                const dec = JbiDiff.decodeBytes(buf);
                it.text = dec.text;
                it.encoding = dec.encoding;
                if (dec.encoding !== 'utf-8') it.rawB64 = _b64(buf);
                if (!JbiDiff.isJbi(dec.text)) {
                    it.status = 'invalid'; it.note = '야스카와 JBI 형식이 아닙니다 (/JOB, //INST 없음)';
                } else {
                    const job = JbiDiff.parse(dec.text);
                    it.jobName = job.name || f.name.replace(/\.jbi$/i, '');
                    it.jobDate = job.header.DATE || '';
                    it.pointCount = job.pointOrder.length;
                    it.instCount = job.instructions.length;
                    it.hash = JbiDiff.contentHash(dec.text);
                }
            } catch (e) {
                it.status = 'invalid'; it.note = '읽기 실패: ' + (e.message || e);
            }
            items.push(it);
        }
        const seen = new Set();
        items.forEach(it => {
            if (it.status) return;
            if (seen.has(it.jobName)) { it.status = 'dup'; it.note = '같은 잡 이름의 파일이 이미 선택됨 — 건너뜀'; }
            else seen.add(it.jobName);
        });

        for (const it of items) {
            if (it.status) continue;
            if (!robot) { it.status = 'norobot'; it.note = '로봇을 고르면 비교합니다'; continue; }
            const list = _versions(_line, robot, it.jobName);
            const latest = list[list.length - 1] || null;
            const base = _baselineOf(list);
            if (!latest) { it.status = 'new'; it.note = '저장된 파일 없음 — 새 잡, 최초 판으로 올리고 기준으로 지정'; continue; }
            const selProg = (document.getElementById('rpfProg')?.value || '').trim();
            if (latest.hash === it.hash) {
                // 이미 저장된 파일: 몇 판까지 있는지, 어느 프로그램에 연결돼 있는지 보여 준다
                it.status = 'same';
                it.savedDoc = latest;
                const linked = latest.program ? `연결 프로그램: ${latest.program}` : '연결된 프로그램 없음';
                it.relink = !!selProg && latest.program !== selProg;
                it.conflict = _otherProgram(latest, robot, selProg);
                const vsBase = latest.isBaseline ? '기준 판' : `기준 대비: ${latest.baseSummary || '변경 없음'}`;
                it.note = `이미 저장되어 있음 — 최신 ${latest.rev}판 (${_fmtDate(latest.uploadedAt).slice(0, 10)} · ${latest.uploadedBy || ''}), 총 ${list.length}판 · ${vsBase} · ${linked}`
                    + (it.relink ? ` → 업로드를 누르면 '${selProg}'에 연결합니다` : '');
                continue;
            }
            it.saved = `저장된 파일 있음 (${list.length}판까지)`;
            it.conflict = _otherProgram(latest, robot, (document.getElementById('rpfProg')?.value || '').trim());
            try {
                it.status = 'changed';
                it.rev = (latest.rev || list.length) + 1;
                if (base) {
                    const baseText = await getContent(base);
                    const d = JbiDiff.diff(baseText, it.text);
                    it.baseId = base.id; it.baseSummary = d.summaryText;
                }
                if (!base || base.id !== latest.id) {
                    const prevText = await getContent(latest);
                    it.prevSummary = JbiDiff.diff(prevText, it.text).summaryText;
                } else {
                    it.prevSummary = it.baseSummary;
                }
                it.prevId = latest.id;
                it.note = base ? `기준 ${base.rev}판 대비: ${it.baseSummary}` : '기준 판이 없어 직전 판과만 비교';
            } catch (e) {
                it.status = 'error'; it.note = e.message || String(e);
            }
        }
        if (seq !== _analyzeSeq) return;
        _pending = items;
        _renderPreview();
    }

    // 같은 로봇의 같은 잡 이름이 이미 다른 프로그램의 이력인지 확인한다.
    // 연결 프로그램이 저장돼 있으면 그것을, 없으면 잡 이름과 같은 기준서 프로그램을 그 잡의 프로그램으로 본다.
    function _otherProgram(latest, robot, selProg) {
        if (!latest || !selProg) return '';
        const key = v => String(v || '').toUpperCase().replace(/[^A-Z0-9가-힣]/g, '');
        const owner = latest.program || (_progOpts[robot] || []).find(p => key(p) === key(latest.jobName)) || '';
        return owner && owner !== selProg ? owner : '';
    }

    const STATUS_LABEL = {
        new: ['신규', '#15803d'], changed: ['변경', '#1d4ed8'], same: ['저장됨', '#64748b'],
        dup: ['중복', '#b45309'], invalid: ['형식 오류', '#dc2626'], error: ['비교 실패', '#dc2626'], norobot: ['로봇 미선택', '#b45309']
    };

    function _renderPreview() {
        const preview = document.getElementById('rpfPreview');
        if (!preview) return;
        const saveCount = _pending.filter(it => it.status === 'new' || it.status === 'changed').length;
        preview.innerHTML = `
            <div style="margin-bottom:6px;color:var(--text-primary);font-weight:700;">올릴 판 ${saveCount}개 / 이미 저장됨 ${_pending.filter(it => it.status === 'same').length}개 / 고른 파일 ${_pending.length}개</div>
            <div style="overflow-x:auto;max-height:46vh;border:1px solid var(--border-color);border-radius:8px;">
            <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">
                <thead><tr><th ${TH}>상태</th><th ${TH}>파일</th><th ${TH}>잡 이름</th><th ${TH}>교시점·명령</th><th ${TH}>파일 정보</th><th ${TH}>분석 결과</th><th ${TH}></th></tr></thead>
                <tbody>${_pending.map(it => {
                    const [lbl, color] = STATUS_LABEL[it.status] || ['', ''];
                    return `<tr>
                        <td ${TD}><b style="color:${color};">${lbl}</b></td>
                        <td ${TD}>${_esc(it.fileName)}</td>
                        <td ${TD}>${_esc(it.jobName || '')}</td>
                        <td ${TD_NUM}>${it.pointCount != null ? `${it.pointCount} · ${it.instCount}` : ''}</td>
                        <td ${TD_WRAP}>${it.jobDate ? `컨트롤러 저장 ${_esc(it.jobDate)} · ` : ''}${_esc(it.encoding || '')}${it.size != null ? ` · ${(it.size / 1024).toFixed(1)}KB` : ''}</td>
                        <td ${TD_WRAP}>${it.conflict ? `<div style="color:#dc2626;font-weight:800;">⚠ 같은 잡 이름이 '${_esc(it.conflict)}' 프로그램 이력에 있습니다. 올리면 한 이력에 섞입니다.</div>` : ''}${_esc([it.saved, it.note].filter(Boolean).join(' · '))}</td>
                        <td ${TD}>${it.status === 'same' && it.savedDoc ? `<button type="button" class="btn btn-outline btn-sm" style="padding:1px 8px;white-space:nowrap;" onclick="RobotPgFilesModule.openDiff('${it.savedDoc.id}')">변경점 보기</button>` : ''}</td>
                    </tr>`;
                }).join('')}</tbody>
            </table></div>`;
    }

    async function _saveUpload() {
        const robot = Number(document.getElementById('rpfRobot')?.value) || 0;
        const category = document.getElementById('rpfCat')?.value || '';
        const program = (document.getElementById('rpfProg')?.value || '').trim();
        const carModel = (document.getElementById('rpfCar')?.value || '').trim();
        const partName = (document.getElementById('rpfPart')?.value || '').trim();
        const reason = (document.getElementById('rpfReason')?.value || '').trim();
        if (!robot) { UIUtils.toast('로봇을 고르세요.', 'warning'); return; }
        if (!category) { UIUtils.toast('구분(개발 TRY-OUT / 4M 변경 / 정기 백업)을 고르세요.', 'warning'); return; }
        if (!reason && category !== '정기 백업') { UIUtils.toast('변경 사유를 입력하세요.', 'warning'); return; }
        if (!_pending.length) { UIUtils.toast('JBI 파일을 고르세요.', 'warning'); return; }
        if (_pending.some(it => it.status === 'norobot')) { await analyzeFiles(); }
        const targets = _pending.filter(it => it.status === 'new' || it.status === 'changed');
        // 다른 프로그램의 이력에 섞이거나 연결이 옮겨지는 파일이 있으면 확인
        const clashes = _pending
            .filter(it => it.status === 'changed' || (!targets.length && it.status === 'same' && it.relink))
            .map(it => {
                const list = _versions(_line, robot, it.jobName);
                return { it, other: _otherProgram(list[list.length - 1], robot, program) };
            })
            .filter(c => c.other);
        if (clashes.length) {
            const lines = clashes.map(c => `· ${c.it.fileName} (잡 이름 ${c.it.jobName}) : 현재 '${c.other}' 프로그램`).join('\n');
            const ok = window.confirm(`같은 로봇에 같은 잡 이름이 다른 프로그램으로 저장되어 있습니다.\n\n${lines}\n\n계속하면 이 잡의 이력 전체가 '${program}' 프로그램 이력과 섞이거나 옮겨집니다.\n다른 프로그램이라면 취소하고, 컨트롤러에서 잡 이름을 바꿔 저장한 파일을 올리세요.\n\n계속하시겠습니까?`);
            if (!ok) return;
        }
        if (!targets.length) {
            // 이미 저장된 파일인데 프로그램 연결만 다른 경우: 그 잡의 모든 판을 선택한 프로그램에 연결한다
            const prog = (document.getElementById('rpfProg')?.value || '').trim();
            const relinks = prog ? _pending.filter(it => it.status === 'same' && it.relink && it.savedDoc) : [];
            if (relinks.length) {
                try {
                    for (const it of relinks) {
                        for (const x of _versions(_line, robot, it.jobName)) await Storage.update(STORE, x.id, { program: prog });
                    }
                } catch (e) { UIUtils.toast('프로그램 연결 중 오류: ' + (e.message || e), 'error'); return; }
                UIUtils.closeModal();
                UIUtils.toast(`이미 저장된 파일 ${relinks.length}개를 '${prog}' 프로그램에 연결했습니다.`, 'success');
                _draw();
                window.dispatchEvent(new CustomEvent('rpf:saved'));
                return;
            }
            UIUtils.toast('올릴 새 판이 없습니다. 이미 저장된 파일이거나 형식 오류입니다.', 'warning'); return;
        }

        const now = new Date().toISOString();
        const by = _userName();
        let saved = 0;
        let lastKey = '';
        try {
            for (const it of targets) {
                // 분석 뒤 다른 창에서 같은 잡을 올렸을 수 있으니 판 번호는 저장 직전에 다시 잡는다
                const list = _versions(_line, robot, it.jobName);
                const latest = list[list.length - 1] || null;
                if (latest && latest.hash === it.hash) continue;
                const isFirst = !latest;
                const doc = {
                    id: 'rpf_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
                    line: _line, robot, jobName: it.jobName,
                    rev: latest ? (latest.rev || list.length) + 1 : 1,
                    fileName: it.fileName, size: it.size, encoding: it.encoding, hash: it.hash,
                    jobDate: it.jobDate, pointCount: it.pointCount, instCount: it.instCount,
                    content: it.text,
                    category, carModel, partName, reason, program: program || (latest && latest.program) || '',
                    uploadedAt: now, uploadedBy: by,
                    isBaseline: isFirst,
                    baselineAt: isFirst ? now : '', baselineBy: isFirst ? by + ' (최초 판 자동 지정)' : '',
                    baseId: it.baseId || '', baseSummary: isFirst ? '' : (it.baseSummary || ''),
                    prevId: isFirst ? '' : (it.prevId || ''), prevSummary: isFirst ? '' : (it.prevSummary || '')
                };
                if (it.rawB64) doc.rawB64 = it.rawB64;
                await Storage.add(STORE, doc);
                if (program) {
                    for (const x of list) if ((x.program || '') !== program) await Storage.update(STORE, x.id, { program });
                }
                saved++;
                lastKey = _keyOf(_line, robot, it.jobName);
            }
        } catch (e) {
            UIUtils.toast(`업로드 중 실패 (${saved}개 저장됨): ${e.message || e}`, 'error');
            _draw();
            return;
        }
        UIUtils.closeModal();
        UIUtils.toast(`로봇 프로그램 ${saved}개 판을 올렸습니다.`, 'success');
        _robotFilter = robot;
        if (saved === 1) _openKey = lastKey;
        _draw();
        window.dispatchEvent(new CustomEvent('rpf:saved'));   // 프로그램 리스트 등 다른 화면 갱신
    }

    // ── 파일 분석 (이 판 하나의 구성) ─────────────────────────
    function _statTable(title, head, rows, emptyText) {
        const TH2 = 'style="white-space:nowrap;padding:5px 9px;text-align:left;"';
        const TD2 = 'style="white-space:nowrap;padding:4px 9px;"';
        return `<div style="margin-bottom:14px;"><div style="font-weight:800;font-size:.84rem;margin-bottom:5px;color:var(--text-primary);">${title}</div>${
            rows.length ? `<div style="overflow-x:auto;border:1px solid var(--border-color);border-radius:8px;"><table class="data-table data-table--content" style="width:max-content;min-width:50%;table-layout:auto;border-collapse:collapse;font-size:.78rem;">
                <thead><tr>${head.map(h => `<th ${TH2}>${h}</th>`).join('')}</tr></thead>
                <tbody>${rows.map(r => `<tr>${r.map(c => `<td ${TD2}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
            : `<div style="color:var(--text-muted);font-size:.78rem;">${emptyText || '없음'}</div>`}</div>`;
    }

    async function openAnalysis(id) {
        const v = _findDoc(id);
        if (!v) return;
        if (typeof JbiDiff === 'undefined' || !JbiDiff.analyze) { UIUtils.toast('JBI 분석 엔진을 불러오지 못했습니다. 새로고침하세요.', 'error'); return; }
        let text;
        try { text = await getContent(v); } catch (e) { UIUtils.toast('원문을 불러오지 못했습니다: ' + (e.message || e), 'error'); return; }
        const a = JbiDiff.analyze(text);
        const list = _versions(v.line, v.robot, v.jobName);
        const kv = (k, val) => `<div style="display:flex;gap:8px;padding:3px 0;font-size:.8rem;"><span style="min-width:9em;color:var(--text-muted);white-space:nowrap;">${k}</span><b style="word-break:break-all;">${val}</b></div>`;
        const ops = Object.entries(a.opCount).sort((x, y) => y[1] - x[1]).map(([op, n]) => [_esc(op), n]);
        const speeds = Object.entries(a.speeds).map(([k, st]) => [k, st.count, st.min, st.max, st.values.join(', ')]);
        const outs = Object.entries(a.outputs).map(([k, o]) => [_esc(k), o.count, _esc(o.values.join(', '))]);
        const timers = a.timers.map(t => [t.lineNo, t.seconds == null ? '-' : t.seconds.toFixed(3) + ' 초', _esc(t.label)]);
        const flow = a.flow.map(x => [x.lineNo, _esc(x.text)]);
        const inputs = a.inputs.map(x => [x.lineNo, _esc(x.text)]);
        const axisHead = a.points.length ? a.points[0].axes : [];
        const pts = a.points.map(p => [_esc(p.name), p.pulse ? 'PULSE' : 'RECTAN', ...axisHead.map((_, i) => (p.values[i] == null || Number.isNaN(p.values[i]) ? '' : p.values[i]))]);
        const hdr = a.header || {};
        const body = `
            <div style="display:grid;grid-template-columns:minmax(300px,1fr) minmax(300px,1fr);gap:0 28px;">
                <div>
                    <div style="font-weight:800;font-size:.84rem;margin-bottom:5px;">파일 정보</div>
                    ${kv('파일명', _esc(v.fileName || ''))}
                    ${kv('잡 이름 (//NAME)', _esc(a.name || v.jobName || ''))}
                    ${kv('판', `${v.rev}판${v.isBaseline ? ' (기준)' : ''} · 총 ${list.length}판 중`)}
                    ${kv('업로드', `${_fmtDate(v.uploadedAt)} · ${_esc(v.uploadedBy || '')}`)}
                    ${kv('구분', _esc(_catText(v)))}
                    ${kv('컨트롤러 저장', _esc(v.jobDate || hdr.DATE || '-'))}
                    ${kv('인코딩 · 크기', `${_esc(v.encoding || '')} · ${v.size ? (v.size / 1024).toFixed(1) + ' KB' : '-'}`)}
                    ${hdr.GROUP1 ? kv('제어 그룹', _esc(hdr.GROUP1)) : ''}
                </div>
                <div>
                    <div style="font-weight:800;font-size:.84rem;margin-bottom:5px;">프로그램 구성</div>
                    ${kv('교시점 수', a.pointCount + ' 개')}
                    ${kv('명령 수', a.instCount + ' 줄 (이동 ' + a.moveCount + ', 라벨 ' + a.labelCount + ', 주석 ' + a.commentCount + ')')}
                    ${kv('좌표 형식', _esc(a.forms.join(', ') || '-'))}
                    ${kv('사용 TOOL 번호', _esc(a.tools.join(', ') || '-'))}
                    ${kv('타이머 대기 합계', a.timers.length ? a.totalWaitSeconds.toFixed(3) + ' 초 (' + a.timers.length + '곳)' : '없음')}
                    ${kv('명령에 안 쓰인 교시점', a.unusedPoints.length ? a.unusedPoints.length + ' 개 (' + _esc(a.unusedPoints.slice(0, 8).join(', ')) + (a.unusedPoints.length > 8 ? ' …' : '') + ')' : '없음')}
                </div>
            </div>
            <div style="height:12px;"></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:0 24px;align-items:start;">
                <div>${_statTable('명령 종류별 개수', ['명령', '개수'], ops)}
                     ${_statTable('이동 속도 (V · VJ …)', ['종류', '이동 수', '최소', '최대', '사용 값'], speeds, '속도 지정 없음')}
                     ${_statTable('타이머 (TIMER)', ['줄', '시간', '위치(라벨)'], timers, '타이머 없음')}</div>
                <div>${_statTable('출력 신호 사용 (DOUT)', ['신호', '횟수', '값'], outs, '출력 명령 없음')}
                     ${_statTable('입력 대기 (WAIT · DIN)', ['줄', '명령'], inputs, '입력 대기 없음')}
                     ${_statTable('흐름 제어 (JUMP · CALL · END)', ['줄', '명령'], flow, '없음')}</div>
            </div>
            ${_statTable('교시점 좌표 (' + a.pointCount + '개)', ['교시점', '형식', ...axisHead], pts, '교시점 없음')}`;
        UIUtils.openModal({
            title: `파일 분석 — Robot #${v.robot} ${v.jobName} ${v.rev}판`,
            size: 'xxl',
            tall: true,
            body,
            buttons: [
                ...(list.length > 1 ? [{ label: '변경점 보기', class: 'btn-primary', onClick: () => openDiff(v.id) }] : []),
                { label: '닫기', class: 'btn-secondary', onClick: () => UIUtils.closeModal() }
            ]
        });
    }

    // ── 변경점 보기 ──────────────────────────────────────
    const CAT_COLOR = {
        header: '#475569', point: '#1d4ed8', speed: '#0e7490', motion: '#7c3aed', output: '#c2410c',
        timer: '#a16207', flow: '#be185d', other: '#475569', comment: '#64748b'
    };
    function _catChip(cat) {
        const label = (JbiDiff.CATEGORY_LABELS || {})[cat] || cat;
        const c = CAT_COLOR[cat] || '#475569';
        return `<span style="display:inline-block;padding:1px 7px;border-radius:999px;font-size:.72rem;font-weight:700;white-space:nowrap;color:${c};background:${c}1f;">${_esc(label)}</span>`;
    }

    // 비교 대상 고르기: 'base' = 기준 판, 'prev' = 직전 판, 그 밖에는 판 id
    function _resolveAgainst(v, list, against) {
        if (against && against !== 'base' && against !== 'prev') return list.find(x => x.id === against) || null;
        const base = _baselineOf(list);
        const prev = [...list].reverse().find(x => (x.rev || 0) < (v.rev || 0)) || null;
        if (against === 'prev') return prev;
        if (against === 'base') return base && base.id !== v.id ? base : null;
        return base && base.id !== v.id ? base : prev;
    }

    async function openDiff(id, against) {
        const v = _findDoc(id);
        if (!v) return;
        if (typeof JbiDiff === 'undefined') { UIUtils.toast('JBI 비교 엔진을 불러오지 못했습니다. 새로고침하세요.', 'error'); return; }
        const list = _versions(v.line, v.robot, v.jobName);
        const other = _resolveAgainst(v, list, against);
        const base = _baselineOf(list);
        const options = list.filter(x => x.id !== v.id).map(x => {
            const tag = [x.isBaseline ? '기준' : '', (x.rev || 0) === (v.rev || 0) - 1 ? '직전' : ''].filter(Boolean).join('·');
            return `<option value="${x.id}" ${other && other.id === x.id ? 'selected' : ''}>${x.rev}판${tag ? ` (${tag})` : ''} · ${_fmtDate(x.uploadedAt).slice(0, 10)} · ${_esc(_catText(x))}</option>`;
        }).join('');
        UIUtils.openModal({
            title: `변경점 — Robot #${v.robot} ${v.jobName} ${v.rev}판`,
            size: 'xxl',
            tall: true,
            replace: !!against,
            body: `
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
                    <span style="font-size:.8rem;font-weight:700;white-space:nowrap;">비교 대상</span>
                    <select class="form-select" style="width:auto;" onchange="RobotPgFilesModule.openDiff('${v.id}', this.value)">${options}</select>
                    <span style="font-size:.8rem;color:var(--text-muted);white-space:nowrap;">→ ${v.rev}판 (${_fmtDate(v.uploadedAt)} · ${_esc(_catText(v))} · ${_esc(v.uploadedBy || '')})</span>
                    ${base && other && other.id !== base.id && base.id !== v.id ? `<button type="button" class="btn btn-outline btn-sm" onclick="RobotPgFilesModule.openDiff('${v.id}','base')">기준 판과 비교</button>` : ''}
                </div>
                ${v.reason ? `<div style="font-size:.8rem;margin-bottom:10px;padding:6px 10px;border-radius:8px;background:var(--bg-secondary, #f8fafc);"><b>사유</b> ${_esc(v.reason)}</div>` : ''}
                <div id="rpfDiffBody" style="font-size:.82rem;color:var(--text-muted);">
                    <span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;animation:spin 1s linear infinite;">progress_activity</span> 비교 중...
                </div>`,
            buttons: [
                { label: '보고서 인쇄 (A3)', class: 'btn-primary', onClick: () => printReport() },
                { label: '닫기', class: 'btn-secondary', onClick: () => UIUtils.closeModal() }
            ]
        });
        _lastDiff = null;
        const host = document.getElementById('rpfDiffBody');
        if (!other) { host.innerHTML = '비교할 다른 판이 없습니다.'; return; }
        try {
            const [a, b] = await Promise.all([getContent(other), getContent(v)]);
            const r = JbiDiff.diff(a, b);
            if (document.getElementById('rpfDiffBody') !== host) return; // 그 사이 다른 비교로 바뀜
            host.style.color = 'var(--text-primary)';
            host.innerHTML = _diffHtml(r, other, v);
            _lastDiff = { r, a: other, b: v };
        } catch (e) {
            host.innerHTML = `<span style="color:var(--accent-red, #dc2626);">${_esc(e.message || e)}</span>`;
        }
    }

    function _diffHtml(r, a, b) {
        if (r.identical) return `<div style="padding:18px 0;font-weight:700;">${a.rev}판과 ${b.rev}판은 내용이 같습니다. (저장 시각 제외)</div>`;
        const changeRows = r.changes.map(c => {
            const where = c.kind === 'changed' && c.categories.includes('header') ? '머리말'
                : [c.label, c.step ? `${c.step}번째` : ''].filter(Boolean).join(' ');
            const kind = c.kind === 'added' ? '<b style="color:#15803d;">추가</b>' : c.kind === 'removed' ? '<b style="color:#dc2626;">삭제</b>' : '<b style="color:#1d4ed8;">변경</b>';
            const text = JbiDiff.describe(c).map(s => _esc(s.replace(/^[^:]*:\s*/, ''))).join('<br>');
            return `<tr>
                <td ${TD}>${c.categories.map(_catChip).join(' ')}</td>
                <td ${TD}>${kind}</td>
                <td ${TD}>${_esc(where)}</td>
                <td style="white-space:pre-wrap;word-break:keep-all;padding:7px 10px;min-width:20em;max-width:48em;font-family:Consolas,monospace;font-size:.78rem;">${text}</td>
                <td ${TD_NUM}>${c.aLine ?? '-'} → ${c.bLine ?? '-'}</td>
            </tr>`;
        }).join('');
        return `
            <div style="font-size:.9rem;font-weight:800;margin-bottom:8px;">${a.rev}판 → ${b.rev}판: ${_esc(r.summaryText)}</div>
            <div style="overflow-x:auto;border:1px solid var(--border-color);border-radius:8px;margin-bottom:14px;">
                <table class="data-table data-table--content" style="width:max-content;table-layout:auto;border-collapse:collapse;">
                    <thead><tr><th ${TH}>분류</th><th ${TH}>종류</th><th ${TH}>위치</th><th ${TH}>내용</th><th ${TH}>줄 (${a.rev}판 → ${b.rev}판)</th></tr></thead>
                    <tbody>${changeRows}</tbody>
                </table>
            </div>
            <div style="font-size:.84rem;font-weight:800;margin-bottom:6px;">명령 원문 비교 <span style="font-weight:400;color:var(--text-muted);font-size:.76rem;">바뀐 줄 앞뒤 3줄만 표시 · 교시점 좌표 차이는 위 표에 있습니다</span></div>
            ${_rawDiffHtml(r.rows, a, b)}`;
    }

    function _rawDiffHtml(rows, a, b) {
        const CONTEXT = 3;
        const show = new Array(rows.length).fill(false);
        rows.forEach((row, i) => {
            if (row.type === 'same') return;
            for (let k = Math.max(0, i - CONTEXT); k <= Math.min(rows.length - 1, i + CONTEXT); k++) show[k] = true;
        });
        const BG = { changed: 'rgba(234,179,8,.16)', added: 'rgba(22,163,74,.13)', removed: 'rgba(220,38,38,.12)', same: 'transparent' };
        const cell = 'padding:2px 8px;white-space:pre;font-family:Consolas,monospace;font-size:.78rem;';
        const num = 'padding:2px 8px;text-align:right;color:var(--text-muted);font-family:Consolas,monospace;font-size:.74rem;white-space:nowrap;';
        let html = '', hidden = 0;
        const flush = () => {
            if (hidden) html += `<tr><td colspan="4" style="padding:3px 8px;color:var(--text-muted);font-size:.74rem;background:var(--bg-secondary, #f8fafc);">… 같은 줄 ${hidden}개 …</td></tr>`;
            hidden = 0;
        };
        rows.forEach((row, i) => {
            if (!show[i]) { hidden++; return; }
            flush();
            const bg = BG[row.type];
            html += `<tr>
                <td style="${num}background:${row.type === 'added' ? 'transparent' : bg};">${row.aLine ?? ''}</td>
                <td style="${cell}background:${row.type === 'added' ? 'transparent' : bg};border-right:1px solid var(--border-color);">${_esc(row.aText)}</td>
                <td style="${num}background:${row.type === 'removed' ? 'transparent' : bg};">${row.bLine ?? ''}</td>
                <td style="${cell}background:${row.type === 'removed' ? 'transparent' : bg};">${_esc(row.bText)}</td>
            </tr>`;
        });
        flush();
        return `<div style="overflow:auto;max-height:52vh;border:1px solid var(--border-color);border-radius:8px;">
            <table style="width:max-content;min-width:100%;border-collapse:collapse;">
                <thead><tr>
                    <th colspan="2" style="padding:6px 8px;text-align:left;position:sticky;top:0;background:var(--bg-secondary, #f1f5f9);">${a.rev}판${a.isBaseline ? ' (기준)' : ''}</th>
                    <th colspan="2" style="padding:6px 8px;text-align:left;position:sticky;top:0;background:var(--bg-secondary, #f1f5f9);">${b.rev}판${b.isBaseline ? ' (기준)' : ''}</th>
                </tr></thead>
                <tbody>${html}</tbody>
            </table></div>`;
    }

    // ── 변경점 보고서 인쇄 (A3 세로, 쪽 넘김) ──────────────
    // 변경점 창에서 계산해 둔 비교 결과(_lastDiff)를 그대로 쓴다 — await 없이 창을 열어 팝업 차단을 피한다.
    function printReport() {
        const ctx = _lastDiff;
        if (!ctx || !ctx.r) { UIUtils.toast('비교가 끝난 뒤 인쇄하세요.', 'warning'); return; }
        const win = window.open('', '_blank');
        if (!win) { UIUtils.toast('팝업이 차단되었습니다. 팝업을 허용해 주세요.', 'warning'); return; }
        win.document.open();
        win.document.write(_reportHtml(ctx));
        win.document.close();
        win.focus();
        setTimeout(() => {
            try {
                if (typeof PrintDesign !== 'undefined' && PrintDesign.print) PrintDesign.print(win); else win.print();
            } catch (e) { /* 사용자가 직접 인쇄 */ }
        }, 700);
    }

    function _reportHtml({ r, a, b }) {
        const list = _versions(b.line, b.robot, b.jobName);
        const base = _baselineOf(list);
        const logo = new URL('assets/print-design/kc-logo.png', document.baseURI).href;
        const today = _fmtDate(new Date().toISOString());
        const verLabel = v => `${v.rev}판${v.isBaseline ? ' (기준)' : ''}`;
        const bCat = _normCat(b.category);
        const checks = CATEGORIES.map(c => `<span class="chk">${bCat === c ? '■' : '□'} ${_esc(c)}</span>`).join('');

        // 교시점 축별 표
        const pointRows = [];
        r.changes.forEach(c => c.details.forEach(d => {
            if (d.category !== 'point') return;
            const where = [c.label, c.step ? `${c.step}번째` : ''].filter(Boolean).join(' ');
            const name = d.pointA === d.pointB ? d.pointB : `${d.pointA} → ${d.pointB}`;
            (d.axes || []).forEach(x => pointRows.push(`<tr><td>${_esc(where)}</td><td>${_esc(name)}</td><td class="c">${_esc(x.axis)}</td>
                <td class="n">${x.from ?? ''}</td><td class="n">${x.to ?? ''}</td><td class="n"><b>${x.delta > 0 ? '+' : ''}${Number.isInteger(x.delta) ? x.delta : x.delta.toFixed(3)}</b></td><td class="c">${d.unit === 'mm' ? 'mm/°' : 'pulse'}</td></tr>`));
            (d.meta || []).forEach(x => pointRows.push(`<tr><td>${_esc(where)}</td><td>${_esc(name)}</td><td class="c">${_esc(x.key)}</td>
                <td class="n">${_esc(x.from || '-')}</td><td class="n">${_esc(x.to || '-')}</td><td></td><td></td></tr>`));
        }));

        const changeRows = r.changes.map((c, i) => {
            const where = c.categories.includes('header') && c.kind === 'changed' ? '머리말' : [c.label, c.step ? `${c.step}번째` : ''].filter(Boolean).join(' ');
            const kind = c.kind === 'added' ? '추가' : c.kind === 'removed' ? '삭제' : '변경';
            const text = JbiDiff.describe(c).map(s => _esc(s.replace(/^[^:]*:\s*/, ''))).join('<br>');
            const label = c.categories.map(cat => (JbiDiff.CATEGORY_LABELS || {})[cat] || cat).join(', ');
            return `<tr><td class="c">${i + 1}</td><td class="c">${_esc(label)}</td><td class="c">${kind}</td><td>${_esc(where)}</td><td class="mono">${text}</td><td class="c">${c.aLine ?? '-'} → ${c.bLine ?? '-'}</td></tr>`;
        }).join('');

        // 원문 비교: 바뀐 줄 앞뒤 2줄
        const show = new Array(r.rows.length).fill(false);
        r.rows.forEach((row, i) => { if (row.type !== 'same') for (let k = Math.max(0, i - 2); k <= Math.min(r.rows.length - 1, i + 2); k++) show[k] = true; });
        let raw = '', gap = 0;
        r.rows.forEach((row, i) => {
            if (!show[i]) { gap++; return; }
            if (gap) { raw += `<tr class="gap"><td colspan="4">… 같은 줄 ${gap}개 …</td></tr>`; gap = 0; }
            raw += `<tr class="${row.type}"><td class="ln">${row.aLine ?? ''}</td><td class="mono ${row.type === 'added' ? '' : 'hl'}">${_esc(row.aText)}</td><td class="ln">${row.bLine ?? ''}</td><td class="mono ${row.type === 'removed' ? '' : 'hl'}">${_esc(row.bText)}</td></tr>`;
        });
        if (gap) raw += `<tr class="gap"><td colspan="4">… 같은 줄 ${gap}개 …</td></tr>`;

        const historyRows = [...list].reverse().map(v => `<tr class="${v.id === b.id ? 'me' : ''}"><td class="c">${v.rev}판${v.isBaseline ? ' ★' : ''}</td><td class="c">${_fmtDate(v.uploadedAt)}</td>
            <td class="c">${_esc(_catText(v))}</td><td>${_esc([v.carModel, v.partName].filter(Boolean).join(' / '))}</td><td>${_esc(v.reason || '')}</td>
            <td class="c">${_esc(v.uploadedBy || '')}</td><td>${v.isBaseline ? '기준 판' : _esc(v.baseSummary || '')}</td></tr>`).join('');

        return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<title>로봇 프로그램 변경점 보고서 - ${_esc(b.line)}라인 Robot #${_esc(b.robot)} ${_esc(b.jobName)} ${b.rev}판</title>
<style>
    @page { size: A3 portrait; margin: 12mm 12mm 14mm; }
    * { box-sizing:border-box; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    body { margin:0; font-family:'Malgun Gothic','Inter',sans-serif; color:#111; font-size:10.5pt; }
    h2 { font-size:12.5pt; margin:16px 0 6px; padding-left:8px; border-left:5px solid #7c3aed; }
    table { width:100%; border-collapse:collapse; }
    th, td { border:1px solid #64748b; padding:4px 6px; vertical-align:middle; }
    th { background:#e2e8f0; font-weight:700; white-space:nowrap; }
    td.c { text-align:center; white-space:nowrap; }
    td.n { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
    .mono { font-family:Consolas,'D2Coding',monospace; font-size:9.5pt; }
    .head td { border:1px solid #111; text-align:center; }
    .info th { width:11%; text-align:center; }
    .chk { display:inline-block; margin-right:14px; white-space:nowrap; }
    .summary { font-size:12pt; font-weight:800; padding:8px 10px; border:2px solid #7c3aed; border-radius:6px; margin-top:10px; }
    .raw td { border:none; border-bottom:1px solid #e2e8f0; padding:1px 6px; white-space:pre; }
    .raw td.ln { color:#64748b; text-align:right; width:4%; font-size:8.5pt; }
    .raw tr.changed td.hl { background:#fef3c7; } .raw tr.added td.hl { background:#dcfce7; } .raw tr.removed td.hl { background:#fee2e2; }
    .raw tr.gap td { color:#64748b; font-size:8.5pt; background:#f8fafc; }
    .raw td:nth-child(2) { border-right:1px solid #94a3b8; }
    tr { break-inside:avoid; page-break-inside:avoid; }
    tr.me td { background:#f5f3ff; font-weight:700; }
    .foot { margin-top:14px; font-size:9pt; color:#475569; display:flex; justify-content:space-between; }
</style></head><body>
<table class="head" style="table-layout:fixed;">
    <colgroup><col style="width:12%"><col><col style="width:4%"><col style="width:9%"><col style="width:9%"><col style="width:9%"></colgroup>
    <tr style="height:40px;">
        <td rowspan="2"><img src="${logo}" alt="KC 케미칼" style="max-width:100%;max-height:60px;object-fit:contain;"></td>
        <td style="font-size:20pt;font-weight:900;letter-spacing:.06em;">로봇 프로그램 변경점 보고서</td>
        <td rowspan="2" style="font-weight:700;line-height:1.6;">결<br>재</td>
        <td style="font-weight:700;">작 성</td><td style="font-weight:700;">검 토</td><td style="font-weight:700;">승 인</td>
    </tr>
    <tr style="height:62px;">
        <td style="font-size:12pt;font-weight:700;">${_esc(b.line)}라인 Robot #${_esc(b.robot)} · ${_esc(b.jobName)} · ${verLabel(a)} → ${verLabel(b)}</td>
        <td style="font-size:10pt;">${_esc(b.uploadedBy || '')}</td><td></td><td></td>
    </tr>
</table>

<h2>1. 변경 개요</h2>
<table class="info">
    <tr><th>라인 / 로봇</th><td>${_esc(b.line)}라인 Robot #${_esc(b.robot)}</td><th>잡 이름 / 파일</th><td>${_esc(b.jobName)} / ${_esc(b.fileName || '')}</td></tr>
    <tr><th>변경 구분</th><td colspan="3">${checks}</td></tr>
    <tr><th>차종 / 품명</th><td>${_esc(b.carModel || '-')} / ${_esc(b.partName || '-')}</td><th>작성자 / 업로드</th><td>${_esc(b.uploadedBy || '')} / ${_fmtDate(b.uploadedAt)}</td></tr>
    <tr><th>비교 기준</th><td>${verLabel(a)} · ${_fmtDate(a.uploadedAt)} · ${_esc(_catText(a))}</td><th>변경 판</th><td>${verLabel(b)} · 컨트롤러 저장 ${_esc(b.jobDate || '-')}</td></tr>
    <tr><th>변경 사유</th><td colspan="3" style="white-space:pre-wrap;">${_esc(b.reason || '')}</td></tr>
    ${base ? `<tr><th>현재 기준 판</th><td colspan="3">${base.rev}판 · 지정 ${_fmtDate(base.baselineAt)} ${_esc(base.baselineBy || '')}${base.baselineNote ? ' · ' + _esc(base.baselineNote) : ''}</td></tr>` : ''}
</table>
<div class="summary">${verLabel(a)} → ${verLabel(b)} 변경점: ${_esc(r.summaryText)}</div>

<h2>2. 변경 내역 (${r.changes.length}건)</h2>
${r.changes.length ? `<table>
    <thead><tr><th style="width:4%;">No</th><th style="width:9%;">분류</th><th style="width:5%;">종류</th><th style="width:13%;">위치</th><th>내용</th><th style="width:10%;">줄 (${a.rev}판→${b.rev}판)</th></tr></thead>
    <tbody>${changeRows}</tbody></table>` : '<p>변경 없음 (저장 시각 제외)</p>'}

${pointRows.length ? `<h2>3. 교시점 좌표 변경</h2>
<table>
    <thead><tr><th>위치</th><th>교시점</th><th>축</th><th>${verLabel(a)}</th><th>${verLabel(b)}</th><th>변화량</th><th>단위</th></tr></thead>
    <tbody>${pointRows.join('')}</tbody></table>` : ''}

<h2>${pointRows.length ? 4 : 3}. 명령 원문 비교 <span style="font-weight:400;font-size:9pt;color:#475569;">(바뀐 줄 앞뒤 2줄)</span></h2>
<table class="raw">
    <thead><tr><th colspan="2" style="text-align:left;">${verLabel(a)}</th><th colspan="2" style="text-align:left;">${verLabel(b)}</th></tr></thead>
    <tbody>${raw}</tbody></table>

<h2>${pointRows.length ? 5 : 4}. 판 이력 (개발 TRY-OUT · 4M 변경 · 정기 백업)</h2>
<table>
    <thead><tr><th>판</th><th>업로드</th><th>구분</th><th>차종 / 품명</th><th>사유</th><th>작성자</th><th>기준 판 대비</th></tr></thead>
    <tbody>${historyRows}</tbody></table>

<div class="foot"><span>★ = 현재 기준 판 · 저장 시각(///DATE)은 비교에서 제외</span><span>출력 ${today} · ${_esc(_userName())}</span></div>
</body></html>`;
    }

    // ── 원본 받기 ────────────────────────────────────────
    async function download(id) {
        const v = _findDoc(id);
        if (!v) return;
        try {
            const full = await _getFull(v);
            let blob;
            if (full.rawB64) {
                const bin = atob(full.rawB64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                blob = new Blob([bytes], { type: 'application/octet-stream' });
            } else {
                blob = new Blob([full.content], { type: 'application/octet-stream' });
            }
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = v.fileName || `${v.jobName}.JBI`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
        } catch (e) {
            UIUtils.toast(e.message || String(e), 'error');
        }
    }

    // ── 기준 판 지정 ─────────────────────────────────────
    // 기준을 바꾸면 같은 잡의 다른 판들의 '기준 판 대비' 요약을 새 기준으로 다시 계산해 저장한다.
    function setBaseline(id) {
        if (!_isAdmin()) { UIUtils.toast('기준 판 지정은 관리자만 할 수 있습니다.', 'warning'); return; }
        const v = _findDoc(id);
        if (!v || v.isBaseline) return;
        const list = _versions(v.line, v.robot, v.jobName);
        const old = _baselineOf(list);
        UIUtils.openModal({
            title: `기준 판 지정 — Robot #${v.robot} ${v.jobName}`,
            body: `
                <div style="font-size:.86rem;line-height:1.6;margin-bottom:10px;">
                    <b>${v.rev}판</b>(${_fmtDate(v.uploadedAt)} · ${_esc(_catText(v))})을 기준 판으로 지정합니다.<br>
                    ${old ? `지금 기준은 <b>${old.rev}판</b>입니다. ` : ''}이 잡의 다른 판 ${list.length - 1}개의 '기준 판 대비' 변경점을 새 기준으로 다시 계산합니다.
                </div>
                <label class="form-label">지정 사유 <span style="color:var(--text-muted);font-weight:400;">(선택)</span></label>
                <textarea class="form-input" id="rpfBaseNote" rows="2" placeholder="예: TRY-OUT 3차 결과 양산 승인"></textarea>`,
            buttons: [
                { label: '기준으로 지정', class: 'btn-primary', onClick: (e) => UIUtils.guardClick('rpf-baseline', () => _applyBaseline(v.id), e) },
                { label: '취소', class: 'btn-secondary', onClick: () => UIUtils.closeModal() }
            ]
        });
    }

    async function _applyBaseline(id) {
        const v = _findDoc(id);
        if (!v) return;
        const note = (document.getElementById('rpfBaseNote')?.value || '').trim();
        const list = _versions(v.line, v.robot, v.jobName);
        const now = new Date().toISOString();
        const by = _userName();
        try {
            const baseText = await getContent(v);
            // 원문을 먼저 모두 받아 비교를 끝낸 뒤 저장한다 (중간 실패로 기준이 두 개가 되지 않게)
            const updates = [];
            for (const x of list) {
                if (x.id === v.id) continue;
                const text = await getContent(x);
                const summary = JbiDiff.diff(baseText, text).summaryText;
                const patch = { baseId: v.id, baseSummary: summary };
                if (x.isBaseline) patch.isBaseline = false;
                updates.push([x.id, patch]);
            }
            // 새 기준을 먼저 표시하고, 예전 기준을 내린다
            await Storage.update(STORE, v.id, { isBaseline: true, baselineAt: now, baselineBy: by, baselineNote: note });
            for (const [xid, patch] of updates) await Storage.update(STORE, xid, patch);
        } catch (e) {
            UIUtils.toast('기준 판 지정 중 오류: ' + (e.message || e), 'error');
            _draw();
            return;
        }
        UIUtils.closeModal();
        UIUtils.toast(`${v.jobName} ${v.rev}판을 기준 판으로 지정했습니다.`, 'success');
        _openKey = _docKey(v);
        _draw();
    }

    // ── 판 삭제 (관리자, 기준 판 제외) ─────────────────────
    function deleteVersion(id) {
        if (!_isAdmin()) { UIUtils.toast('판 삭제는 관리자만 할 수 있습니다.', 'warning'); return; }
        const v = _findDoc(id);
        if (!v) return;
        if (v.isBaseline) { UIUtils.toast('기준 판은 삭제할 수 없습니다. 다른 판을 기준으로 지정한 뒤 삭제하세요.', 'warning'); return; }
        UIUtils.confirm(`Robot #${v.robot} ${v.jobName} ${v.rev}판(${_fmtDate(v.uploadedAt)} · ${_catText(v)})을 삭제할까요?\n원본 파일도 함께 지워지며 되돌릴 수 없습니다.`, async () => {
            try {
                await Storage.remove(STORE, v.id);
                _contentCache.delete(v.id);
                UIUtils.toast(`${v.rev}판을 삭제했습니다.`, 'success');
            } catch (e) {
                UIUtils.toast('삭제 실패: ' + (e.message || e), 'error');
            }
            _draw();
        });
    }

    return {
        render, openAnalysis, linkProgram, setFocus, setRobotFilter, setSearch, toggleJob,
        openUpload, analyzeFiles, getContent,
        openDiff, printReport, download, setBaseline, deleteVersion,
        isUploadOpen, onRobotChange, dragOver, dragLeave, drop, setDroppedFiles, CATEGORIES
    };
})();
