/**
 * 일일 생산 보고서 계산기 (순수 함수 — DOM·Storage 를 읽지 않는다)
 *
 * - 불량·손실금액은 **생산일** 기준이다. 검사일이 며칠 뒤여도 작업 기록을 따라간다. 출하검사는 제외.
 * - 인원·공수(MH)의 원본은 「인원·공수 입력」 값이다. 작업 기록의 인원은 대조용이다.
 * - 손실금액 = 수량 × 제품 마스터 제조가격. 제조가격이 없으면 0원으로 합치지 않고 따로 센다.
 */
var DailyReportCalc = (function () {
    'use strict';

    const MEALS = [[12 * 60 + 30, 13 * 60 + 30], [17 * 60 + 30, 18 * 60]];
    const PAINT_LINES = ['도장-A', '도장-B'];
    const MACHINES = ['1호기', '2호기', '3호기'];
    const REGULAR_HOURS = 8;
    // '작업완료' 시각이 표준 종료보다 이 이상 늦으면 늦게 누른 것으로 보고 쓰지 않는다.
    const BUTTON_LATE_LIMIT_MIN = 120;

    const MP_GROUPS = [
        { key: 'paintA',      label: '도장 A 라인 작업', shortLabel: '도장 라인 작업', area: 'paint', line: 'A' },
        { key: 'paintAOpMix', label: '도장 A 운전/배합',  shortLabel: '운전/배합',      area: 'paint', line: 'A' },
        { key: 'paintAInsp',  label: '도장 A 검사자',     shortLabel: '검사자',         area: 'paint', line: 'A' },
        { key: 'paintB',      label: '도장 B 라인 작업', shortLabel: '도장 라인 작업', area: 'paint', line: 'B' },
        { key: 'paintBOpMix', label: '도장 B 운전/배합',  shortLabel: '운전/배합',      area: 'paint', line: 'B' },
        { key: 'paintBInsp',  label: '도장 B 검사자',     shortLabel: '검사자',         area: 'paint', line: 'B' },
        { key: 'laserWork',   label: '레이저 전체',       shortLabel: '전체 인원',      area: 'laser' },
        { key: 'etc',         label: '기타 간접',         shortLabel: '기타 간접',      area: 'etc' }
    ];

    const num = v => Number(String(v == null ? '' : v).replace(/,/g, '')) || 0;
    const day = v => String(v || '').slice(0, 10);

    function toMin(t) {
        const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
        return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
    }

    function normLine(v) {
        const t = String(v || '').replace(/\s+/g, '');
        if (/^(도장-?\(?B|B라인)/i.test(t)) return '도장-B';
        if (/^(도장-?\(?A|A라인)/i.test(t)) return '도장-A';
        return t;
    }

    /** 시작~종료를 식사 시간을 뺀 구간 목록으로 (mealWork 면 빼지 않는다) */
    function intervals(start, end, mealWork) {
        const s = toMin(start), e = toMin(end);
        if (!(e > s)) return [];
        let list = [[s, e]];
        if (mealWork) return list;
        MEALS.forEach(([bs, be]) => {
            const next = [];
            list.forEach(([a, b]) => {
                if (be <= a || bs >= b) { next.push([a, b]); return; }
                if (a < bs) next.push([a, bs]);
                if (b > be) next.push([be, b]);
            });
            list = next;
        });
        return list;
    }

    function unionMinutes(list) {
        const sorted = list.slice().sort((a, b) => a[0] - b[0]);
        let total = 0, end = -1;
        sorted.forEach(([a, b]) => {
            if (b <= end) return;
            total += b - Math.max(a, end);
            end = b;
        });
        return total;
    }

    function findProduct(products, car, part, color) {
        const same = (products || []).filter(p => p && p.carModel === car && p.partName === part);
        return same.find(p => (p.color || '') === (color || '')) || same[0] || null;
    }

    /** 명단 1명의 MH = 정규 시간(기본 8) + 잔업 − 제외(조퇴·외출·지원 보냄) */
    function personHours(p) {
        const regular = p.regular === '' || p.regular == null ? REGULAR_HOURS : num(p.regular);
        return regular + num(p.ot) - num(p.off);
    }

    function manHours(row) {
        if (!row) return 0;
        if (Array.isArray(row.people)) return row.people.reduce((s, p) => s + personHours(p), 0);
        // 명단 방식 이전에 인원 수로 저장한 기록
        const ot = (row.ot || []).reduce((s, o) => s + num(o.count) * num(o.hours), 0);
        return num(row.regular) * REGULAR_HOURS + ot + num(row.supportIn) - num(row.supportOut) - num(row.early);
    }

    function manpowerSummary(record) {
        if (!record) return null;
        const rows = record.rows || {};
        const groups = MP_GROUPS.map(g => {
            const r = rows[g.key] || {};
            const people = Array.isArray(r.people) ? r.people : null;
            return Object.assign({}, g, {
                people: people || [],
                regular: people ? people.length : num(r.regular),
                otCount: people ? people.filter(p => num(p.ot) > 0).length : (r.ot || []).reduce((s, o) => s + num(o.count), 0),
                otHours: people ? people.reduce((s, p) => s + num(p.ot), 0) : (r.ot || []).reduce((s, o) => s + num(o.count) * num(o.hours), 0),
                mh: manHours(r),
                note: r.note || ''
            });
        });
        const sum = keys => groups.filter(g => keys.includes(g.key)).reduce((s, g) => s + g.mh, 0);
        const legacyRow = k => rows[k] || {};
        const legacyPeopleCount = k => (Array.isArray(legacyRow(k).people) ? legacyRow(k).people.length : num(legacyRow(k).regular));
        const legacyOtCount = k => {
            const r = legacyRow(k);
            return Array.isArray(r.people) ? r.people.filter(p => num(p.ot) > 0).length : (r.ot || []).reduce((s, o) => s + num(o.count), 0);
        };
        const legacyOtHours = k => {
            const r = legacyRow(k);
            return Array.isArray(r.people) ? r.people.reduce((s, p) => s + num(p.ot), 0) : (r.ot || []).reduce((s, o) => s + num(o.count) * num(o.hours), 0);
        };
        const paintCommonKeys = ['mix', 'operator', 'paintInsp'];
        const paintCommon = paintCommonKeys.reduce((s, k) => s + manHours(legacyRow(k)), 0);
        const paintCommonPeople = paintCommonKeys.reduce((s, k) => s + legacyPeopleCount(k), 0);
        const legacyLaserInsp = manHours(legacyRow('laserInsp'));
        const legacyLaserPeople = legacyPeopleCount('laserInsp');
        const paintA = sum(['paintA', 'paintAOpMix', 'paintAInsp']);
        const paintB = sum(['paintB', 'paintBOpMix', 'paintBInsp']);
        const laser = sum(['laserWork']) + legacyLaserInsp;
        const etc = sum(['etc']);
        const legacyOtSum = paintCommonKeys.concat(['laserInsp']).reduce((s, k) => s + legacyOtHours(k), 0);
        const legacyOtCnt = paintCommonKeys.concat(['laserInsp']).reduce((s, k) => s + legacyOtCount(k), 0);
        return {
            groups,
            paintA,
            paintB,
            paintCommon,
            paintCommonPeople,
            paint: paintA + paintB + paintCommon,
            laser,
            laserExtraPeople: legacyLaserPeople,
            etc,
            legacyOtHours: legacyOtSum,
            legacyOtCount: legacyOtCnt,
            totalPeople: groups.reduce((s, g) => s + g.regular, 0) + paintCommonPeople + legacyLaserPeople,
            total: paintA + paintB + paintCommon + laser + etc
        };
    }

    /** 타임라인 막대에 적을 품목명 */
    function itemLabel(x) {
        const car = String(x.carModel || ''), part = String(x.partName || '');
        const name = car && !part.startsWith(car) ? car + ' ' + part : part;
        return (name + (x.color ? ' ' + x.color : '')).trim();
    }

    const _labeled = (list, label) => list.map(([a, b]) => [a, b, label]);

    function _newStat() {
        return {
            output: 0, planQty: 0, plannedOutput: 0, unplannedOutput: 0,
            stdMin: 0, actualMin: 0, noStdCount: 0,
            inspBase: 0, inspQty: 0, defectQty: 0, defectAmt: 0, prodAmt: 0, noSaleQty: 0,
            lossQty: 0, lossAmt: 0, unpricedQty: 0, workMH: 0
        };
    }

    const _ratio = (a, b) => (b > 0 ? a / b : null);

    function _finish(st) {
        st.achieve = _ratio(st.plannedOutput, st.planQty);
        st.efficiency = _ratio(st.stdMin, st.actualMin);
        st.defectRate = _ratio(st.defectQty, st.inspQty);
        st.inspProgress = st.inspBase > 0 ? Math.min(1, st.inspQty / st.inspBase) : null;
        return st;
    }

    /** 수량 × 제조가격. 가격이 없으면 unpriced 에 수량을 쌓는다. */
    function _amount(st, product, qty) {
        if (!(qty > 0)) return 0;
        const price = num(product && product.manufacturePrice);
        if (price > 0) return qty * price;
        st.unpricedQty += qty;
        return 0;
    }

    /** 생산금액 = 산출 × 판매가. 판매가가 없으면 noSaleQty 에 수량을 쌓는다. */
    function _prodAmount(st, product, qty) {
        if (!(qty > 0)) return 0;
        const price = num(product && product.salePrice);
        if (!(price > 0)) { st.noSaleQty += qty; return 0; }
        st.prodAmt += qty * price;
        return qty * price;
    }

    /** 손실금액 산출 근거 — 어느 제품의 제조가격을 썼는지까지 남긴다. */
    function _basis(st, product, work) {
        return {
            price: num(product && product.manufacturePrice),
            priceColor: product ? String(product.color || '') : '',
            priceFound: !!product,
            startTime: work.startTime || '', endTime: work.endTime || ''
        };
    }

    function _addDefects(defectMap, process, list, product) {
        list.forEach(d => {
            if (!(d.qty > 0)) return;
            const key = process + '|' + d.name;
            const item = defectMap[key] || (defectMap[key] = { process, name: d.name, type: d.type || '', qty: 0, amt: 0 });
            item.qty += d.qty;
            item.amt += d.qty * num(product && product.manufacturePrice);
        });
    }

    /* ── 도장 ─────────────────────────────────────────────── */
    function _painting(input, helpers, defectMap) {
        const date = input.date;
        const stats = {}, rows = [], timeline = {};
        PAINT_LINES.forEach(line => {
            stats[line] = _newStat();
            timeline[line] = { plan: [], actual: [] };
        });

        const plans = (input.plans || []).filter(p => p && day(p.date) === date && !p.isTest
            && PAINT_LINES.includes(normLine(p.line)));
        const planById = new Map(plans.map(p => [p.id, p]));
        const allPlanIds = new Set((input.plans || []).map(p => p && p.id));
        const works = (input.paintWorks || [])
            .filter(w => w && day(w.date) === date && PAINT_LINES.includes(normLine(w.line)))
            .sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')));

        // 계획 연결: planId → 없으면 같은 라인·품목의 아직 연결 안 된 계획
        const linked = new Set(works.map(w => w.planId).filter(id => planById.has(id)));
        const keyOfWork = w => {
            if (planById.has(w.planId)) return w.planId;
            // 계획이 삭제됐어도 당시 계획이 실적에 남아 있으면 계획분으로 본다.
            if (w.planId && !allPlanIds.has(w.planId) && w.planSnapshot) return w.planId;
            const hit = plans.find(p => !linked.has(p.id) && normLine(p.line) === normLine(w.line)
                && p.carModel === w.carModel && p.partName === w.partName && (p.color || '') === (w.color || ''));
            return hit ? hit.id : '';
        };

        // 계획 수량·시간은 실적 등록 당시 스냅샷이 있으면 그것을 쓴다(계획은 나중에 밀리거나 고쳐진다).
        const planInfo = new Map();
        const workKeys = works.map(keyOfWork);
        works.forEach((w, i) => {
            const key = workKeys[i];
            if (!key || !w.planSnapshot) return;
            const prev = planInfo.get(key);
            if (!prev || String(w.registeredAt || '') < prev.at) {
                planInfo.set(key, Object.assign({ at: String(w.registeredAt || ''), line: normLine(w.line), label: itemLabel(w) }, w.planSnapshot));
            }
        });
        plans.forEach(p => {
            if (!planInfo.has(p.id)) {
                planInfo.set(p.id, {
                    line: normLine(p.line), label: itemLabel(p), planQty: p.planQty, startTime: p.startTime,
                    endTime: p.endTime, mealTimeWork: p.mealTimeWork
                });
            }
        });
        planInfo.forEach(info => {
            const st = stats[info.line];
            if (!st) return;
            st.planQty += num(info.planQty);
            timeline[info.line].plan.push(..._labeled(intervals(info.startTime, info.endTime, info.mealTimeWork), info.label));
        });

        const countedPlan = new Set();
        works.forEach((w, i) => {
            const line = normLine(w.line);
            const st = stats[line];
            const key = workKeys[i];
            const info = key ? planInfo.get(key) : null;
            const product = findProduct(input.products, w.carModel, w.partName, w.color);
            const m = helpers.paintMetrics(w) || {};
            const output = num(m.productionQty);
            const inputQty = num(m.inputQty);
            const iv = intervals(w.startTime, w.endTime, info && info.mealTimeWork);
            const actualMin = unionMinutes(iv);
            const stdMin = Number(m.stdMin) || 0;

            st.output += output;
            const prodAmt = _prodAmount(st, product, output);
            if (info) st.plannedOutput += output; else st.unplannedOutput += output;
            timeline[line].actual.push(..._labeled(iv, itemLabel(w)));
            if (stdMin > 0 && actualMin > 0) { st.stdMin += stdMin; st.actualMin += actualMin; }
            else st.noStdCount += 1;
            const workers = num(w.workers);
            const itemMH = workers * actualMin / 60;
            st.workMH += itemMH;

            const inspections = helpers.paintInspections(w) || [];
            let inspQty = 0, defectQty = 0;
            const defects = [];
            inspections.forEach(r => {
                inspQty += num(r.inspQty);
                defectQty += num(r.defectQty);
                defects.push(...(r.defects || []));
            });
            const amt = _amount(st, product, defectQty);
            const lossQty = Math.max(0, inputQty - output);
            st.inspBase += output;
            st.inspQty += inspQty;
            st.defectQty += defectQty;
            st.defectAmt += amt;
            st.lossQty += lossQty;
            st.lossAmt += _amount(st, product, lossQty);
            _addDefects(defectMap, line, defects, product);
            const basis = Object.assign(_basis(st, product, w), {
                inputQty, lossQty, lossAmt: lossQty * num(product && product.manufacturePrice),
                inspections: inspections.map(r => ({ date: day(r.date), inspQty: num(r.inspQty), defectQty: num(r.defectQty) }))
            });

            const firstOfPlan = info && !countedPlan.has(key);
            if (firstOfPlan) countedPlan.add(key);
            rows.push({
                process: line, carModel: w.carModel, partName: w.partName, color: w.color,
                planQty: firstOfPlan ? num(info.planQty) : null,
                output, achieve: null, workers, mh: itemMH,
                actualMin, stdMin, efficiency: actualMin > 0 && stdMin > 0 ? stdMin / actualMin : null,
                inspQty, defectQty, defectAmt: amt, defects, prodAmt, basis,
                reason: [
                    w.planReason, w.planReasonDetail, w.qtyDiffReason, w.qtyDiffDetail, w.note,
                    info ? '' : '계획 외'
                ].filter(Boolean).join(' / ')
            });
        });
        // 계획 달성률은 계획 단위 — 한 계획을 나눠 작업하면 첫 행에 합계로 보여 준다.
        const outByPlan = new Map();
        works.forEach((w, i) => {
            if (workKeys[i]) outByPlan.set(workKeys[i], (outByPlan.get(workKeys[i]) || 0) + rows[i].output);
        });
        rows.forEach((row, i) => {
            if (row.planQty > 0) row.achieve = outByPlan.get(workKeys[i]) / row.planQty;
        });
        // 실적이 없는 계획
        plans.forEach(p => {
            if (countedPlan.has(p.id) || !(num(p.planQty) > 0)) return;
            rows.push({
                process: normLine(p.line), carModel: p.carModel, partName: p.partName, color: p.color,
                planQty: num(p.planQty), output: 0, achieve: 0, workers: 0, mh: 0,
                actualMin: 0, stdMin: 0, efficiency: null, inspQty: 0, defectQty: 0, defectAmt: 0, prodAmt: 0,
                reason: '실적 없음'
            });
        });
        rows.sort((a, b) => a.process.localeCompare(b.process));
        PAINT_LINES.forEach(line => _finish(stats[line]));
        return { stats, rows, timeline };
    }

    /* ── 레이저 ───────────────────────────────────────────── */
    function _stdEnd(start, stdMin) {
        let cur = toMin(start), remain = Math.round(stdMin);
        if (!isFinite(cur) || remain <= 0) return NaN;
        for (const [bs, be] of MEALS) {
            if (cur >= be) continue;
            if (cur < bs) {
                if (remain <= bs - cur) break;
                remain -= bs - cur;
            }
            cur = be;
        }
        return cur + remain;
    }

    function _localDate(iso) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return null;
        const p = n => String(n).padStart(2, '0');
        return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, hm: `${p(d.getHours())}:${p(d.getMinutes())}` };
    }

    /**
     * 효율에 쓸 종료시각.
     * 종료시간은 표준 종료로 자동 입력되므로, 고치지 않은 값이면 '작업완료' 를 누른 시각을 쓴다.
     * source: manual(직접 입력) · button(완료 버튼 시각) · auto(자동값 — 실제 시각 미확인)
     */
    function laserEnd(work, spec) {
        const qty = num(work.quantity);
        const cvt = num(spec && spec.cvt);
        const ownCycle = num(work.engravingTime) > 0 ? num(work.engravingTime) + num(work.jigTime) : 0;
        const end = toMin(work.endTime);
        const autoEnds = [toMin(work.standardEndTime)];
        if (cvt > 0 && ownCycle > 0) autoEnds.push(_stdEnd(work.startTime, qty / cvt * ownCycle / 60));
        if (!autoEnds.includes(end)) return { endTime: work.endTime, source: 'manual' };
        const done = work.completedAt ? _localDate(work.completedAt) : null;
        if (done && done.date === day(work.date) && toMin(done.hm) > toMin(work.startTime)
            && toMin(done.hm) - end <= BUTTON_LATE_LIMIT_MIN) {
            return { endTime: done.hm, source: 'button' };
        }
        return { endTime: work.endTime, source: 'auto' };
    }

    function _laser(input, helpers, defectMap) {
        const date = input.date;
        const stat = _newStat();
        const rows = [], timeline = {};
        const endSources = { manual: 0, button: 0, auto: 0 };
        const all = (input.laserWorks || []).filter(w => w && day(w.date) === date);
        const works = all.filter(w => w.status !== 'in_progress')
            .sort((a, b) => String(a.machine || '').localeCompare(String(b.machine || ''))
                || String(a.startTime || '').localeCompare(String(b.startTime || '')));
        const typeByName = new Map((input.defectTypes || []).map(d => [d.name, d.type]));

        // 납품처별 분리 등록은 한 번의 작업이 두 기록이 되므로 한 묶음으로 계산한다.
        const groups = new Map();
        const machineTime = {}, personTime = {};
        works.forEach(w => {
            const product = findProduct(input.products, w.carModel, w.partName, w.color);
            const spec = helpers.laserSpec(w) || {};
            const qty = num(w.quantity);
            const qcLoss = num(w.qcFirstLoss) + num(w.qcMiddleLoss) + num(w.qcLastLoss);
            const output = w.completedQty != null && w.completedQty !== '' ? num(w.completedQty) : Math.max(0, qty - qcLoss);
            const cvt = num(spec.cvt), engrave = num(spec.engraveCt);
            const stdMin = cvt > 0 && engrave > 0 ? qty / cvt * (engrave + num(spec.jigCt)) / 60 : 0;
            const end = laserEnd(w, spec);
            endSources[end.source] += 1;
            const iv = intervals(w.startTime, end.endTime, false);
            const machine = w.machine || '-';
            const tl = timeline[machine] || (timeline[machine] = { plan: [], actual: [] });
            tl.actual.push(..._labeled(iv, itemLabel(w)));
            [w.worker1, w.worker2, w.worker3].filter(Boolean).forEach(name => {
                (personTime[name] || (personTime[name] = [])).push(...iv);
            });

            let inspQty = 0, defectQty = 0;
            const defects = [];
            (input.laserInspections || []).filter(r => r && r.workLogId === w.id).forEach(r => {
                inspQty += num(r.inspQty);
                defectQty += num(r.failQty);
                Object.keys(r.defectDetails || {}).forEach(name => {
                    defects.push({ name, type: typeByName.get(name) || '', qty: num(r.defectDetails[name]) });
                });
            });
            const amt = _amount(stat, product, defectQty);
            stat.output += output;
            const prodAmt = _prodAmount(stat, product, output);
            stat.inspBase += output;
            stat.inspQty += inspQty;
            stat.defectQty += defectQty;
            stat.defectAmt += amt;
            stat.lossQty += qcLoss;
            stat.lossAmt += _amount(stat, product, qcLoss);
            _addDefects(defectMap, '레이저', defects, product);
            const basis = Object.assign(_basis(stat, product, w), {
                inputQty: qty, lossQty: qcLoss, lossAmt: qcLoss * num(product && product.manufacturePrice),
                qcLoss: [num(w.qcFirstLoss), num(w.qcMiddleLoss), num(w.qcLastLoss)],
                inspections: (input.laserInspections || []).filter(r => r && r.workLogId === w.id)
                    .map(r => ({ date: day(r.date), inspQty: num(r.inspQty), defectQty: num(r.failQty) }))
            });

            const row = {
                process: machine, carModel: w.carModel, partName: w.partName, color: w.color,
                planQty: null, output, achieve: null, workers: 0, mh: 0,
                actualMin: 0, stdMin, efficiency: null, inspQty, defectQty, defectAmt: amt, defects, prodAmt, basis,
                reason: [w.overtimeReason, end.source === 'auto' ? '종료시각 미확인' : ''].filter(Boolean).join(' / ')
            };
            rows.push(row);
            const key = w.splitGroupId ? 'split:' + w.splitGroupId : 'work:' + w.id;
            const g = groups.get(key) || { rows: [], iv: [], stdMin: 0, hasStd: true, machine, names: new Set() };
            [w.worker1, w.worker2, w.worker3].filter(Boolean).forEach(n => g.names.add(n));
            g.rows.push(row);
            g.iv.push(...iv);
            g.stdMin += stdMin;
            if (!(stdMin > 0)) g.hasStd = false;
            groups.set(key, g);
        });

        groups.forEach(g => {
            const actual = unionMinutes(g.iv);
            g.rows[0].actualMin = actual;
            g.rows[0].workers = g.names.size;
            g.rows[0].mh = g.names.size * actual / 60;
            if (actual > 0 && g.hasStd) {
                const eff = g.stdMin / actual;
                g.rows.forEach(r => { r.efficiency = eff; });
                stat.stdMin += g.stdMin;
                (machineTime[g.machine] || (machineTime[g.machine] = [])).push(...g.iv);
            } else stat.noStdCount += g.rows.length;
        });
        stat.actualMin = Object.values(machineTime).reduce((s, iv) => s + unionMinutes(iv), 0);
        stat.workMH = Object.values(personTime).reduce((s, iv) => s + unionMinutes(iv), 0) / 60;
        _finish(stat);
        return { stat, rows, timeline, endSources, inProgress: all.length - works.length };
    }

    function compute(input, helpers) {
        const defectMap = {};
        const paint = _painting(input, helpers, defectMap);
        const laser = _laser(input, helpers, defectMap);
        const manpower = manpowerSummary(input.manpower);
        const per = (qty, mh) => (mh > 0 ? qty / mh : null);
        const paintOutput = PAINT_LINES.reduce((s, l) => s + paint.stats[l].output, 0);
        const productivity = manpower ? {
            paintA: per(paint.stats['도장-A'].output, manpower.paintA),
            paintB: per(paint.stats['도장-B'].output, manpower.paintB),
            paint: per(paintOutput, manpower.paint),
            laser: per(laser.stat.output, manpower.laser)
        } : { paintA: null, paintB: null, paint: null, laser: null };
        return {
            date: input.date,
            paint, laser, manpower, productivity,
            defects: Object.values(defectMap).sort((a, b) => b.qty - a.qty)
        };
    }

    return { compute, manpowerSummary, manHours, personHours, intervals, unionMinutes, laserEnd, normLine, MP_GROUPS, MACHINES, PAINT_LINES, REGULAR_HOURS };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DailyReportCalc;
