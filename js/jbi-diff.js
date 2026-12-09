/**
 * 야스카와 로봇 프로그램(JBI) 해석 + 변경점 비교 엔진
 *
 * - parse(text)            : JBI 텍스트 → { name, header, points, instructions }
 * - diff(textA, textB, opt): 기준(A) 대비 새 판(B)의 변경점 목록과 요약
 * - contentHash(text)      : 저장 시각(///DATE)을 뺀 내용 해시. 같은 파일 재업로드 판정용
 * - decodeBytes(buffer)    : 파일 바이트 → 텍스트 (UTF-8 → EUC-KR → Shift_JIS 순으로 시도)
 *
 * 교시점 번호(C00004 등)는 점을 넣거나 빼면 뒤로 밀린다. 그래서 번호끼리 비교하지 않고
 * 명령 순서를 비용 기반으로 정렬(편집 거리)해 짝을 맞춘 뒤, 짝지어진 명령의 좌표·값을 비교한다.
 * 브라우저(전역 JbiDiff)와 Node(require) 양쪽에서 쓴다. 검증: node scripts/verify-jbi-diff.js
 */
var JbiDiff = (function () {
    'use strict';

    const MOTION_OPS = new Set(['MOVJ', 'MOVL', 'MOVC', 'MOVS', 'IMOV', 'SMOVJ', 'SMOVL', 'SMOVC', 'REFP', 'SPEED']);
    const SPEED_KEYS = new Set(['V', 'VJ', 'VR', 'VE', 'VS']);
    const OUTPUT_OPS = new Set(['DOUT', 'AOUT', 'PULSE', 'ARCON', 'ARCOF', 'TOOLON', 'TOOLOF', 'SPYON', 'SPYOF', 'ANTOUT']);
    const TIMER_OPS = new Set(['TIMER', 'WAIT']);
    const FLOW_OPS = new Set(['LABEL', 'JUMP', 'CALL', 'RET', 'PAUSE', 'NOP', 'END', 'IF', 'ENDIF', 'ELSE', 'ELSEIF', 'WHILE', 'ENDWHILE', 'SWITCH', 'CASE', 'DEFAULT', 'ENDSWITCH', 'FOR', 'NEXT']);

    const CATEGORY_LABELS = {
        point: '교시점',
        speed: '속도',
        motion: '이동 명령',
        output: '출력·조건',
        timer: '타이머·대기',
        flow: '흐름',
        comment: '주석',
        other: '기타 명령',
        header: '머리말'
    };
    const CATEGORY_ORDER = ['header', 'point', 'speed', 'motion', 'output', 'timer', 'flow', 'other', 'comment'];

    // ── 해석 ───────────────────────────────────────────────
    function _num(v) {
        return /^[-+]?\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : null;
    }

    function _splitRemark(line) {
        // 명령 뒤 '//메모' 는 비교에서 따로 다룬다 (따옴표 안은 제외)
        let inQuote = false;
        for (let i = 0; i < line.length - 1; i++) {
            const ch = line[i];
            if (ch === '"') inQuote = !inQuote;
            if (!inQuote && ch === '/' && line[i + 1] === '/') {
                return [line.slice(0, i).trimEnd(), line.slice(i + 2).trim()];
            }
        }
        return [line.trimEnd(), ''];
    }

    function _parseInstruction(raw, lineNo, label) {
        const trimmed = raw.trim();
        if (trimmed.startsWith("'")) {
            return { lineNo, raw, op: "'", label, shape: "'", refs: [], vals: [{ key: '주석', value: trimmed.slice(1) }], remark: '' };
        }
        const [body, remark] = _splitRemark(trimmed);
        if (body.startsWith('*')) {
            return { lineNo, raw, op: 'LABEL', label: body, shape: body, refs: [], vals: [], remark };
        }
        const tokens = body.split(/\s+/).filter(Boolean);
        const op = (tokens[0] || '').toUpperCase();
        const shape = [op];
        const refs = [];
        const vals = [];
        let lastWord = op;
        for (let i = 1; i < tokens.length; i++) {
            const t = tokens[i];
            let m;
            if ((m = t.match(/^(C|BC|EC)\d+$/i))) {
                shape.push('@' + m[1].toUpperCase());
                refs.push(t.toUpperCase());
            } else if ((m = t.match(/^([^=]+)=(.+)$/))) {
                shape.push(m[1] + '=');
                vals.push({ key: m[1], value: m[2] });
            } else if (_num(t) !== null || /^(ON|OFF)$/i.test(t)) {
                shape.push('#');
                vals.push({ key: lastWord, value: t });
            } else {
                shape.push(t);
                lastWord = t;
            }
        }
        return { lineNo, raw, op, label, shape: shape.join(' '), refs, vals, remark };
    }

    function parse(text) {
        const lines = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
        const job = { name: '', header: {}, points: {}, pointOrder: [], instructions: [] };
        let section = 'head';
        let ctx = { postype: '', tool: '', user: '', rconf: '' };
        let label = '';
        lines.forEach((line, idx) => {
            const lineNo = idx + 1;
            const t = line.trim();
            if (!t) return;
            if (t === '//POS') { section = 'pos'; return; }
            if (t === '//INST') { section = 'inst'; return; }
            let m;
            if ((m = t.match(/^\/\/NAME\s+(.*)$/))) { job.name = m[1].trim(); return; }
            if (section === 'head') return;
            if (section === 'pos') {
                if ((m = t.match(/^\/\/\/POSTYPE\s+(.*)$/))) { ctx = { ...ctx, postype: m[1].trim() }; return; }
                if ((m = t.match(/^\/\/\/TOOL\s+(.*)$/))) { ctx = { ...ctx, tool: m[1].trim() }; return; }
                if ((m = t.match(/^\/\/\/USER\s+(.*)$/))) { ctx = { ...ctx, user: m[1].trim() }; return; }
                if ((m = t.match(/^\/\/\/RCONF\s+(.*)$/))) { ctx = { ...ctx, rconf: m[1].trim() }; return; }
                if (t === '///RECTAN' || t === '///PULSE') { ctx = { ...ctx, form: t.slice(3) }; return; }
                if ((m = t.match(/^\/\/\/NPOS\s+(.*)$/))) { job.header.NPOS = m[1].trim(); return; }
                if ((m = t.match(/^((?:C|BC|EC)\d+)=(.*)$/i))) {
                    const name = m[1].toUpperCase();
                    job.points[name] = {
                        name, lineNo,
                        values: m[2].split(',').map(v => Number(v.trim())),
                        postype: ctx.postype, form: ctx.form || '', tool: ctx.tool, user: ctx.user, rconf: ctx.rconf
                    };
                    job.pointOrder.push(name);
                }
                return;
            }
            // inst
            if ((m = t.match(/^\/\/\/(\w+)\s*(.*)$/))) { job.header[m[1]] = m[2].trim(); return; }
            if (t.startsWith('//')) return;
            const ins = _parseInstruction(line, lineNo, label);
            if (ins.op === 'LABEL') label = ins.label;
            ins.label = ins.op === 'LABEL' ? ins.label : label;
            job.instructions.push(ins);
        });
        return job;
    }

    // ── 비교 보조 ──────────────────────────────────────────
    function _axisNames(point) {
        const isPulse = /PULSE/i.test(point?.postype || '') || point?.form === 'PULSE';
        return isPulse
            ? ['S', 'L', 'U', 'R', 'B', 'T', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6']
            : ['X', 'Y', 'Z', 'Rx', 'Ry', 'Rz', 'Re', 'E1', 'E2', 'E3'];
    }

    function _isPulse(point) {
        return /PULSE/i.test(point?.postype || '') || point?.form === 'PULSE';
    }

    function _coords(job, ins) {
        return ins.refs.map(r => job.points[r] || null);
    }

    function _valEqual(a, b) {
        const na = _num(a), nb = _num(b);
        if (na !== null && nb !== null) return na === nb;
        return String(a).toUpperCase() === String(b).toUpperCase();
    }

    // 같은 모양(명령·인자 구성)인 두 명령의 차이 계산
    function _comparePair(jobA, insA, jobB, insB, opt) {
        const details = [];
        const ca = _coords(jobA, insA), cb = _coords(jobB, insB);
        let maxAxis = 0;
        ca.forEach((pa, i) => {
            const pb = cb[i];
            if (!pa || !pb) {
                if (pa !== pb) details.push({ category: 'point', text: `교시점 ${insA.refs[i]}→${insB.refs[i]} 좌표 없음` });
                return;
            }
            const tol = _isPulse(pb) ? opt.pulseTol : opt.mmTol;
            const names = _axisNames(pb);
            const axes = [];
            const len = Math.max(pa.values.length, pb.values.length);
            for (let k = 0; k < len; k++) {
                const va = pa.values[k], vb = pb.values[k];
                if (va === undefined || vb === undefined || Math.abs(vb - va) > tol) {
                    const d = (vb ?? 0) - (va ?? 0);
                    maxAxis = Math.max(maxAxis, Math.abs(d) / (_isPulse(pb) ? 1 : 0.05));
                    axes.push({ axis: names[k] || `#${k + 1}`, from: va, to: vb, delta: d });
                }
            }
            const meta = [];
            ['postype', 'tool', 'user', 'rconf'].forEach(key => {
                if ((pa[key] || '') !== (pb[key] || '')) meta.push({ key, from: pa[key], to: pb[key] });
            });
            if (axes.length || meta.length) {
                details.push({ category: 'point', pointA: pa.name, pointB: pb.name, axes, meta, unit: _isPulse(pb) ? 'pulse' : 'mm' });
            }
        });
        insA.vals.forEach((va, i) => {
            const vb = insB.vals[i];
            if (!vb || _valEqual(va.value, vb.value)) return;
            let category;
            if (SPEED_KEYS.has(String(va.key).toUpperCase()) && MOTION_OPS.has(insA.op)) category = 'speed';
            else category = _categoryOfOp(insA.op);
            details.push({ category, key: va.key, from: va.value, to: vb.value });
        });
        if ((insA.remark || '') !== (insB.remark || '')) {
            details.push({ category: 'comment', key: '메모', from: insA.remark, to: insB.remark });
        }
        return { details, maxAxis };
    }

    function _categoryOfOp(op) {
        if (op === "'") return 'comment';
        if (MOTION_OPS.has(op)) return 'motion';
        if (OUTPUT_OPS.has(op)) return 'output';
        if (TIMER_OPS.has(op)) return 'timer';
        if (FLOW_OPS.has(op)) return 'flow';
        return 'other';
    }

    function _signature(job, ins) {
        const coords = _coords(job, ins).map(p => p ? p.values.join(',') + '|' + p.postype + p.tool + p.user + p.rconf : '?');
        return ins.shape + '§' + coords.join(';') + '§' + ins.vals.map(v => String(v.value).toUpperCase()).join(',') + '§' + (ins.remark || '');
    }

    // 짝 비용: 같으면 0, 모양 다르면 불가, 값만 다르면 0.55~0.99.
    // 삭제+추가(2)보다는 항상 싸고, 두 줄 이상을 밀어 맞추는 것(≥1.1)보다는 한 줄 추가/삭제(1)가 싸다.
    function _pairCost(jobA, a, jobB, b, sigA, sigB, opt) {
        if (a.shape !== b.shape) return Infinity;
        if (sigA === sigB) return 0;
        // 정렬 중에는 수없이 불리므로 상세 목록 없이 최대 축 변화량만 구한다
        let maxAxis = 0;
        for (let r = 0; r < a.refs.length; r++) {
            const pa = jobA.points[a.refs[r]], pb = jobB.points[b.refs[r]];
            if (!pa || !pb) { maxAxis = opt.costScale; break; }
            const scale = _isPulse(pb) ? 1 : 0.05;
            const len = Math.max(pa.values.length, pb.values.length);
            for (let k = 0; k < len; k++) {
                const d = Math.abs((pb.values[k] ?? 0) - (pa.values[k] ?? 0)) / scale;
                if (d > maxAxis) maxAxis = d;
            }
        }
        return Math.min(0.99, 0.55 + 0.4 * Math.min(1, maxAxis / opt.costScale));
    }

    // 명령 정렬: 앞뒤 공통부를 잘라낸 뒤 가운데만 편집 거리 DP
    function _align(jobA, jobB, opt) {
        const A = jobA.instructions, B = jobB.instructions;
        const sigA = A.map(i => _signature(jobA, i));
        const sigB = B.map(i => _signature(jobB, i));
        let pre = 0;
        while (pre < A.length && pre < B.length && sigA[pre] === sigB[pre]) pre++;
        let suf = 0;
        while (suf < A.length - pre && suf < B.length - pre && sigA[A.length - 1 - suf] === sigB[B.length - 1 - suf]) suf++;

        const pairs = [];
        for (let i = 0; i < pre; i++) pairs.push([i, i]);

        const n = A.length - pre - suf, m = B.length - pre - suf;
        if (n > 0 || m > 0) {
            if ((n + 1) * (m + 1) > opt.maxCells) {
                // 너무 크면 위치 순서대로 짝짓고 남는 쪽은 추가/삭제
                const k = Math.min(n, m);
                for (let i = 0; i < k; i++) {
                    const a = pre + i, b = pre + i;
                    if (A[a].shape === B[b].shape) pairs.push([a, b]); else { pairs.push([a, null]); pairs.push([null, b]); }
                }
                for (let i = k; i < n; i++) pairs.push([pre + i, null]);
                for (let i = k; i < m; i++) pairs.push([null, pre + i]);
            } else {
                const W = m + 1;
                const dir = new Uint8Array((n + 1) * W); // 1=대각, 2=위(삭제), 3=왼쪽(추가)
                let prev = new Float64Array(W), cur = new Float64Array(W);
                for (let j = 0; j <= m; j++) { prev[j] = j; dir[j] = 3; }
                for (let i = 1; i <= n; i++) {
                    cur[0] = i; dir[i * W] = 2;
                    const a = A[pre + i - 1], sa = sigA[pre + i - 1];
                    for (let j = 1; j <= m; j++) {
                        const b = B[pre + j - 1];
                        const c = _pairCost(jobA, a, jobB, b, sa, sigB[pre + j - 1], opt);
                        let best = prev[j - 1] + c, d = 1;
                        if (prev[j] + 1 < best) { best = prev[j] + 1; d = 2; }
                        if (cur[j - 1] + 1 < best) { best = cur[j - 1] + 1; d = 3; }
                        cur[j] = best; dir[i * W + j] = d;
                    }
                    [prev, cur] = [cur, prev];
                }
                const mid = [];
                let i = n, j = m;
                while (i > 0 || j > 0) {
                    const d = i === 0 ? 3 : j === 0 ? 2 : dir[i * W + j];
                    if (d === 1) { mid.push([pre + i - 1, pre + j - 1]); i--; j--; }
                    else if (d === 2) { mid.push([pre + i - 1, null]); i--; }
                    else { mid.push([null, pre + j - 1]); j--; }
                }
                mid.reverse().forEach(p => pairs.push(p));
            }
        }
        for (let s = suf; s > 0; s--) pairs.push([A.length - s, B.length - s]);
        return { pairs, sigA, sigB };
    }

    function _headerChanges(jobA, jobB) {
        const out = [];
        if (jobA.name !== jobB.name) out.push({ key: '잡 이름', from: jobA.name, to: jobB.name });
        const keys = new Set([...Object.keys(jobA.header), ...Object.keys(jobB.header)]);
        keys.forEach(k => {
            if (k === 'DATE' || k === 'NPOS') return;
            const a = jobA.header[k] ?? '', b = jobB.header[k] ?? '';
            if (a !== b) out.push({ key: k, from: a, to: b });
        });
        return out;
    }

    // ── 비교 본체 ──────────────────────────────────────────
    function diff(textA, textB, options) {
        const opt = Object.assign({ pulseTol: 0, mmTol: 0, costScale: 20000, maxCells: 30000000 }, options || {});
        const jobA = typeof textA === 'string' ? parse(textA) : textA;
        const jobB = typeof textB === 'string' ? parse(textB) : textB;
        const { pairs, sigA, sigB } = _align(jobA, jobB, opt);
        const A = jobA.instructions, B = jobB.instructions;

        const changes = [];
        const rows = [];
        _headerChanges(jobA, jobB).forEach(h => changes.push({
            kind: 'changed', categories: ['header'], details: [{ category: 'header', ...h }],
            label: '', aLine: null, bLine: null, aText: '', bText: ''
        }));

        let step = 0;
        pairs.forEach(([ia, ib]) => {
            const a = ia === null ? null : A[ia];
            const b = ib === null ? null : B[ib];
            if (b && b.op !== 'LABEL') step++;
            if (a && b) {
                const same = sigA[ia] === sigB[ib];
                rows.push({ type: same ? 'same' : 'changed', aLine: a.lineNo, bLine: b.lineNo, aText: a.raw.trim(), bText: b.raw.trim() });
                if (same) return;
                const { details } = _comparePair(jobA, a, jobB, b, opt);
                if (!details.length) return;
                changes.push({
                    kind: 'changed', categories: [...new Set(details.map(d => d.category))], details,
                    label: b.label, step, op: b.op, aLine: a.lineNo, bLine: b.lineNo, aText: a.raw.trim(), bText: b.raw.trim()
                });
            } else {
                const ins = a || b;
                const kind = a ? 'removed' : 'added';
                rows.push({ type: kind, aLine: a?.lineNo ?? null, bLine: b?.lineNo ?? null, aText: a ? a.raw.trim() : '', bText: b ? b.raw.trim() : '' });
                const cat = _categoryOfOp(ins.op);
                const job = a ? jobA : jobB;
                const pts = ins.refs.map(r => job.points[r]).filter(Boolean)
                    .map(p => ({ name: p.name, values: p.values, unit: _isPulse(p) ? 'pulse' : 'mm' }));
                changes.push({
                    kind, categories: [cat], details: [{ category: cat, points: pts }],
                    label: ins.label, step, op: ins.op,
                    aLine: a?.lineNo ?? null, bLine: b?.lineNo ?? null, aText: a ? a.raw.trim() : '', bText: b ? b.raw.trim() : ''
                });
            }
        });

        const summary = summarize(changes);
        return { jobA, jobB, changes, rows, summary, summaryText: summaryText(summary), identical: changes.length === 0 };
    }

    function summarize(changes) {
        const s = { total: changes.length, added: 0, removed: 0, changed: 0, byCategory: {}, pointsMoved: 0 };
        changes.forEach(c => {
            s[c.kind]++;
            c.categories.forEach(cat => { s.byCategory[cat] = (s.byCategory[cat] || 0) + 1; });
            if (c.kind === 'changed') s.pointsMoved += c.details.filter(d => d.category === 'point').length;
        });
        return s;
    }

    function summaryText(s) {
        if (!s || !s.total) return '변경 없음';
        const parts = [];
        if (s.byCategory.header) parts.push(`머리말 ${s.byCategory.header}건`);
        if (s.pointsMoved) parts.push(`교시점 ${s.pointsMoved}개 이동`);
        CATEGORY_ORDER.forEach(cat => {
            if (cat === 'header' || cat === 'point') return;
            if (s.byCategory[cat]) parts.push(`${CATEGORY_LABELS[cat]} ${s.byCategory[cat]}곳`);
        });
        if (s.added || s.removed) parts.push(`(명령 추가 ${s.added}·삭제 ${s.removed})`);
        return parts.join(', ');
    }

    // 변경 한 건을 사람이 읽을 문장들로
    function describe(change) {
        const where = [change.label, change.step ? `${change.step}번째 명령` : ''].filter(Boolean).join(' ');
        if (change.kind === 'added') return [`${where}: 명령 추가 — ${change.bText}`];
        if (change.kind === 'removed') return [`${where}: 명령 삭제 — ${change.aText}`];
        return change.details.map(d => {
            if (d.category === 'header') return `머리말 ${d.key}: ${d.from || '(없음)'} → ${d.to || '(없음)'}`;
            if (d.category === 'point') {
                const name = d.pointA === d.pointB ? d.pointB : `${d.pointA}→${d.pointB}`;
                const axes = (d.axes || []).map(x => `${x.axis} ${x.from}→${x.to} (${x.delta > 0 ? '+' : ''}${_fmt(x.delta)})`).join(', ');
                const meta = (d.meta || []).map(x => `${x.key} ${x.from || '-'}→${x.to || '-'}`).join(', ');
                return `${where}: 교시점 ${name} ${[axes, meta].filter(Boolean).join(' / ')}`;
            }
            // 분류는 화면에서 따로 표시하므로 문장에는 명령 이름을 넣는다 (예: TIMER T 0.500 → 0.800)
            const key = d.key === change.op ? '' : ` ${d.key}`;
            return `${where}: ${change.op || CATEGORY_LABELS[d.category] || d.category}${key} ${d.from} → ${d.to}`;
        });
    }

    function _fmt(n) {
        return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
    }

    // ── 해시·디코딩 ────────────────────────────────────────
    function normalizeForHash(text) {
        return String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n')
            .split('\n').map(l => l.trimEnd()).filter(l => !/^\/\/\/DATE\b/.test(l.trim()))
            .join('\n').replace(/\n+$/, '');
    }

    function contentHash(text) {
        const s = normalizeForHash(text);
        let h1 = 0x811c9dc5, h2 = 0x01000193;
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
            h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
        }
        return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') + '-' + s.length;
    }

    function decodeBytes(buffer) {
        const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        for (const enc of ['utf-8', 'euc-kr', 'shift_jis']) {
            try {
                return { text: new TextDecoder(enc, { fatal: true }).decode(bytes), encoding: enc };
            } catch (e) { /* 다음 인코딩 시도 */ }
        }
        return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' };
    }

    function isJbi(text) {
        return /^\s*\/JOB\b/m.test(String(text || '')) && /\/\/INST\b/.test(String(text || ''));
    }

    // 한 파일의 구성 분석 (비교 없이): 교시점·명령 수, 이동 명령·속도, 입출력, 타이머, 흐름 제어
    function analyze(text) {
        const job = parse(text);
        const ins = job.instructions.filter(i => i.op !== 'LABEL' && i.op !== "'" );
        const opCount = {};
        ins.forEach(i => { opCount[i.op] = (opCount[i.op] || 0) + 1; });
        const isMove = op => /^(MOV|SMOV|IMOV|REFP)/.test(op);
        const moves = ins.filter(i => isMove(i.op));
        const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
        // 속도: V=(mm/s 또는 %), VJ=(관절 %), VR=(자세 °/s)
        const speeds = {};
        moves.forEach(i => (i.vals || []).forEach(v => {
            if (/^(V|VJ|VR|VE)$/i.test(v.key)) {
                const n = num(v.value);
                if (n === null) return;
                const k = v.key.toUpperCase();
                (speeds[k] = speeds[k] || []).push(n);
            }
        }));
        const speedStat = {};
        Object.keys(speeds).forEach(k => {
            const a = speeds[k];
            speedStat[k] = { count: a.length, min: Math.min(...a), max: Math.max(...a), values: [...new Set(a)].sort((x, y) => x - y) };
        });
        // 출력 신호 (OT#, OG#, OGH# …): 어느 신호를 몇 번 쓰는가
        const outputs = {};
        ins.filter(i => i.op === 'DOUT').forEach(i => {
            const m = /((?:OT|OG|OGH)#[(][0-9]+[)]) *([^ ]*)/i.exec(i.raw);
            if (!m) return;
            const o = outputs[m[1].toUpperCase()] = outputs[m[1].toUpperCase()] || { count: 0, values: new Set() };
            o.count++; if (m[2]) o.values.add(m[2].toUpperCase());
        });
        Object.keys(outputs).forEach(k => { outputs[k].values = [...outputs[k].values]; });
        const inputs = ins.filter(i => /^(WAIT|DIN|PAUSE)$/.test(i.op) && /IN#[(]/i.test(i.raw)).map(i => ({ lineNo: i.lineNo, text: i.raw.trim() }));
        const timers = ins.filter(i => i.op === 'TIMER').map(i => {
            const m = /T=([0-9.]+)/i.exec(i.raw);
            return { lineNo: i.lineNo, seconds: m ? Number(m[1]) : null, label: i.label || '' };
        });
        const flow = ins.filter(i => /^(JUMP|CALL|RET|END)$/.test(i.op)).map(i => ({ lineNo: i.lineNo, text: i.raw.trim() }));
        const labels = job.instructions.filter(i => i.op === 'LABEL').map(i => i.label);
        const pts = job.pointOrder.map(n => job.points[n]);
        const tools = [...new Set(pts.map(p => p.tool).filter(v => v !== '' && v != null))];
        const forms = [...new Set(pts.map(p => (_isPulse(p) ? 'PULSE(관절)' : 'RECTAN(직교)')))];
        const usedPoints = new Set();
        ins.forEach(i => i.refs.forEach(r => usedPoints.add(r)));
        const unusedPoints = job.pointOrder.filter(n => !usedPoints.has(n));
        const comments = job.instructions.filter(i => i.op === "'").length;
        return {
            name: job.name, header: job.header,
            pointCount: job.pointOrder.length, instCount: ins.length, moveCount: moves.length, labelCount: labels.length, commentCount: comments,
            opCount, speeds: speedStat, outputs, inputs, timers, flow, labels, tools, forms, unusedPoints,
            points: pts.map(p => ({ name: p.name, values: p.values, axes: _axisNames(p), pulse: _isPulse(p), tool: p.tool })),
            totalWaitSeconds: timers.reduce((a, t) => a + (t.seconds || 0), 0)
        };
    }

    return {
        analyze, parse, diff, describe, summarize, summaryText,
        contentHash, normalizeForHash, decodeBytes, isJbi,
        CATEGORY_LABELS, CATEGORY_ORDER
    };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = JbiDiff;
