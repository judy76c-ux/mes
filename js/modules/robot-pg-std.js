/**
 * 로봇 프로그램 기준서 (Robot Program Standard)
 * 페이지: robot-pg-std
 * DB 스토어: robot_pg_std_data
 * A라인(Robot 1~6) / B라인(Robot 1~4) 두 탭으로 구성
 */
var RobotPgStdModule = (function () {
    'use strict';

    const STORE = DB.STORES.ROBOT_PG_STD_DATA;
    const KEY   = 'ROBOT_PG_STD';

    // ── 상태 ────────────────────────────────────────────────────────────
    let _data      = null;   // 전체 데이터 객체
    let _line      = 'A';   // 현재 탭 ('A' | 'B')
    let _container = null;
    let _dirty     = false;
    let _merge     = true;  // 엑셀처럼 셀 합치기 (끄면 빈 칸까지 한 칸씩 편집)
    let _editMode  = false; // 프로그램 수정 모드 (끄면 보기 전용 — 실수로 셀을 고치지 않게)

    // ── 기본 데이터 ─────────────────────────────────────────────────────
    function _defaultData() {
        return {
            id:       KEY,
            excelSync: '2026-10-31',
            docNoA:   'KC-P-작업-A',
            docNoB:   'KC-P-작업-11',
            revA:     '2026.01',
            revB:     '2025.03.05',
            ..._docDefaults(),
            history: [
                { no:'1', date:'2019.11.01', content:'최초 제정' },
                { no:'2', date:'2025.03.05', content:'프로그램 추가 (RIVIAN, C223)' }
            ],
            lineA: { rows: _defaultRowsA() },
            lineB: { rows: _defaultRowsB() }
        };
    }

    // 문서 머리글(엑셀 작업 기준서 상단과 같은 항목): 제목·부제·제정일·결재 서명
    const OLD_DESC = { A: 'A라인 도장 로봇, 컨트롤러번호 표준표', B: 'B라인 도장 로봇, 컨트롤러번호 표준표' };
    function _docDefaults() {
        return {
            titleA: '작업 기준서', titleB: '작업 기준서',
            descA:  'A라인 도장 로봇, 도료컨트롤러 기준표',
            descB:  'B라인 도장 로봇, 도료컨트롤러 기준표',
            estA:   '2019.11.01', estB: '2019.11.01',
            signA:  { writer:'', reviewer:'', approver:'' },
            signB:  { writer:'', reviewer:'', approver:'' }
        };
    }

    // A라인 초기 데이터 (Excel PROGRAM_A 기준, Robot 1~6 — 2026-10-31 엑셀 기준서와 대조 반영)
    function _r(id, car, part, r1p,r1c,r1s, r2p,r2c,r2s, r3p,r3c,r3s, r4p,r4c,r4s, r5p,r5c,r5s, r6p,r6c,r6s) {
        return { id, car:car||'', part:part||'',
            r1p:r1p||'', r1c:r1c||'', r1s:r1s||'',
            r2p:r2p||'', r2c:r2c||'', r2s:r2s||'',
            r3p:r3p||'', r3c:r3c||'', r3s:r3s||'',
            r4p:r4p||'', r4c:r4c||'', r4s:r4s||'',
            r5p:r5p||'', r5c:r5c||'', r5s:r5s||'',
            r6p:r6p||'', r6c:r6c||'', r6s:r6s||'' };
    }

    // B라인 초기 데이터 (Excel PROGRAM_B(11) 기준, Robot 1~4, Spindle+Driver — 2026-10-31 엑셀 기준서와 대조 반영)
    function _rb(id, car, part, r1p,r1c,r1s,r1d, r2p,r2c,r2s,r2d, r3p,r3c,r3s,r3d, r4p,r4c,r4s,r4d) {
        return { id, car:car||'', part:part||'',
            r1p:r1p||'', r1c:r1c||'', r1s:r1s||'', r1d:r1d||'',
            r2p:r2p||'', r2c:r2c||'', r2s:r2s||'', r2d:r2d||'',
            r3p:r3p||'', r3c:r3c||'', r3s:r3s||'', r3d:r3d||'',
            r4p:r4p||'', r4c:r4c||'', r4s:r4s||'', r4d:r4d||'' };
    }

    function _defaultRowsA() {
        return [
            _r('a01','GOLF-7','KNOB',           'GOLF','GOLF',1400,   'GOLF','GOLF',1400,   'GOLF','DYS',1400,    'GOLF','DYS',1400,    'GOLF','DYS',1400,    'GOLF','DYS',1400),
            _r('a02','','',                      '','','',             '','','',             '','WHI','',          '','WHI','',          '','WHI','',          '','WHI',''),
            _r('a03','A3','A3, Q2 KNOB',         'A3 High knob','A3 HIGH',1400, 'A3 High knob','A3 HIGH',1400, 'A3 High knob','A3HI-6PS',1400, 'A3 High knob','A3HI-6PS',1400, 'A3 High knob','A3HI-6PS',1400, 'A3 High knob','A3HI-6PS',1400),
            _r('a04','','',                      '','A3 BC','',        '','A3 BC','',        '','A3BC-6PS','',     '','A3BC-6PS','',     '','A3BC-6PS','',     '','A3BC-6PS',''),
            _r('a05','','',                      '','A3 LOW','',       '','A3 LOW','',       '','A3LO-6PS','',     '','A3LO-6PS','',     '','A3LO-6PS','',     '','A3LO-6PS',''),
            _r('a06','','',                      '','A3 HIGH','',      '','A3 HIGH','',      'A3 High knob','A3HI-GR','', 'A3 High knob','A3HI-GR','', 'A3 High knob','A3HI-GR','', 'A3 High knob','A3HI-GR',''),
            _r('a07','','',                      '','A3 BC','',        '','A3 BC','',        '','A3BC-GR','',      '','A3BC-GR','',      '','A3BC-GR','',      '','A3BC-GR',''),
            _r('a08','','',                      '','A3 LOW','',       '','A3 LOW','',       '','A3LO-GR','',      '','A3LO-GR','',      '','A3LO-GR','',      '','A3LO-GR',''),
            _r('a09','','PA KNOBS',              'A3 PA High knob','PA 6PS',1400, 'A3 PA High knob','PA 6PS',1400, 'A3 PA High knob','PA 6PS',1400, 'PA High knob','PA 6PS',1400, 'PA High knob','PA 6PS',1400, 'PA High knob','PA 6PS',1400),
            _r('a10','','',                      '','PA AZ3','',       '','PA AZ3','',       '','PA AZ3','',       '','PA AZ3','',       '','PA AZ3','',       '','PA AZ3',''),
            _r('a11','','PAO',                   'A3 - PAO','A3 PAO',1000, 'A3 - PAO','A3 PAO',1000, 'A3 - PAO','PAO 6PS',1000, 'A3 - PAO','PAO 6PS',1000, 'A3 - PAO','PAO 6PS',1000, 'A3 - PAO','PAO 6PS',1000),
            _r('a12','','',                      '','','',             '','','',             '','PAO AZ3','',      '','PAO AZ3','',      '','PAO AZ3','',      '','PAO AZ3',''),
            _r('a13','','',                      '','','',             '','','',             '','PAO BC5','',      '','PAO BC5','',      '','PAO BC5','',      '','PAO BC5',''),
            _r('a14','','',                      '','','',             '','','',             '','PAO ET1','',      '','PAO ET1','',      '','PAO ET1','',      '','PAO ET1',''),
            _r('a15','','ECALL',                 'PA ecall','PA ecall',400, 'PA ecall','PA ecall',400, 'PA ecall','PA ecall',400, 'PA ecall','PA ecall',400, 'PA ecall','PA ecall',400, 'PA ecall','PA ecall',400),
            _r('a16','XFD','1spot',              'XFD knob','1SPOT',1400, 'XFD knob','1SPOT',1400, 'XFD knob','1SPOT BK',1400, 'XFD knob','1SPOT BK',1400, 'XFD knob','1SPOT BK',1400, 'XFD knob','1SPOT BK',1400),
            _r('a17','','',                      '','','',             '','','',             '','1SPOT GR','',     '','1SPOT GR','',     '','1SPOT GR','',     '','1SPOT GR',''),
            _r('a18','','3spot',                 'XFD seesaw','3SPOT',1400, 'XFD seesaw','3SPOT',1400, 'XFD seesaw','3SPOT BK',1400, 'XFD seesaw','3SPOT BK',1400, 'XFD seesaw','3SPOT BK',1400, 'XFD seesaw','3SPOT BK',1400),
            _r('a19','','',                      '','','',             '','','',             '','3SPOT GR','',     '','3SPOT GR','',     '','3SPOT GR','',     '','3SPOT GR',''),
            _r('a20','T1XX','LENS',              'T1xx lens','T1XXLENS',1000, 'T1XX LENS','T1XXLENS',1000, 'T1xx lens','T1XXLENS',1000, 'T1xx lens','T1XXLENS',1000, '','','', '','',''),
            _r('a21','','P-BUTTON',              'T1xx park','PBUTTON',1400, 'T1XX PARK','PBUTTON',1400, 'T1xx park','PBUTTON',1400, 'T1xx park','PBUTTON',1400, '','','', '','',''),
            _r('a22','','UMBRELLA',              'T1xx-UMBRELLA','UMBRELLA',400, 'T1xx-UMBRELLA','UMBRELLA',400, 'T1xx-UMBRELLA','UMBRELLA',400, 'T1xx-UMBRELLA','UMBRELLA',400, '','','', '','',''),
            _r('a24','','COVER SIDE',            'T1xx-SIDE COVER','SIDE COVER',400, 'T1xx-SIDE COVER','SIDE COVER',400, 'T1xx-SIDE COVER','SIDE COVER',400, 'T1xx-SIDE COVER','SIDE COVER',400, '','','', '','',''),
            _r('a25','GM','Emblem',              'Emblem','Emblem',400, 'Emblem','Emblem',400, 'Emblem','Emblem',400, 'Emblem','Emblem',400, 'Emblem','Emblem','', 'Emblem','Emblem',''),
            _r('a26','RVIN','Side bezel',        'Side bezel','Side bezel',400, 'Side bezel','Side bezel',400, 'Side bezel','Side bezel',400, 'Side bezel','Side bezel',400, '','','', '','',''),
            _r('a27','J34A','KNOB',              'J34A','J34AKNOB',1400, 'J34A','J34AKNOB',1400, 'J34A','J34KN-BK',1400, 'J34A','J34KN-BK',1400, 'J34A','J34KN-BK',1400, 'J34A','J34KN-BK',1400),
            _r('a28','','',                      '','','',             '','','',             '','J34KN-GR','',     '','J34KN-GR','',     '','J34KN-GR','',     '','J34KN-GR',''),
            _r('a29','P702','LENS',              'P702-LENS','p702-lens',1000, 'P702-LENS','p702-lens',1000, 'P702-LENS','p702-lens',1000, 'P702-LENS','p702-lens',1000, 'P702-LENS','p702-lens',1000, 'P702-LENS','p702-lens',1000),
            _r('a30','','BUTTON',                'P702-BUTTON','p702-button',1400, 'P702-BUTTON','p702-button',1400, 'P702-BUTTON','p702-button',1400, 'P702-BUTTON','p702-button',1400, 'P702-BUTTON','p702-button',1400, 'P702-BUTTON','p702-button',1400)
        ];
    }

    function _defaultRowsB() {
        return [
            _rb('b01','A8','HOUSING',            'A8-housing','A8 HOU 1PH',350,350, 'A8-housing','A8 HOU 1PH',350,350, 'A8-housing','A8 HOU 1PH',350,350, 'A8-housing','A8 HOU 1PH',350,350),
            _rb('b02','','',                      '','A8 HOU 6PS',null,null, '','A8 HOU 6PS',null,null, '','A8 HOU 6PS',null,null, '','A8 HOU 6PS',null,null),
            _rb('b03','','UPPER',                 'A8 -upper','A8 UPPER 1PH',300,300, 'A8 -upper','A8 UPPER 1PH',300,300, 'A8 -upper','A8 UPPER 1PH',300,300, 'A8 -upper','A8 UPPER 1PH',300,300),
            _rb('b04','','',                      'A8 -upper(6PS)','A8 UPPER 6PS',null,null, 'A8 -upper(6PS)','A8 UPPER 6PS',null,null, 'A8 -upper(6PS)','A8 UPPER 6PS',null,null, 'A8 -upper(6PS)','A8 UPPER 6PS',null,null),
            _rb('b05','','LOWER',                 'A8- LOWER','A8 LOW IPH',350,350, 'A8- LOWER','A8 LOW IPH',350,350, 'A8- LOWER','A8 LOW IPH',350,350, 'A8- LOWER','A8 LOW IPH',350,350),
            _rb('b06','','',                      'A8 -LOWER(6PS)','A8 LOW 6PS',null,null, 'A8 -LOWER(6PS)','A8 LOW 6PS',null,null, 'A8 -LOWER(6PS)','A8 LOW 6PS',null,null, 'A8 -LOWER(6PS)','A8 LOW 6PS',null,null),
            _rb('b08','T1xx','lens',              'X','',null,null,    'T1-LENS','T1-LENS',350,350, 'T1-LENS','T1-LENS',350,350, 'T1-LENS','T1-LENS',350,350),
            _rb('b09','','P',                     'X','',null,null,    'T1-P.BUTTON','P.BUTTON',350,350, 'T1-P.BUTTON','P.BUTTON',350,350, 'T1-P.BUTTON','P.BUTTON',350,350),
            _rb('b10','','IL',                    'T1 IL','T1XX IL',350,350, 'T1 IL','T1XX IL',350,350, 'T1 IL','T1XX IL',350,350, 'T1 IL','T1XX IL',350,350),
            _rb('b11','T1xx CROME','DECO 1',      'T1-DECO-1','DECO1',350,350, 'T1-DECO-1','DECO1',350,350, 'T1-DECO-1','DECO1',350,350, 'T1-DECO-1','DECO1',350,350),
            _rb('b12','','DECO 2',                'T1-DECO-2','DECO2',350,350, 'T1-DECO-2','DECO2',350,350, 'T1-DECO-2','DECO2',350,350, 'T1-DECO-2','DECO2',350,350),
            _rb('b13','','DECO 3',                '','',null,null,     'T1-DECO-3','DECO3',300,300, 'T1-DECO-3','DECO3',300,300, 'T1-DECO-3','DECO3',300,300),
            _rb('b14','','LINER',                 '','',null,null,     'T1-LINER','LINER',300,300, 'T1-LINER','LINER',300,300, 'T1-LINER','LINER',300,300),
            _rb('b15','BT1xx CROME','DECO 1',     'T1-DECO-1','BT1-DECO1',350,350, 'T1-DECO-1','BT1-DECO1',350,350, 'T1-DECO-1-G','BT1-DECO1',350,350, 'T1-DECO-1','BT1-DE1',350,350),
            _rb('b16','','DECO 2',                'T1-DECO-2','BT1-DECO2',350,350, 'T1-DECO-2','BT1-DECO2',350,350, 'T1-DECO-2-G','BT1-DECO2',350,350, 'T1-DECO-2','BT1-DE2',350,350),
            _rb('b17','','DECO 3',                'T1-DECO-3','BT1-DECO3',300,300, 'T1-DECO-3','BT1-DECO3',300,300, 'T1-DECO-3-G','BT1-DECO3',300,300, 'T1-DECO-3-G','BT1-DE3',300,300),
            _rb('b18','','LINER',                 'T1-LINER','BT1 LINE',300,300, 'T1-LINER','BT1 LINE',300,300, 'BT1-LINER-G','BT1-LINE',300,300, 'BT1-LINER-G','BT1-LIN',300,300),
            _rb('b19','T1XX','KNOB LOWER',        'T1xx-LOWER','LOWER',300,300, 'T1xx-LOWER','LOWER',300,300, 'T1xx-LOWER','LOWER',300,300, 'T1xx-LOWER','LOWER',300,300),
            _rb('b20','P702','LENS',              'P702-PRND','PRND',350,350, 'P702-PRND','PRND',350,350, 'P702-PRND','PRND',350,350, 'P702-PRND','PRND',350,350),
            _rb('b21','C223','DECO-KNOB',         'C223-DECO-KNOB','DECO KNOB',350,350, 'C223-DECO-KNOB','DECO KNOB',350,350, 'C223-DECO-KNOB','DECO KNOB',350,350, 'C223-DECO-KNOB','DECO KNOB',350,350),
            _rb('b22','','HOR',                   'C223-HOL','C223-HOL',300,300, 'C223-HOL','C223-HOL',300,300, 'C223-HOL','C223-HOL',300,300, 'C223-HOL','C223-HOL',300,300),
            _rb('b23','','X-VANE',                'C223-X','X VANE',350,350, 'C223-X','X VANE',350,350, 'C223-X','X VANE',350,350, 'C223-X','X VANE',350,350),
            _rb('b24','RIVIAN','TBU RR-FR BACK',  'R1 RR FR','RR-FR',450,500, 'R1 RR FR','RR-FR',450,500, 'R1 RR FR','RR-FR',450,500, 'R1 RR FR','RR-FR',450,500),
            _rb('b25','','TBU FR BACK CAMP',      'FRCAMP','CAMP',450,500, 'FRCAMP','CAMP',450,500, 'FRCAMP','CAMP',450,500, 'FRCAMP','CAMP',450,500),
            _rb('b26','','TBU 2ND BACK LH/RH',    'BACK LH/RH','BACK LH/RH',null,null, 'BACK LH/RH','BACK LH/RH',null,null, 'BACK LH/RH','BACK LHRH',null,null, 'BACK LH/RH','BACK LH/RH',null,null),
            _rb('b32','','TBU 2ND LH/RH(CAPTAIN)', 'R1 CAPTAIN','TBU R1S',450,500, 'R1 CAPTAIN','TBU R1S',450,500, 'R1 CAPTAIN','TBU R1S',450,500, 'R1 CAPTAIN','TBU R1S',450,500),
            _rb('b33','','RAIL COVER(CAPTAIN)',    'RAIL COVER (CAP)','RAIL COVER (CAP)',300,350, 'RAIL COVER (CAP)','RAIL COVER (CAP)',300,350, 'RAIL COVER (CAP)','RAIL COVER (CAP)',300,350, 'RAIL COVER (CAP)','RAIL COVER (CAP)',300,350),
            _rb('b34','','RAIL COVER',             'RAIL COVER (BIG)','RAIL COVER (BIG)',300,350, 'RAIL COVER (BIG)','RAIL COVER (BIG)',300,350, 'RAIL COVER (BIG)','RAIL COVER (BIG)',300,350, 'RAIL COVER (BIG)','RAIL COVER (BIG)',300,350),
            _rb('b28','','TBU 2ND LH',            '2ND LH/RH','2ND',null,null, '2ND LH/RH','2ND LH',null,null, '2ND LH/RH','2ND LH',null,null, '2ND LH/RH','2ND LH',null,null),
            _rb('b29','','TBU 2ND RH',            '2ND LH/RH','2ND RH',null,null, '2ND LH/RH','2ND RH',null,null, '2ND LH/RH','2ND RH',null,null, '2ND LH/RH','2ND RH',null,null),
            _rb('b30','','BEZEL A/REST(중)',       'A/REST-M','A/REST-M',350,400, 'A/REST-M','A/REST-M',350,400, 'A/REST-M','A/REST-M',350,400, 'A/REST-M','A/REST-M',350,400),
            _rb('b31','','BEZEL A/REST(대)',       'A/REST-L','A/REST-L',450,500, 'A/REST-L','A/REST-L',450,500, 'A/REST-L','A/REST-L',450,500, 'A/REST-L','A/REST-L',450,500)
        ];
    }

    // ── ID 생성 ─────────────────────────────────────────────────────────
    function _uid(prefix) {
        return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    }

    // ── 로드 / 저장 ─────────────────────────────────────────────────────
    // 저장된 기준서를 엑셀 기준서(A: KC-P-작업-A, B: KC-P-작업-11 / 2025.03.05)와 대조해 확인된 값으로 1회 교체한다.
    // 문서번호·개정일·개정이력은 유지하고, A·B라인 표만 위 기본 데이터로 바꾼다.
    const EXCEL_SYNC = '2026-10-31';

    async function _load() {
        const all = Storage.getAll(STORE) || [];
        const found = all.find(r => r.id === KEY);
        _data = found ? found : _defaultData();
        // 머리글 항목이 없던 예전 저장본은 기본값으로 채우고, 예전 부제는 엑셀 문구로 바꾼다
        const defs = _docDefaults();
        Object.keys(defs).forEach(k => { if (_data[k] == null) _data[k] = defs[k]; });
        ['A', 'B'].forEach(l => { if (_data['desc' + l] === OLD_DESC[l]) _data['desc' + l] = defs['desc' + l]; });
        if (found && found.excelSync !== EXCEL_SYNC) {
            _data.lineA = { ...(_data.lineA || {}), rows: _defaultRowsA() };
            _data.lineB = { ...(_data.lineB || {}), rows: _defaultRowsB() };
            _data.excelSync = EXCEL_SYNC;
            await _save();
        }
    }

    async function _save() {
        if (!_data) return;
        await Storage.put(STORE, _data);
        _dirty = false;
    }

    // ── 유틸 ────────────────────────────────────────────────────────────
    function _esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    function _rows() {
        return _line === 'A' ? _data.lineA.rows : _data.lineB.rows;
    }

    // ── 렌더 ────────────────────────────────────────────────────────────
    async function init() { await _load(); }

    // 다른 화면(도장로봇 프로그램 리스트)에서 라인 표를 읽어 간다. 복사본을 돌려주므로 고쳐도 기준서에 영향 없음.
    // 스토어가 준비되기 전에 부르면 기본값으로 굳어지므로, 부르는 쪽에서 Storage.isStoreReady(STORE) 를 확인한다.
    async function getLineRows(line) {
        if (!_data) await _load();
        const rows = (line === 'B' ? _data.lineB : _data.lineA)?.rows || [];
        return rows.map(r => ({ ...r }));
    }

    function render(container) {
        _container = container;
        if (!_data) {
            _load().then(() => _renderAll()).catch(err => {
                console.error('[RobotPgStd] load error:', err);
                container.innerHTML = `<div class="empty-state"><p style="color:red;">${err.message}</p></div>`;
            });
        } else {
            _renderAll();
        }
    }

    function _renderAll() {
        if (!_container) return;

        const isA = _line === 'A';
        const nRobot = isA ? 6 : 4;
        const ed = _editMode;

        _container.innerHTML = `
        <div class="fade-in-up">

            <!-- 헤더 카드: 엑셀 작업 기준서 상단 형식 (로고 · 문서번호/제정일·개정일 · 제목/부제 · 결재) -->
            <div class="card" style="margin-bottom:14px;padding:14px 18px;">
                <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
                    <div style="display:flex;align-items:center;gap:10px;">
                        <span class="material-symbols-outlined" style="font-size:24px;color:#7c3aed;">precision_manufacturing</span>
                        <div style="font-size:1rem;font-weight:800;color:var(--text-primary);">로봇 프로그램 기준서</div>
                        <span style="font-size:.74rem;color:var(--text-muted);">${ed
                            ? '점선 칸은 눌러서 수정 · 결재는 이름을 골라 서명'
                            : '보기 전용 — 고치려면 「프로그램 수정」을 누르세요'}</span>
                    </div>
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <button class="btn ${ed ? 'btn-primary' : 'btn-outline'} btn-sm" onclick="RobotPgStdModule.toggleEditMode()"
                            title="${ed ? '수정을 마치고 보기 전용으로 돌아갑니다 (자동 저장)' : '표·머리글·개정이력을 고칠 수 있게 합니다'}"
                            style="${ed ? 'background:#f59e0b;border-color:#f59e0b;color:#fff;' : ''}">
                            <span class="material-symbols-outlined">${ed ? 'check' : 'edit'}</span> ${ed ? '수정 완료' : '프로그램 수정'}
                        </button>
                        ${ed ? `<button class="btn btn-primary btn-sm" onclick="RobotPgStdModule.addRow()">
                            <span class="material-symbols-outlined">add</span> 행 추가
                        </button>` : ''}
                        <button class="btn btn-outline btn-sm" onclick="RobotPgStdModule.printDoc()" title="현재 탭(${isA ? 'A' : 'B'}라인) 기준서를 A3 가로 한 장으로 인쇄">
                            <span class="material-symbols-outlined">print</span> 인쇄 (A3)
                        </button>
                        ${ed ? `<button class="btn btn-secondary btn-sm" onclick="RobotPgStdModule.saveNow()" id="rpsSaveBtn"
                            style="${_dirty ? '' : 'opacity:.55;'}">
                            <span class="material-symbols-outlined">save</span> 저장
                        </button>` : ''}
                    </div>
                </div>
                ${_docHeaderHtml(ed, true)}
            </div>

            <!-- 탭 -->
            <div style="display:flex;gap:0;margin-bottom:0;border-bottom:2px solid var(--border-color);">
                <button onclick="RobotPgStdModule.setLine('A')"
                    style="padding:9px 24px;font-size:.85rem;font-weight:700;border:none;cursor:pointer;
                           border-bottom:3px solid ${isA ? '#7c3aed' : 'transparent'};
                           color:${isA ? '#7c3aed' : 'var(--text-muted)'};background:transparent;">
                    <span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;">robot_2</span>
                    A라인 (Robot 1~6)
                </button>
                <button onclick="RobotPgStdModule.setLine('B')"
                    style="padding:9px 24px;font-size:.85rem;font-weight:700;border:none;cursor:pointer;
                           border-bottom:3px solid ${!isA ? '#7c3aed' : 'transparent'};
                           color:${!isA ? '#7c3aed' : 'var(--text-muted)'};background:transparent;">
                    <span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;">robot_2</span>
                    B라인 (Robot 1~4)
                </button>
            </div>

            <!-- 범례 -->
            <div style="display:flex;align-items:center;gap:14px;padding:8px 4px;font-size:.72rem;color:var(--text-muted);">
                <span><span style="display:inline-block;width:10px;height:10px;background:rgba(14,165,233,.18);border-radius:2px;margin-right:4px;vertical-align:middle;"></span>Spindle 회전수 (기준 ± 50)</span>
                <span><span style="color:#ef4444;font-weight:700;">X</span> = 해당없음</span>
                ${ed ? `<span style="color:#b45309;font-weight:700;">✎ 수정 모드</span>
                <span>셀 클릭 → 직접 편집 &nbsp;|&nbsp; 행 끝 🗑 = 삭제</span>
                <button type="button" onclick="RobotPgStdModule.toggleMerge()"
                    style="border:1px solid var(--border-color);background:${_merge ? '#1e293b' : 'var(--bg-primary)'};color:${_merge ? '#fff' : 'var(--text-primary)'};
                           border-radius:999px;padding:2px 10px;font-size:.72rem;font-weight:700;cursor:pointer;"
                    title="합쳐진 칸 아래 빈 칸에 값을 넣으려면 셀 나누기로 바꾸세요">
                    ${_merge ? '셀 합치기 ON' : '셀 나누기 (빈 칸 편집)'}
                </button>` : ''}
                <span style="margin-left:auto;color:var(--accent-blue);font-weight:700;" id="rpsDirtyBadge"
                    style="display:${_dirty ? 'block' : 'none'};">
                    ${_dirty ? '● 저장되지 않은 변경사항' : ''}
                </span>
            </div>

            <!-- 테이블 래퍼 -->
            <div style="overflow-x:auto;border-radius:10px;border:${ed ? '2px solid #f59e0b' : '1px solid var(--border-color)'};background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.06);">
                ${_renderTable(nRobot)}
            </div>

            <!-- 개정이력 -->
            ${_renderHistory()}
        </div>`;
    }

    // ── 테이블 렌더 ──────────────────────────────────────────────────────
    // 엑셀 기준서처럼 로봇별로 블록을 나누고, 차종·품명 묶음은 굵은 가로선으로 구분한다.
    // 빈 칸은 '-' 대신 비워 두어(편집은 그대로 클릭) 실제 값만 눈에 띄게 한다.
    const RPS_CSS = `
        .rps-tbl { border-collapse:separate; border-spacing:0; width:100%; font-size:.78rem; background:#fff; }
        .rps-tbl th, .rps-tbl td { white-space:nowrap; vertical-align:middle; }
        .rps-tbl thead th { position:sticky; z-index:3; text-align:center; font-weight:700; }
        .rps-tbl thead tr.h1 th { top:0; background:#1e293b; color:#fff; padding:8px 6px; font-size:.82rem; letter-spacing:.03em; }
        .rps-tbl thead tr.h1 th small { font-size:.66rem; font-weight:600; color:#93c5fd; margin-left:6px; }
        .rps-tbl thead tr.h2 th { top:35px; background:#334155; color:#e2e8f0; padding:5px 6px; font-size:.68rem; line-height:1.25; }
        .rps-tbl thead tr.h2 th.sp { background:#0e7490; color:#fff; }
        .rps-tbl .rb { border-left:2px solid #94a3b8; }
        .rps-tbl thead .rb { border-left-color:#64748b; }
        .rps-tbl td { padding:5px 8px; border-bottom:1px solid #eef2f7; cursor:text; height:28px; text-align:center; }
        .rps-tbl td.pg { font-weight:700; color:#0f172a; }
        .rps-tbl td.ct { color:#334155; }
        .rps-tbl td.sp { text-align:center; font-weight:800; color:#0369a1; background:rgba(14,165,233,.10); font-variant-numeric:tabular-nums; }
        .rps-tbl td.x  { color:#ef4444 !important; font-weight:900; text-align:center; }
        .rps-tbl td.car, .rps-tbl td.part, .rps-tbl th.car, .rps-tbl th.part { position:sticky; z-index:2; }
        .rps-tbl td.car, .rps-tbl th.car { left:0; }
        .rps-tbl td.part, .rps-tbl th.part { left:84px; border-right:2px solid #94a3b8; }
        .rps-tbl thead th.car, .rps-tbl thead th.part { z-index:4; }
        .rps-tbl td.car { font-weight:800; color:#1e3a8a; background:#fff; }
        .rps-tbl td.part { font-weight:700; color:#334155; background:#fff; font-size:.74rem; }
        .rps-tbl tr.g-alt td.car, .rps-tbl tr.g-alt td.part { background:#f8fafc; }
        .rps-tbl tr.g-alt td:not(.car):not(.part):not(.sp) { background:rgba(148,163,184,.07); }
        .rps-tbl tr.g-head td { border-top:2px solid #64748b; }
        .rps-tbl tr.p-head td { border-top:1px solid #cbd5e1; }
        .rps-tbl tbody tr:hover td { background:#eef2ff !important; }
        .rps-tbl.ro td { cursor:default; }
        .rps-tbl td.del { text-align:center; padding:0 2px; cursor:default; }
        .rps-tbl td.del button { background:none; border:none; cursor:pointer; padding:2px 4px; color:#cbd5e1; border-radius:4px; }
        .rps-tbl tr:hover td.del button { color:#ef4444; }
        .rps-tbl tfoot td { background:#f1f5f9; border-top:2px solid #64748b; padding:7px 8px; text-align:center; font-weight:700; cursor:default; }
        .rps-tbl tfoot td.car { font-size:.72rem; color:#334155; }
        .rps-dir { display:inline-flex; align-items:center; gap:4px; padding:2px 10px; border-radius:999px; font-size:.74rem; }
        .rps-dir.cw  { background:#dbeafe; color:#1d4ed8; }
        .rps-dir.ccw { background:#fee2e2; color:#b91c1c; }
    `;

    function _renderTable(nRobot) {
        const isA = nRobot === 6;
        const rows = _rows();
        const robots = Array.from({length:nRobot}, (_, i) => 'r' + (i + 1));
        const nSub = isA ? 3 : 4;

        // 차종 그룹 번호 (car 값이 있는 행 = 그룹 시작) → 그룹마다 배경을 번갈아 준다
        let grp = -1;
        const grpNo = rows.map(r => (r.car ? ++grp : Math.max(grp, 0)));

        let th = `
        <style>${RPS_CSS}</style>
        <table class="rps-tbl${_editMode ? '' : ' ro'}" style="min-width:${isA ? 1700 : 1400}px;">
        <colgroup>
            <col style="width:84px;"><col style="width:110px;">
            ${robots.map(() => isA
                ? '<col style="width:118px;"><col style="width:104px;"><col style="width:58px;">'
                : '<col style="width:118px;"><col style="width:104px;"><col style="width:56px;"><col style="width:56px;">').join('')}
            <col style="width:30px;">
        </colgroup>
        <thead>
            <tr class="h1">
                <th rowspan="2" class="car">차종</th>
                <th rowspan="2" class="part">품명</th>
                ${robots.map((_, i) => `<th colspan="${nSub}" class="${i ? 'rb' : ''}">Robot ${i + 1}<small>± 50</small></th>`).join('')}
                <th rowspan="2" class="del"></th>
            </tr>
            <tr class="h2">
                ${robots.map((_, i) => `
                    <th class="${i ? 'rb' : ''}">동작 컨트롤</th>
                    <th>도료 컨트롤</th>
                    <th class="sp">Spindle<br>4-1</th>
                    ${isA ? '' : '<th class="sp">Driver<br>4-3</th>'}`).join('')}
            </tr>
        </thead>
        <tbody>`;

        // 셀 합치기 (엑셀 병합과 같게): 값이 있는 칸부터 다음 값이 나오기 전까지의 빈 칸을 한 칸으로 합친다.
        //  - 차종: 다음 차종까지 / 품명: 다음 품명(또는 차종)까지
        //  - 동작 컨트롤·Spindle·Driver: 같은 품명 묶음 안에서만 합친다 (도료 컨트롤은 합치지 않음)
        const blank = v => v == null || v === '';
        const carStart  = rows.map(r => !blank(r.car));
        const partStart = rows.map((r, i) => i === 0 || carStart[i] || !blank(r.part));
        const spanOf = (field, breaks) => {
            const span = new Array(rows.length).fill(1);
            if (!_merge) return span;
            let start = -1;
            rows.forEach((r, i) => {
                if (start < 0 || breaks[i] || !blank(r[field])) { start = i; return; }
                span[start]++; span[i] = 0;
            });
            return span;
        };
        const spans = { car: spanOf('car', carStart), part: spanOf('part', partStart) };
        robots.forEach(r => ['p', 's', 'd'].forEach(k => { spans[r + k] = spanOf(r + k, partStart); }));
        const cell = (row, idx, field, cls) => {
            const n = spans[field] ? spans[field][idx] : 1;
            return n === 0 ? '' : _editableTd(row, field, row[field], cls, n);
        };

        rows.forEach((row, idx) => {
            const cls = [grpNo[idx] % 2 ? 'g-alt' : '', row.car && idx ? 'g-head' : (!row.car && row.part ? 'p-head' : '')].filter(Boolean).join(' ');
            th += `<tr data-id="${row.id}" class="${cls}">`;
            th += cell(row, idx, 'car',  'car');
            th += cell(row, idx, 'part', 'part');
            robots.forEach((r, ri) => {
                th += cell(row, idx, r + 'p', 'pg' + (ri ? ' rb' : ''));
                th += cell(row, idx, r + 'c', 'ct');
                th += cell(row, idx, r + 's', 'sp');
                if (!isA) th += cell(row, idx, r + 'd', 'sp');
            });
            th += `<td class="del">${_editMode ? `
                <button title="행 삭제" onclick="RobotPgStdModule.deleteRow('${row.id}')">
                    <span class="material-symbols-outlined" style="font-size:15px;">delete</span>
                </button>` : ''}
            </td></tr>`;
        });
        th += '</tbody>';

        // 엑셀 하단 회전 방향
        //  A라인과 B라인은 정·역 기준이 다르다 (엑셀 기준서 그대로).
        //  A라인: 스핀들 드라이버 P04-1 셋팅값 — 홀수 로봇 정회전(+) ↺ 반시계 화살표, 짝수 로봇 역회전(−) ↻ 시계 화살표
        //  B라인: 스핀들 회전 시작 방향 — 로봇마다 Spindle 4-1 정회전(+) ↻ 시계 화살표, Driver 4-3 역회전(−) ↺ 반시계 화살표
        const dir = (fwd, icon, text) => `<span class="rps-dir ${fwd ? 'cw' : 'ccw'}"${text ? '' : ' style="padding:2px 5px;"'}><span class="material-symbols-outlined" style="font-size:16px;">${icon}</span>${text || (fwd ? '+' : '−')}</span>`;
        th += `<tfoot><tr>
            <td colspan="2" class="car">${isA ? '스핀들 드라이버<br>P04-1 셋팅값' : '스핀들 회전<br>시작 방향'}</td>
            ${robots.map((_, i) => isA
                ? `<td colspan="${nSub}" class="${i ? 'rb' : ''}">${i % 2 === 0 ? dir(true, 'rotate_left', '정회전 (+)') : dir(false, 'rotate_right', '역회전 (−)')}</td>`
                : `<td colspan="2" class="${i ? 'rb' : ''}" style="color:var(--text-muted);font-size:.7rem;">4-1 정회전 · 4-3 역회전</td>
                   <td title="Spindle 4-1 정회전">${dir(true, 'rotate_right')}</td>
                   <td title="Driver 4-3 역회전">${dir(false, 'rotate_left')}</td>`).join('')}
            <td class="del"></td>
        </tr></tfoot>`;
        th += '</table>';
        return th;
    }

    function _cellHtml(v) {
        return v === '' ? '' : _esc(v);
    }

    // 편집 가능 td
    function _editableTd(row, field, val, cls, rowspan) {
        const v = (val == null || val === '') ? '' : String(val);
        if (!_editMode) {
            return `<td class="${cls || ''}${v === 'X' ? ' x' : ''}"${rowspan > 1 ? ` rowspan="${rowspan}"` : ''}>${_cellHtml(v)}</td>`;
        }
        return `<td data-id="${row.id}" data-field="${field}" class="${cls || ''}${v === 'X' ? ' x' : ''}"${rowspan > 1 ? ` rowspan="${rowspan}"` : ''}
                    onclick="RobotPgStdModule.startEdit(this,'${row.id}','${field}')"
                    title="클릭하여 편집">${_cellHtml(v)}</td>`;
    }

    // ── 개정이력 ─────────────────────────────────────────────────────────
    function _renderHistory() {
        const hist = _data.history || [];
        return `
        <div class="card" style="margin-top:14px;padding:14px 18px;">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
                <div style="font-size:.75rem;font-weight:700;color:var(--text-muted);letter-spacing:.06em;text-transform:uppercase;">
                    개정 이력
                </div>
                ${_editMode ? `<button class="btn btn-secondary btn-sm" onclick="RobotPgStdModule.addHistory()">
                    <span class="material-symbols-outlined" style="font-size:14px;">add</span> 이력 추가
                </button>` : ''}
            </div>
            <table style="width:100%;border-collapse:collapse;font-size:.78rem;">
                <thead>
                    <tr style="background:#f1f5f9;">
                        <th style="padding:6px 10px;text-align:center;width:50px;border:1px solid var(--border-color);">No</th>
                        <th style="padding:6px 10px;text-align:center;width:130px;border:1px solid var(--border-color);">개정일</th>
                        <th style="padding:6px 10px;text-align:left;border:1px solid var(--border-color);">개정 내용</th>
                        <th style="padding:6px 10px;text-align:center;width:40px;border:1px solid var(--border-color);"></th>
                    </tr>
                </thead>
                <tbody>
                ${hist.length ? hist.map((h, i) => `
                    <tr>
                        <td style="padding:5px 10px;text-align:center;border:1px solid var(--border-color);">${_esc(h.no)}</td>
                        <td style="padding:5px 10px;text-align:center;border:1px solid var(--border-color);font-family:monospace;">${_esc(h.date)}</td>
                        <td style="padding:5px 10px;border:1px solid var(--border-color);">${_esc(h.content)}</td>
                        <td style="padding:5px 10px;text-align:center;border:1px solid var(--border-color);">
                            ${_editMode ? `<button onclick="RobotPgStdModule.deleteHistory(${i})"
                                style="background:none;border:none;cursor:pointer;color:#ef4444;">
                                <span class="material-symbols-outlined" style="font-size:14px;">delete</span>
                            </button>` : ''}
                        </td>
                    </tr>`).join('')
                : '<tr><td colspan="4" style="padding:10px;text-align:center;color:var(--text-muted);border:1px solid var(--border-color);">이력이 없습니다.</td></tr>'}
                </tbody>
            </table>
        </div>`;
    }

    // ── 인라인 편집 ──────────────────────────────────────────────────────
    function startEdit(tdEl, rowId, field) {
        if (!_editMode) return;
        // 이미 input이 있으면 무시
        if (tdEl.querySelector('input')) return;

        const rows = _rows();
        const row  = rows.find(r => r.id === rowId);
        if (!row) return;

        const curVal = row[field] == null ? '' : String(row[field]);
        const isNum  = ['r1s','r1d','r2s','r2d','r3s','r3d','r4s','r4d','r5s','r5d','r6s','r6d'].includes(field);

        tdEl.innerHTML = `<input type="${isNum ? 'number' : 'text'}" value="${_esc(curVal)}"
            style="width:100%;border:none;outline:none;background:#fffbeb;font-size:.78rem;
                   padding:2px 4px;text-align:center;font-weight:${isNum ? '700' : '400'};
                   color:${isNum ? '#0891b2' : 'inherit'};box-shadow:0 0 0 2px #7c3aed inset;"
            onblur="RobotPgStdModule.commitEdit(this,'${rowId}','${field}')"
            onkeydown="if(event.key==='Enter'||event.key==='Tab'){event.preventDefault();this.blur();}"
            onkeyup="if(event.key==='Escape'){RobotPgStdModule.cancelEdit(this,'${rowId}','${field}');}" />`;
        tdEl.querySelector('input').focus();
        tdEl.querySelector('input').select();
    }

    function commitEdit(inputEl, rowId, field) {
        const rows = _rows();
        const row  = rows.find(r => r.id === rowId);
        if (!row) return;

        const isNum = ['r1s','r1d','r2s','r2d','r3s','r3d','r4s','r4d','r5s','r5d','r6s','r6d'].includes(field);
        const raw   = inputEl.value.trim();
        const val   = raw === '' ? '' : (isNum ? (isNaN(Number(raw)) ? raw : Number(raw)) : raw);

        row[field] = val;
        _dirty = true;

        // 셀 다시 그리기
        const tdEl = inputEl.parentElement;
        const v = (val == null || val === '') ? '' : String(val);
        tdEl.innerHTML = _cellHtml(v);
        tdEl.classList.toggle('x', v === 'X');

        // 저장 버튼 하이라이트
        const btn = document.getElementById('rpsSaveBtn');
        if (btn) btn.style.opacity = '1';
        const badge = document.getElementById('rpsDirtyBadge');
        if (badge) badge.textContent = '● 저장되지 않은 변경사항';

        _save(); // 자동저장
    }

    function cancelEdit(inputEl, rowId, field) {
        const rows = _rows();
        const row  = rows.find(r => r.id === rowId);
        const tdEl = inputEl.parentElement;
        const v    = row ? (row[field] == null ? '' : String(row[field])) : '';
        tdEl.innerHTML = _cellHtml(v);
    }

    // ── 행 추가 / 삭제 ───────────────────────────────────────────────────
    function addRow() {
        const rows = _rows();
        const isA  = _line === 'A';
        let newRow;
        if (isA) {
            newRow = _r(_uid('a'),'','',  '','','',  '','','',  '','','',  '','','',  '','','',  '','','');
        } else {
            newRow = _rb(_uid('b'),'','',  '','','','',  '','','','',  '','','','',  '','','','');
        }
        rows.push(newRow);
        _dirty = true;
        _save();
        _renderAll();
        // 스크롤 맨 아래
        setTimeout(() => {
            const wrap = _container.querySelector('[style*="overflow-x"]');
            if (wrap) wrap.scrollTop = wrap.scrollHeight;
        }, 50);
    }

    function deleteRow(id) {
        if (!confirm('이 행을 삭제하시겠습니까?')) return;
        const lineData = _line === 'A' ? _data.lineA : _data.lineB;
        lineData.rows = lineData.rows.filter(r => r.id !== id);
        _dirty = true;
        _save();
        _renderAll();
    }

    // ── 탭 전환 ──────────────────────────────────────────────────────────
    // ── 문서 머리글 (엑셀 작업 기준서 상단 / 다른 기준서 인쇄양식과 같은 칸 구성) ──
    // editable=true: 화면용(점선 입력칸·결재 이름 선택), false: 인쇄용 글자
    // withLogo=true: 화면에서만 엑셀처럼 왼쪽에 회사 로고 (인쇄는 회사 인쇄 틀 하단 로고 사용)
    function _docHeaderHtml(editable, withLogo = editable) {
        const L = _line;
        const doc = {
            docNo: _data['docNo' + L], est: _data['est' + L], rev: _data['rev' + L],
            title: _data['title' + L], subtitle: _data['desc' + L]
        };
        const sign = _data['sign' + L] || {};
        const cell = 'border:1px solid #111;padding:4px 8px;text-align:center;vertical-align:middle;';
        const field = (key, style) => editable
            ? `<input type="text" value="${_esc(doc[key])}" onchange="RobotPgStdModule.setDocField('${key}',this.value)"
                   style="width:100%;border:1px dashed #93c5fd;background:#f8fbff;border-radius:4px;padding:3px 6px;text-align:center;font:inherit;${style || ''}">`
            : _esc(doc[key]);
        const logo = new URL('assets/print-design/kc-logo.png', document.baseURI).href;
        return `<table style="width:100%;border-collapse:collapse;table-layout:fixed;background:#fff;color:#111;">
            <colgroup>${withLogo ? '<col style="width:9%">' : ''}<col style="width:8%"><col style="width:11%"><col><col style="width:3.5%"><col style="width:7%"><col style="width:7%"><col style="width:7%"></colgroup>
            <tr style="height:44px;">
                ${withLogo ? `<td rowspan="2" style="${cell}padding:6px;"><img src="${logo}" alt="KC 케미칼" style="max-width:100%;max-height:70px;object-fit:contain;"></td>` : ''}
                <td style="${cell}font-weight:800;">문서번호</td>
                <td style="${cell}font-weight:800;">${field('docNo')}</td>
                <td style="${cell}font-weight:900;font-size:1.7rem;letter-spacing:.08em;">${field('title', 'font-size:1.4rem;font-weight:900;')}</td>
                <td rowspan="2" style="${cell}font-weight:700;font-size:.8rem;line-height:1.6;padding:2px;">결<br>재</td>
                <td style="${cell}font-weight:700;font-size:.82rem;">작 성</td>
                <td style="${cell}font-weight:700;font-size:.82rem;">검 토</td>
                <td style="${cell}font-weight:700;font-size:.82rem;">승 인</td>
            </tr>
            <tr style="height:64px;">
                <td style="${cell}font-weight:800;line-height:1.9;padding:0;">제정일<div style="border-top:1px solid #111;">개정일</div></td>
                <td style="${cell}font-weight:800;padding:0;"><div style="padding:3px 6px;">${field('est')}</div><div style="border-top:1px solid #111;padding:3px 6px;">${field('rev')}</div></td>
                <td style="${cell}font-weight:800;font-size:1.15rem;">${field('subtitle', 'font-size:1.05rem;font-weight:800;')}</td>
                ${['writer', 'reviewer', 'approver'].map(role => `<td style="${cell}padding:2px;" ${editable ? `id="rpsSign_${role}"` : ''}>
                    ${editable ? `<input type="text" list="rpsSignUserList" value="${_esc(sign[role])}" placeholder="이름 선택" onchange="RobotPgStdModule.setSign('${role}',this.value)"
                        style="width:100%;border:1px dashed #93c5fd;background:#f8fbff;border-radius:4px;padding:2px 4px;text-align:center;font-size:.78rem;margin-bottom:2px;">` : ''}
                    <div class="rps-seal" style="min-height:${editable ? 40 : 52}px;display:flex;flex-direction:column;align-items:center;justify-content:center;">${_signInner(sign[role])}</div>
                </td>`).join('')}
            </tr>
        </table>${editable && typeof ApprovalUtils !== 'undefined' && ApprovalUtils.userDatalistHtml ? ApprovalUtils.userDatalistHtml('rpsSignUserList') : ''}`;
    }

    // 결재칸: 사용자 이름을 고르면 사용자 마스터에 등록된 서명(날인) 이미지가 나온다 (다른 기준서와 같은 방식)
    function _signInner(name) {
        const n = String(name || '').trim();
        if (!n) return '';
        const seal = (typeof ApprovalUtils !== 'undefined' && ApprovalUtils.resolveSeal) ? ApprovalUtils.resolveSeal(n, '') : '';
        return seal
            ? `<img src="${_esc(seal)}" alt="${_esc(n)}" style="max-width:90%;max-height:46px;object-fit:contain;display:block;margin:0 auto;"><div style="font-size:.66rem;color:#475569;">${_esc(n)}</div>`
            : `<div style="font-weight:800;">${_esc(n)}</div>`;
    }

    const DOC_FIELD_KEYS = { docNo: 'docNo', est: 'est', rev: 'rev', title: 'title', subtitle: 'desc' };
    function setDocField(key, value) {
        const base = DOC_FIELD_KEYS[key];
        if (!base) return;
        _data[base + _line] = String(value || '').trim();
        _save();
    }

    function setSign(role, value) {
        if (!['writer', 'reviewer', 'approver'].includes(role)) return;
        const raw = String(value || '').trim();
        let name = raw;
        if (raw && typeof ApprovalUtils !== 'undefined' && ApprovalUtils.findUserByName) {
            const u = ApprovalUtils.findUserByName(raw);
            if (u) name = String(u.displayName || u.name || u.username || raw);
            else if (typeof UIUtils !== 'undefined') UIUtils.toast(`'${raw}' 사용자를 찾을 수 없습니다. 목록에서 선택하세요.`, 'warning');
        }
        const key = 'sign' + _line;
        _data[key] = { ...(_data[key] || {}), [role]: name };
        const box = document.getElementById('rpsSign_' + role);
        if (box) {
            const inp = box.querySelector('input');
            if (inp) inp.value = name;
            const seal = box.querySelector('.rps-seal');
            if (seal) seal.innerHTML = _signInner(name);
        }
        _save();
    }

    // ── 인쇄: 다른 기준서(색차/광택·도막두께)와 같은 양식 ──
    // A3 가로, 위 문서 머리글 + 아래 표가 남은 높이를 채우고, 회사 인쇄 틀(테두리·하단 로고)을 씌운다.
    function printDoc() {
        const win = window.open('', '_blank');
        if (!win) { alert('팝업이 차단되었습니다. 팝업을 허용해 주세요.'); return; }
        _writeDocWindow(win, _line);
        win.focus();
        setTimeout(() => {
            try {
                if (typeof PrintDesign !== 'undefined' && PrintDesign.print) PrintDesign.print(win); else win.print();
            } catch (e) { /* 사용자가 직접 인쇄 */ }
        }, 700);
    }

    // 다른 화면(공정 조건 C/S)에서 해당 라인 기준서를 새 창으로 보기만 한다.
    async function openViewer(line) {
        if (typeof Storage.isStoreReady === 'function' && !Storage.isStoreReady(STORE)) {
            UIUtils.toast('로봇 프로그램 기준서를 불러오는 중입니다. 잠시 후 다시 눌러주세요.', 'warning');
            return;
        }
        // 팝업 차단을 피하려면 await 전에 창을 열어야 한다.
        const win = window.open('', '_blank', 'width=1500,height=1000');
        if (!win) { UIUtils.toast('팝업이 차단되었습니다. 팝업을 허용해 주세요.', 'warning'); return; }
        if (!_data) await _load();
        _writeDocWindow(win, line === 'B' ? 'B' : 'A');
        win.focus();
    }

    function _writeDocWindow(win, line) {
        const prev = { line: _line, edit: _editMode, merge: _merge };
        _line = line; _editMode = false; _merge = true;
        const table = _renderTable(line === 'A' ? 6 : 4);
        const head = _docHeaderHtml(false);
        const title = `${_esc(_data['title' + line])} - ${_esc(_data['desc' + line])}`;
        _line = prev.line; _editMode = prev.edit; _merge = prev.merge;
        win.document.open();
        win.document.write(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${title}</title>
            <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined" rel="stylesheet">
            <style>
                @page { size: A3 landscape; margin: 8mm; }
                * { box-sizing:border-box; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
                html,body { margin:0; padding:0; background:#fff; }
                body { font-family:'Malgun Gothic','Inter',sans-serif; color:#111; padding:2.2vh 1.6vw 7.5vh; height:100vh; display:flex; flex-direction:column; }
                .rps-head { margin-bottom:2.2vh; font-size:1.05vw; }
                .rps-wrap { flex:1; min-height:0; }
                .rps-tbl { min-width:0 !important; width:100% !important; height:100%; font-size:.66vw !important; border:1px solid #475569; }
                .rps-tbl th, .rps-tbl td { position:static !important; padding:.15vh .3vw !important; height:auto !important; }
                .rps-tbl thead tr.h1 th { font-size:.78vw; }
                .rps-tbl thead tr.h2 th { font-size:.58vw; }
                .rps-tbl td { border-bottom:1px solid #cbd5e1 !important; }
                .rps-tbl .del, .rps-tbl colgroup col:last-child { display:none; }
                .rps-tbl tbody tr:hover td { background:inherit !important; }
                .rps-dir { font-size:.62vw !important; padding:.1vw .5vw !important; }
                .rps-dir .material-symbols-outlined { font-size:.9vw !important; }
                .rps-tbl tr { break-inside:avoid; page-break-inside:avoid; }
                .rps-note { margin-top:.8vh; font-size:.8vw; color:#475569; }
            </style></head><body>
            <div class="rps-head">${head}</div>
            <div class="rps-wrap">${table}</div>
            <div class="rps-note">Spindle·Driver 회전수 기준 ± 50 · X = 해당없음 · 출력일 ${new Date().toISOString().slice(0, 10)}</div>
            </body></html>`);
        win.document.close();
    }

    function toggleMerge() {
        _merge = !_merge;
        _renderAll();
    }

    // 프로그램 수정 모드: 켜야 셀·머리글·개정이력을 고칠 수 있다. 끌 때는 셀 합치기를 되돌리고 저장한다.
    async function toggleEditMode() {
        // 편집 중인 입력칸이 있으면 먼저 반영(blur → commitEdit / onchange)
        const active = document.activeElement;
        if (active && _container && _container.contains(active)) active.blur();
        _editMode = !_editMode;
        if (!_editMode) {
            _merge = true;
            if (_dirty) { await _save(); UIUtils.toast('수정 내용이 저장되었습니다.', 'success'); }
        }
        _renderAll();
    }

    function setLine(line) {
        if (_dirty) { _save(); }
        _line = line;
        _renderAll();
    }

    // ── 문서정보 편집 ────────────────────────────────────────────────────
    function editDocInfo() {
        const isA   = _line === 'A';
        const docNo = isA ? _data.docNoA : _data.docNoB;
        const rev   = isA ? _data.revA   : _data.revB;
        const desc  = isA ? _data.descA  : _data.descB;

        UIUtils.openModal({
            title: '문서 정보 수정',
            body: `
            <div class="form-group">
                <label class="form-label">문서번호</label>
                <input class="form-input" id="rpiDocNo" value="${_esc(docNo)}" placeholder="예: KC-P-작업-A" />
            </div>
            <div class="form-group">
                <label class="form-label">개정일</label>
                <input class="form-input" id="rpiRev" value="${_esc(rev)}" placeholder="예: 2025.03.05" />
            </div>
            <div class="form-group">
                <label class="form-label">설명</label>
                <input class="form-input" id="rpiDesc" value="${_esc(desc)}" placeholder="문서 설명" />
            </div>`,
            buttons: [
                { label:'저장', class:'btn-primary', onClick: () => {
                    const dn = document.getElementById('rpiDocNo').value.trim();
                    const rv = document.getElementById('rpiRev').value.trim();
                    const ds = document.getElementById('rpiDesc').value.trim();
                    if (isA) { _data.docNoA = dn; _data.revA = rv; _data.descA = ds; }
                    else     { _data.docNoB = dn; _data.revB = rv; _data.descB = ds; }
                    _dirty = true;
                    _save();
                    _renderAll();
                    UIUtils.closeModal();
                }},
                { label:'취소', class:'btn-secondary', onClick: () => UIUtils.closeModal() }
            ]
        });
    }

    // ── 개정이력 추가 / 삭제 ─────────────────────────────────────────────
    function addHistory() {
        UIUtils.openModal({
            title: '개정이력 추가',
            body: `
            <div class="form-group">
                <label class="form-label">No</label>
                <input class="form-input" id="rhNo" value="${(_data.history||[]).length + 1}" />
            </div>
            <div class="form-group">
                <label class="form-label">개정일</label>
                <input class="form-input" id="rhDate" value="${UIUtils.today()}" placeholder="예: 2025.03.05" />
            </div>
            <div class="form-group">
                <label class="form-label">개정 내용</label>
                <input class="form-input" id="rhContent" placeholder="변경 내용 입력" />
            </div>`,
            buttons: [
                { label:'추가', class:'btn-primary', onClick: () => {
                    if (!_data.history) _data.history = [];
                    _data.history.push({
                        no:      document.getElementById('rhNo').value.trim(),
                        date:    document.getElementById('rhDate').value.trim(),
                        content: document.getElementById('rhContent').value.trim()
                    });
                    _dirty = true;
                    _save();
                    _renderAll();
                    UIUtils.closeModal();
                }},
                { label:'취소', class:'btn-secondary', onClick: () => UIUtils.closeModal() }
            ]
        });
    }

    function deleteHistory(idx) {
        if (!confirm('이 이력을 삭제하시겠습니까?')) return;
        _data.history.splice(idx, 1);
        _dirty = true;
        _save();
        _renderAll();
    }

    // ── 수동 저장 ────────────────────────────────────────────────────────
    async function saveNow() {
        await _save();
        UIUtils.toast('저장되었습니다.', 'success');
        _renderAll();
    }

    // ── Public API ───────────────────────────────────────────────────────
    return {
        init,
        render,
        getLineRows,
        setLine,
        toggleMerge,
        toggleEditMode,
        printDoc,
        openViewer,
        setDocField,
        setSign,
        addRow,
        deleteRow,
        startEdit,
        commitEdit,
        cancelEdit,
        editDocInfo,
        addHistory,
        deleteHistory,
        saveNow
    };
})();
