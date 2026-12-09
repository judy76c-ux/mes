/**
 * 도장로봇 — 로봇별 프로그램 리스트 + 야스카와 로봇 프로그램(JBI) 판 이력 · 개발 TRY-OUT / 4M 변경 관리
 * 페이지: paint-robot (사이드바 생산 관리 > 도장지그 아래)
 * - 프로그램 리스트: 「로봇 프로그램 기준서」(robot_pg_std_data) 표의 '동작 컨트롤' 칸을 로봇별로 모은 목록 (읽기 전용)
 * - JBI 판 이력: RobotPgFilesModule(js/modules/robot-pg-files.js)이 그린다
 * 로봇: A라인 Robot #1~6, B라인 Robot #1~4. 기획: docs/robot-program-file-plan.md
 */
var PaintRobotModule = (function () {
    'use strict';

    const ROBOT_COUNT = { A: 6, B: 4 };
    let _line = 'A';
    let _view = 'programs';   // 'programs' = 프로그램 리스트, 'files' = JBI 판 이력
    let _robot = 0;           // 프로그램 리스트 로봇 필터 (0 = 전체)
    let _container = null;
    let _waitTimer = null;
    let _lastList = {};

    function _esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    // ── 윈도우 폴더에서 파일 끌어다 놓기 (페이지 어디든) ──
    let _dndBound = false;
    function _active() { return !!_container && _container.isConnected; }
    function _hasFiles(e) { const t = e.dataTransfer && e.dataTransfer.types; return !!t && [...t].includes('Files'); }
    function _overlay(on) {
        let o = document.getElementById('paintRobotDropOverlay');
        if (!on) { if (o) o.remove(); return; }
        if (o) return;
        o = document.createElement('div');
        o.id = 'paintRobotDropOverlay';
        o.style.cssText = 'position:fixed;inset:0;z-index:9000;background:rgba(124,58,237,.12);border:4px dashed #7c3aed;display:flex;align-items:center;justify-content:center;pointer-events:none;';
        o.innerHTML = '<div style="background:#fff;padding:18px 28px;border-radius:14px;font-weight:800;color:#6d28d9;box-shadow:0 8px 30px rgba(0,0,0,.2);">JBI 파일을 여기에 놓으면 업로드 창이 열립니다</div>';
        document.body.appendChild(o);
    }
    function _bindDnd() {
        if (_dndBound) return;
        _dndBound = true;
        let depth = 0;
        document.addEventListener('dragenter', e => { if (!_active() || !_hasFiles(e)) return; depth++; if (!(typeof RobotPgFilesModule !== 'undefined' && RobotPgFilesModule.isUploadOpen())) _overlay(true); });
        document.addEventListener('dragleave', e => { if (!_active() || !_hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) _overlay(false); });
        document.addEventListener('dragover', e => { if (!_active() || !_hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
        document.addEventListener('drop', e => {
            if (!_active() || !_hasFiles(e)) return;
            e.preventDefault();   // 놓친 곳에서 브라우저가 파일을 열어 버리지 않게
            depth = 0; _overlay(false);
            if (typeof RobotPgFilesModule !== 'undefined') RobotPgFilesModule.setDroppedFiles(e.dataTransfer.files);
        });
    }

    window.addEventListener('rpf:saved', () => { if (_active() && _view === 'programs') _draw(); });

    function render(container) {
        _container = container;
        _bindDnd();
        _draw();
    }

    function _tab(line, label) {
        const on = _line === line;
        return `<button type="button" onclick="PaintRobotModule.setLine('${line}')"
            style="padding:9px 24px;font-size:.85rem;font-weight:700;border:none;cursor:pointer;background:transparent;white-space:nowrap;
                   border-bottom:3px solid ${on ? '#7c3aed' : 'transparent'};color:${on ? '#7c3aed' : 'var(--text-muted)'};">
            <span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;">smart_toy</span> ${label}
        </button>`;
    }

    function _viewBtn(view, icon, label) {
        const on = _view === view;
        return `<button type="button" class="btn btn-sm ${on ? 'btn-primary' : 'btn-outline'}" onclick="PaintRobotModule.setView('${view}')" style="white-space:nowrap;">
            <span class="material-symbols-outlined">${icon}</span> ${label}</button>`;
    }

    function _draw() {
        if (!_container) return;
        _container.innerHTML = `
        <div class="fade-in-up">
            <div class="card" style="margin-bottom:14px;padding:14px 18px;">
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                    <span class="material-symbols-outlined" style="font-size:26px;color:#7c3aed;">smart_toy</span>
                    <div style="font-size:1.05rem;font-weight:800;color:var(--text-primary);">도장로봇</div>
                    <span style="font-size:.78rem;color:var(--text-muted);">로봇별 프로그램 리스트(도료 컨트롤 CH 1~5 입력) · 야스카와 로봇 프로그램(JBI) 판 이력 · 개발 TRY-OUT / 4M 변경 관리</span>
                    <button type="button" class="btn btn-outline btn-sm" style="margin-left:auto;white-space:nowrap;"
                            onclick="Router.navigate('robot-pg-std')" title="A/B라인 로봇 프로그램명·도료컨트롤러·스핀들 기준표">
                        <span class="material-symbols-outlined">table_chart</span> 로봇 프로그램 기준서
                    </button>
                </div>
            </div>
            <div style="display:flex;align-items:flex-end;gap:0;border-bottom:2px solid var(--border-color);">
                ${_tab('A', 'A라인 (Robot 1~6)')}
                ${_tab('B', 'B라인 (Robot 1~4)')}
                <div style="margin-left:auto;display:flex;gap:4px;padding:4px 0;">
                    ${_viewBtn('programs', 'list_alt', '프로그램 리스트')}
                    ${_viewBtn('files', 'history', 'JBI 판 이력')}
                </div>
            </div>
            <div id="paintRobotHost"></div>
        </div>`;
        const host = _container.querySelector('#paintRobotHost');
        if (_view === 'files') {
            if (typeof RobotPgFilesModule !== 'undefined') RobotPgFilesModule.render(host, _line);
            else host.innerHTML = '<div class="empty-state"><p>JBI 판 이력 화면을 불러오지 못했습니다. 새로고침하세요.</p></div>';
        } else {
            _renderPrograms(host);
        }
    }

    // ── 프로그램 리스트 ────────────────────────────────────
    // 기준서 표의 셀 합치기와 같은 규칙으로 빈 칸을 위 칸 값으로 채운다.
    //  차종: 다음 차종까지 / 품명: 다음 품명(또는 차종)까지 / 동작 컨트롤·Spindle·Driver: 같은 품명 묶음 안에서만
    //  도료 컨트롤은 합치지 않는다. 'X' 는 해당없음.
    function buildProgramList(rows, nRobot) {
        const blank = v => v == null || String(v).trim() === '';
        const isNone = v => /^x$/i.test(String(v || '').trim());
        const out = {};
        for (let n = 1; n <= nRobot; n++) out[n] = [];
        let car = '', part = '';
        const carry = {};
        rows.forEach((r, i) => {
            const carStart = !blank(r.car);
            const partStart = i === 0 || carStart || !blank(r.part);
            if (carStart) car = String(r.car).trim();
            if (carStart) part = '';
            if (!blank(r.part)) part = String(r.part).trim();
            for (let n = 1; n <= nRobot; n++) {
                ['p', 's', 'd'].forEach(k => {
                    const key = `r${n}${k}`;
                    if (!blank(r[key])) carry[key] = String(r[key]).trim();
                    else if (partStart) carry[key] = '';
                });
                const prog = carry[`r${n}p`];
                const ctrl = blank(r[`r${n}c`]) ? '' : String(r[`r${n}c`]).trim();
                if (!prog || isNone(prog)) continue;
                let item = out[n].find(x => x.program === prog);
                if (!item) { item = { program: prog, uses: [], pairs: [], controllers: [], spindles: [], drivers: [] }; out[n].push(item); }
                const use = [car, part].filter(Boolean).join(' / ');
                if (use && !item.uses.includes(use)) { item.uses.push(use); item.pairs.push({ car, part }); }
                if (ctrl && !isNone(ctrl) && !item.controllers.includes(ctrl)) item.controllers.push(ctrl);
                const sp = carry[`r${n}s`], dr = carry[`r${n}d`];
                if (sp && !item.spindles.includes(sp)) item.spindles.push(sp);
                if (dr && !item.drivers.includes(dr)) item.drivers.push(dr);
            }
        });
        return out;
    }

    function _norm(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9가-힣]/g, ''); }

    // 프로그램 이름과 같은(대소문자·기호 무시) 잡 이름의 JBI 이력
    // 프로그램 행 → 올라온 JBI 판들. 업로드할 때 고른 프로그램(program)이 같거나, 잡 이름(//NAME)이 프로그램 이름과 같으면 연결한다.
    function _jbiIndex(line) {
        const docs = [];
        const store = DB.STORES.ROBOT_PROGRAM_FILES;
        if (store && Storage.isStoreReady(store)) (Storage.getAll(store) || []).forEach(d => { if (d.line === line) docs.push(d); });
        return function (robot, program) {
            const nameKey = _norm(program);
            const mine = docs.filter(d => Number(d.robot) === Number(robot) && (d.program ? d.program === program : _norm(d.jobName) === nameKey));
            if (!mine.length) return null;
            const latest = mine.reduce((a, d) => ((d.uploadedAt || '') > (a.uploadedAt || '') ? d : a), mine[0]);
            return { jobName: latest.jobName, count: mine.length, latest, base: mine.find(d => d.isBaseline) || null };
        };
    }

    function _renderPrograms(host) {
        const STD = DB.STORES.ROBOT_PG_STD_DATA;
        if (_waitTimer) { clearTimeout(_waitTimer); _waitTimer = null; }
        if (!Storage.isStoreReady(STD) || typeof RobotPgStdModule === 'undefined') {
            host.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;gap:8px;padding:60px 0;color:var(--text-muted);">
                <span class="material-symbols-outlined" style="animation:spin 1s linear infinite;">progress_activity</span> 로봇 프로그램 기준서 불러오는 중...</div>`;
            const started = Date.now();
            const poll = () => {
                if (!host.isConnected) return;
                if (Storage.isStoreReady(STD) || Date.now() - started > 60000) { _renderPrograms(host); return; }
                _waitTimer = setTimeout(poll, 400);
            };
            _waitTimer = setTimeout(poll, 400);
            return;
        }
        const line = _line;
        RobotPgStdModule.getLineRows(line).then(rows => {
            if (!host.isConnected || line !== _line || _view !== 'programs') return;
            (typeof PaintControllerModule !== 'undefined' ? PaintControllerModule.load() : Promise.resolve()).catch(() => {}).then(() => { if (host.isConnected && line === _line && _view === 'programs') _drawPrograms(host, rows); });
        }).catch(e => {
            host.innerHTML = `<div class="empty-state"><p style="color:var(--accent-red, #dc2626);">${_esc(e.message || e)}</p></div>`;
        });
    }

    function _drawPrograms(host, rows) {
        const n = ROBOT_COUNT[_line] || 6;
        const list = buildProgramList(rows, n);
        _lastList = list;
        const pcOn = (no, it) => typeof PaintControllerModule !== 'undefined' && PaintControllerModule.hasData(_line, no, it.controllers);
        const canUp = typeof AuthModule !== 'undefined' && AuthModule.canWritePage && (AuthModule.canWritePage('paint-robot') || AuthModule.canWritePage('robot-pg-std'));
        const jbi = _jbiIndex(_line);
        const isB = _line === 'B';
        const total = Object.values(list).reduce((s, l) => s + l.length, 0);
        const robots = _robot ? [_robot] : Array.from({ length: n }, (_, i) => i + 1);
        const robotBtn = (no, label) => `<button type="button" class="btn btn-sm ${_robot === no ? 'btn-primary' : 'btn-outline'}"
            onclick="PaintRobotModule.setRobot(${no})" style="white-space:nowrap;">${label}</button>`;
        const TH = 'style="white-space:nowrap;padding:7px 9px;"';
        const TD = 'style="white-space:nowrap;padding:6px 9px;"';
        const TDW = 'style="white-space:normal;word-break:keep-all;padding:6px 9px;min-width:9em;max-width:20em;"';

        // 전체 보기: 로봇별 한 줄 요약 (자세한 목록은 로봇 버튼 또는 「상세」)
        const summary = () => {
            const pc = typeof PaintControllerModule !== 'undefined' ? PaintControllerModule : null;
            const rowsHtml = Array.from({ length: n }, (_, i) => i + 1).map(no => {
                const items = list[no] || [];
                const withFile = items.filter(it => jbi(no, it.program)).length;
                const ctrls = [...new Set(items.flatMap(it => it.controllers))];
                const chDone = pc ? ctrls.reduce((a, c) => a + pc.chCount(_line, no, c), 0) : 0;
                const ctrlDone = pc ? ctrls.filter(c => pc.chCount(_line, no, c) > 0).length : 0;
                const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
                const bar = (a, b) => `<span style="display:inline-block;width:70px;height:7px;background:var(--border-color);border-radius:4px;vertical-align:middle;overflow:hidden;"><span style="display:block;height:100%;width:${pct(a, b)}%;background:#7c3aed;"></span></span>`;
                return `<tr>
                    <td ${TD}><b>Robot #${no}</b></td>
                    <td style="white-space:nowrap;padding:6px 12px;text-align:right;">${items.length}</td>
                    <td style="white-space:nowrap;padding:6px 12px;text-align:right;">${withFile} / ${items.length} ${bar(withFile, items.length)}</td>
                    <td style="white-space:nowrap;padding:6px 12px;text-align:right;">${ctrls.length}</td>
                    <td style="white-space:nowrap;padding:6px 12px;text-align:right;">${ctrlDone} / ${ctrls.length} ${bar(ctrlDone, ctrls.length)}</td>
                    <td style="white-space:nowrap;padding:6px 12px;text-align:right;">${chDone} / ${ctrls.length * 5}</td>
                    <td ${TD}><button type="button" class="btn btn-outline btn-sm" style="padding:1px 10px;" onclick="PaintRobotModule.setRobot(${no})">상세</button></td>
                </tr>`;
            }).join('');
            return `<div class="card" style="padding:0;overflow:hidden;"><div style="overflow-x:auto;">
                <table class="data-table data-table--content" style="width:max-content;min-width:60%;table-layout:auto;border-collapse:collapse;font-size:.82rem;">
                <thead><tr><th ${TH}>${_line}라인 로봇</th><th ${TH}>프로그램 수</th><th ${TH}>업로드된 파일</th><th ${TH}>도료 컨트롤러 수</th><th ${TH}>CH 값 입력 컨트롤러</th><th ${TH}>입력된 CH</th><th ${TH}></th></tr></thead>
                <tbody>${rowsHtml}</tbody></table></div></div>`;
        };

        const card = no => {
            const items = list[no] || [];
            const body = items.map((it, i) => {
                const hit = jbi(no, it.program);
                const fileCell = hit
                    ? `<a href="javascript:void(0)" onclick="PaintRobotModule.openJbi(${no}, '${_esc(hit.jobName).replace(/'/g, '&#39;')}')"
                         title="${_esc(hit.jobName)} · ${hit.count}판${hit.base ? ` · 기준 ${hit.base.rev}판` : ''} — 판 이력 열기" style="color:var(--accent-blue,#2563eb);">${_esc(hit.latest.fileName)} <span style="color:var(--text-muted);">(${hit.latest.rev}판)</span></a>`
                    : '<span style="color:var(--text-muted);">-</span>';
                const ctrls = it.controllers;
                const pcApi = typeof PaintControllerModule !== 'undefined' ? PaintControllerModule : null;
                const chCell = ctrls.length && pcApi ? ctrls.map(c => `${pcApi.chCount(_line, no, c)} / 5`).join('<br>') : '-';
                return `<tr>
                    <td style="white-space:nowrap;padding:6px 9px;text-align:right;color:var(--text-muted);">${i + 1}</td>
                    <td ${TDW}>${it.pairs.map(p => _esc(p.car) || '-').join('<br>')}</td>
                    <td ${TDW}>${it.pairs.map(p => _esc(p.part) || '-').join('<br>')}</td>
                    <td ${TD}><b>${_esc(it.program)}</b></td>
                    <td ${TD}>${fileCell}</td>
                    <td ${TD}>${canUp ? `<button type="button" class="btn btn-primary btn-sm" style="padding:1px 8px;white-space:nowrap;" onclick="PaintRobotModule.upload(${no}, ${i})" title="이 프로그램의 JBI 파일 올리기"><span class="material-symbols-outlined" style="font-size:15px;">upload_file</span> 업로드</button>` : ''}</td>
                    <td ${TD}>${ctrls.length ? ctrls.map(_esc).join('<br>') : '-'}</td>
                    <td style="white-space:nowrap;padding:6px 9px;text-align:center;">${chCell}</td>
                    <td ${TD}>${canUp && ctrls.length ? `<button type="button" class="btn ${pcOn(no, it) ? 'btn-outline' : 'btn-secondary'} btn-sm" style="padding:1px 8px;white-space:nowrap;" onclick="PaintRobotModule.paintCtrl(${no}, ${i})" title="CH 1~5 무화·패턴·도료 압력(bar) 입력"><span class="material-symbols-outlined" style="font-size:15px;">${pcOn(no, it) ? 'check_circle' : 'palette'}</span> ${pcOn(no, it) ? '입력됨' : '입력'}</button>` : ''}</td>
                    <td style="white-space:nowrap;padding:6px 9px;text-align:right;">${it.spindles.map(_esc).join(', ')}</td>
                    ${isB ? `<td style="white-space:nowrap;padding:6px 9px;text-align:right;">${it.drivers.map(_esc).join(', ')}</td>` : ''}
                </tr>`;
            }).join('');
            return `<div class="card" style="padding:0;overflow:hidden;">
                <div style="display:flex;align-items:center;gap:8px;padding:10px 14px;background:#1e293b;color:#fff;">
                    <span class="material-symbols-outlined" style="font-size:18px;">smart_toy</span>
                    <b>${_line}라인 Robot #${no}</b>
                    <span style="margin-left:auto;font-size:.76rem;color:#cbd5e1;">프로그램 ${items.length}개</span>
                </div>
                <div style="overflow-x:auto;">
                ${items.length ? `<table class="data-table data-table--content" style="width:max-content;min-width:100%;table-layout:auto;border-collapse:collapse;font-size:.8rem;">
                    <thead><tr><th ${TH}>No</th><th ${TH}>차종</th><th ${TH}>품명</th><th ${TH}>로봇 프로그램</th><th ${TH}>업로드 파일명</th><th ${TH}>업로드</th><th ${TH}>도료 컨트롤러</th><th ${TH}>CH 수</th><th ${TH}>CH 값 입력</th><th ${TH}>Spindle</th>${isB ? `<th ${TH}>Driver</th>` : ''}</tr></thead>
                    <tbody>${body}</tbody></table>` : '<div style="padding:24px;color:var(--text-muted);text-align:center;">기준서에 등록된 프로그램이 없습니다.</div>'}
                </div>
            </div>`;
        };

        host.innerHTML = `
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 4px;">
                ${robotBtn(0, '전체')}
                ${Array.from({ length: n }, (_, i) => robotBtn(i + 1, `Robot #${i + 1}`)).join('')}
                <span style="margin-left:auto;font-size:.76rem;color:var(--text-muted);white-space:nowrap;">
                    「로봇 프로그램 기준서」 동작 컨트롤 기준 · ${_line}라인 프로그램 ${total}개 (로봇별 중복 포함) · 'X'(해당없음) 제외${_robot ? '' : ' · 로봇을 고르면 상세 목록'}
                </span>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(100%,1fr));gap:12px;align-items:start;">
                ${_robot ? robots.map(card).join('') : summary()}
            </div>`;
    }

    function setLine(line) {
        _line = line === 'B' ? 'B' : 'A';
        _robot = 0;
        _draw();
    }
    function setView(view) {
        _view = view === 'files' ? 'files' : 'programs';
        _draw();
    }
    function setRobot(no) {
        _robot = Number(no) || 0;
        _draw();
    }
    // 프로그램 리스트 행의 「업로드」: 해당 로봇·차종·품명을 채운 업로드 창
    function upload(robot, idx) {
        const it = (_lastList[robot] || [])[idx];
        const first = it && it.pairs[0];
        const car = first ? first.car : '', part = first ? first.part : '';
        if (typeof RobotPgFilesModule === 'undefined') return;
        RobotPgFilesModule.openUpload({ line: _line, robot, car: car || '', part: part || '', program: it ? it.program : '' });
    }
    function paintCtrl(robot, idx) {
        const it = (_lastList[robot] || [])[idx];
        if (!it || typeof PaintControllerModule === 'undefined') return;
        PaintControllerModule.openFor(_line, robot, it.controllers, () => _draw());
    }
    function openJbi(robot, jobName) {
        const name = String(jobName || '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        if (typeof RobotPgFilesModule !== 'undefined' && RobotPgFilesModule.setFocus) RobotPgFilesModule.setFocus(_line, robot, name);
        _view = 'files';
        _draw();
    }

    return { render, upload, paintCtrl, setLine, setView, setRobot, openJbi, buildProgramList };
})();
