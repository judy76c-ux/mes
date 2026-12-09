// 야스카와 JBI 비교 엔진(js/jbi-diff.js) 회귀 검사. 실패하면 종료 코드 1.
// 실행: node scripts/verify-jbi-diff.js
const fs = require('fs');
const path = require('path');
const JbiDiff = require('../js/jbi-diff.js');

const BASE = fs.readFileSync(path.join(__dirname, 'fixtures/jbi/CHROME-COLOR.JBI'), 'utf8');
let failed = 0;
function check(name, cond, info) {
    console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && info !== undefined ? '\n     ' + JSON.stringify(info) : ''}`);
    if (!cond) failed++;
}
const lines = t => t.replace(/\r\n?/g, '\n').split('\n');
const join = ls => ls.join('\r\n');
const edit = (text, fn) => join(fn(lines(text)));
const replaceLine = (text, from, to) => edit(text, ls => {
    const i = ls.findIndex(l => l === from);
    if (i < 0) throw new Error('line not found: ' + from);
    ls[i] = to; return ls;
});
const cats = r => r.changes.flatMap(c => c.categories);

// 교시점을 하나 끼워 넣고 뒤 번호를 모두 한 칸씩 민다 (컨트롤러에서 점 추가하면 생기는 일)
function insertPoint(text, afterIdx, values, instAfter, newInst) {
    const pad = n => 'C' + String(n).padStart(5, '0');
    const shift = s => s.replace(/\bC(\d{5})\b/g, (m, n) => Number(n) > afterIdx ? pad(Number(n) + 1) : m);
    return edit(text, ls => {
        const out = [];
        let inPos = false;
        ls.forEach(l => {
            if (l === '//POS') inPos = true;
            if (l === '//INST') inPos = false;
            if (/^\/\/\/NPOS/.test(l)) { out.push(l.replace(/NPOS (\d+)/, (m, n) => 'NPOS ' + (Number(n) + 1))); return; }
            const shifted = shift(l);
            out.push(shifted);
            if (inPos && l.startsWith(pad(afterIdx) + '=')) out.push(pad(afterIdx + 1) + '=' + values.join(','));
            if (!inPos && l === instAfter) out.push(newInst);
        });
        return out;
    });
}

// 1. 해석
const job = JbiDiff.parse(BASE);
check('잡 이름', job.name === 'CHROME-COLOR', job.name);
check('교시점 20개', job.pointOrder.length === 20, job.pointOrder.length);
check('C00004 좌표', job.points.C00004.values.join(',') === '-53139,4843,-46244,-2532,-32856,19270');
check('PULSE 형식', job.points.C00000.postype === 'PULSE');
check('명령 수(NOP~END, 라벨 포함)', job.instructions.length === 47, job.instructions.length);
check('메모 분리', job.instructions.find(i => i.raw.includes('C00004')).remark === 'P1');
check('JBI 판정', JbiDiff.isJbi(BASE) && !JbiDiff.isJbi('hello'));

// 2. 동일 / 저장 시각만 다름
let r = JbiDiff.diff(BASE, BASE);
check('같은 파일 → 변경 없음', r.identical && r.summaryText === '변경 없음');
const redated = replaceLine(BASE, '///DATE 2024/07/02 15:25', '///DATE 2026/12/09 08:00');
r = JbiDiff.diff(BASE, redated);
check('저장 시각만 다름 → 변경 없음', r.identical, r.changes);
check('저장 시각만 다름 → 해시 같음', JbiDiff.contentHash(BASE) === JbiDiff.contentHash(redated));
check('줄바꿈(LF/CRLF) 차이 → 해시 같음', JbiDiff.contentHash(BASE) === JbiDiff.contentHash(BASE.replace(/\r\n/g, '\n')));
check('내용 다르면 해시 다름', JbiDiff.contentHash(BASE) !== JbiDiff.contentHash(BASE.replace('V=200.0', 'V=210.0')));

// 3. 교시점 한 축 이동
r = JbiDiff.diff(BASE, replaceLine(BASE, 'C00008=-36974,12461,-45937,-1916,-29847,13556', 'C00008=-36500,12461,-45937,-1916,-29847,13556'));
const pd = r.changes[0]?.details[0];
check('교시점 이동 1건', r.changes.length === 1 && cats(r).join() === 'point', r.changes);
check('교시점 축·변화량', pd && pd.pointB === 'C00008' && pd.axes.length === 1 && pd.axes[0].axis === 'S' && pd.axes[0].delta === 474, pd);
check('교시점 위치(라벨)', r.changes[0]?.label === '*WORK');
check('요약 문장', r.summaryText === '교시점 1개 이동', r.summaryText);
console.log('     예:', JbiDiff.describe(r.changes[0])[0]);

// 허용오차
r = JbiDiff.diff(BASE, replaceLine(BASE, 'C00008=-36974,12461,-45937,-1916,-29847,13556', 'C00008=-36972,12461,-45937,-1916,-29847,13556'), { pulseTol: 5 });
check('허용오차 안 이동 → 변경 없음', r.identical, r.changes);

// 4. 속도
r = JbiDiff.diff(BASE, replaceLine(BASE, 'MOVL C00010 V=300.0', 'MOVL C00010 V=350.0'));
check('속도 변경 1건', r.changes.length === 1 && cats(r).join() === 'speed', r.changes);
check('속도 값', r.changes[0]?.details[0].from === '300.0' && r.changes[0]?.details[0].to === '350.0');

// 5. 조건번호 출력
r = JbiDiff.diff(BASE, replaceLine(BASE, 'DOUT OGH#(1) 2', 'DOUT OGH#(1) 3'));
check('조건번호 변경 → 출력·조건', r.changes.length === 1 && cats(r).join() === 'output' && r.changes[0].details[0].key === 'OGH#(1)', r.changes);

// 6. 타이머
r = JbiDiff.diff(BASE, replaceLine(BASE, 'TIMER T=0.500', 'TIMER T=0.800'));
check('타이머 변경', r.changes.length === 1 && cats(r).join() === 'timer', r.changes);

// 7. 흐름 명령 삭제
r = JbiDiff.diff(BASE, edit(BASE, ls => ls.filter(l => l !== 'JUMP *CLEAN IF IN#(7)=ON')));
check('JUMP 삭제 1건', r.changes.length === 1 && r.changes[0].kind === 'removed' && cats(r).join() === 'flow', r.changes);

// 8. 건 ON 위치 이동 (DOUT 줄을 한 칸 아래로)
r = JbiDiff.diff(BASE, edit(BASE, ls => {
    const i = ls.indexOf('DOUT OT#(6) OFF', ls.indexOf('*WORK'));
    [ls[i - 1], ls[i]] = [ls[i], ls[i - 1]];
    return ls;
}));
check('건 OFF 위치 이동 → 삭제1·추가1(출력)', r.summary.added === 1 && r.summary.removed === 1 && cats(r).every(c => c === 'output'), r.changes.map(c => c.kind + ':' + c.aText + c.bText));

// 9. 교시점 추가(뒤 번호 밀림) → 추가 1건만, 나머지 좌표 변경으로 잡히지 않아야 함
const inserted = insertPoint(BASE, 11, [40000, 0, -48000, -350, -33000, -16000], 'MOVL C00011 V=400.0', 'MOVL C00012 V=400.0');
r = JbiDiff.diff(BASE, inserted);
check('점 추가 → 이동 명령 추가 1건만', r.changes.length === 1 && r.changes[0].kind === 'added' && cats(r).join() === 'motion', r.changes.map(c => c.kind + ':' + (c.bText || c.aText)));
check('점 추가 → 머리말 변경 없음(NPOS 제외)', !cats(r).includes('header'));
// 점 추가 + 근처 다른 점 이동이 함께 있어도 짝이 밀리지 않아야 함
const insMoved = replaceLine(inserted, 'C00015=39158,-2850,-47374,-359,-35486,-15617', 'C00015=39158,-2850,-47000,-359,-35486,-15617');
r = JbiDiff.diff(BASE, insMoved);
const mv = r.changes.find(c => c.kind === 'changed');
check('점 추가 + 이동 → 추가1·변경1', r.summary.added === 1 && r.summary.changed === 1 && r.summary.removed === 0, r.changes.map(c => c.kind + ':' + (c.bText || c.aText)));
check('밀린 번호 짝(C00014→C00015)', mv && mv.details[0].pointA === 'C00014' && mv.details[0].pointB === 'C00015' && mv.details[0].axes[0].axis === 'U', mv && mv.details);

// 10. 점 삭제
r = JbiDiff.diff(inserted, BASE);
check('점 삭제 → 삭제 1건', r.changes.length === 1 && r.changes[0].kind === 'removed', r.changes.map(c => c.kind));

// 11. 머리말(TOOL)
r = JbiDiff.diff(BASE, replaceLine(BASE, '///TOOL 0', '///TOOL 1'));
check('TOOL 변경 → 교시점 메타 변경', cats(r).includes('point') && r.changes.every(c => c.details.every(d => d.meta?.some(x => x.key === 'tool'))), r.summaryText);

// 12. 원문 비교 행
r = JbiDiff.diff(BASE, replaceLine(BASE, 'MOVL C00010 V=300.0', 'MOVL C00010 V=350.0'));
check('원문 행: 변경 1, 나머지 같음', r.rows.filter(x => x.type === 'changed').length === 1 && r.rows.filter(x => x.type === 'same').length === job.instructions.length - 1);

// 13. 직교 좌표(RECTAN) 형식
const rect = `/JOB\r\n//NAME RECT-T\r\n//POS\r\n///NPOS 2,0,0,0,0,0\r\n///TOOL 1\r\n///POSTYPE ROBOT\r\n///RECTAN\r\n///RCONF 0,0,0,0,0,0,0,0\r\nC00000=100.000,200.000,300.000,180.00,0.00,0.00\r\nC00001=110.000,200.000,300.000,180.00,0.00,0.00\r\n//INST\r\n///DATE 2026/12/01 10:00\r\n///ATTR SC,RW\r\n///GROUP1 RB1\r\nNOP\r\nMOVJ C00000 VJ=50.00\r\nMOVL C00001 V=100.0 PL=1\r\nEND\r\n`;
r = JbiDiff.diff(rect, rect.replace('C00001=110.000', 'C00001=110.500'));
check('RECTAN 좌표 X 0.5mm', r.changes.length === 1 && r.changes[0].details[0].axes[0].axis === 'X' && Math.abs(r.changes[0].details[0].axes[0].delta - 0.5) < 1e-9 && r.changes[0].details[0].unit === 'mm', r.changes);
r = JbiDiff.diff(rect, rect.replace('VJ=50.00', 'VJ=60.00').replace('PL=1', 'PL=3'));
check('VJ=속도, PL=이동 명령', cats(r).sort().join() === 'motion,speed', cats(r));

// 14. 인코딩
const euckr = Uint8Array.from([0x27, 0xB0, 0xA1]); // '가 (EUC-KR)
const dec = JbiDiff.decodeBytes(euckr);
check('EUC-KR 해석', dec.encoding === 'euc-kr' && dec.text === "'가", dec);
check('UTF-8 해석', JbiDiff.decodeBytes(Buffer.from("'가", 'utf8')).encoding === 'utf-8');

// 15. 큰 파일 성능 (명령 3000줄, 가운데 한 점 이동)
const big = (() => {
    const pos = [], inst = [];
    for (let i = 0; i < 3000; i++) {
        pos.push(`C${String(i).padStart(5, '0')}=${i * 10},${-i},${i % 97},0,${-i * 3},${i % 13}`);
        inst.push(`MOVL C${String(i).padStart(5, '0')} V=${i % 2 ? 300 : 400}.0`);
    }
    return ['/JOB', '//NAME BIG', '//POS', '///NPOS 3000,0,0,0,0,0', '///TOOL 0', '///POSTYPE PULSE', '///PULSE', ...pos, '//INST', '///DATE 2026/12/01 10:00', 'NOP', ...inst, 'END'].join('\r\n');
})();
let t0 = Date.now();
r = JbiDiff.diff(big, big.replace('C01500=15000,', 'C01500=15100,').replace('C00100=1000,', 'C00100=990,'));
const ms = Date.now() - t0;
check(`큰 파일(3000줄) 두 점 이동: ${ms}ms`, r.summary.pointsMoved === 2 && r.changes.length === 2 && ms < 5000, r.summaryText);

console.log(failed ? `\n${failed}건 실패` : '\n모두 통과');
process.exit(failed ? 1 : 0);
