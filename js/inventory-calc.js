/**
 * 재고 계산 공용 모듈 (InvCalc)
 *
 * 사출 창고(INJECTION_INVENTORY) 등 "입고/출고 원장"에서 재고를 계산하는 단일 진실 공급원.
 *
 * 왜 필요한가 — 과거에 같은 데이터를 두 가지 방식으로 계산해 화면 숫자가 서로 달랐다.
 *   (A) 상단 요약: quantity 를 그대로 더하고 빼는 순합계
 *   (B) LOT 목록 : 날짜순으로 재생하며 FIFO 로 차감(LOT 잔량이 0 밑으로 내려가지 않음)
 * (B)는 차감하지 못한 출고를 조용히 버렸기 때문에 (A)와 영구히 어긋났다.
 *
 * 이 모듈의 규칙:
 *   1) LOT 잔량 = 해당 LOT의 (입고 − 출고).  잔량은 0 밑으로 내려가지 않는다.
 *   2) 총 재고 = 모든 LOT 잔량(실물)의 합.  따라서 총 재고와 LOT 합계는 정의상 항상 일치한다.
 *   3) 수량의 진실은 lots[] 이다. lots[] 가 있으면 quantity 는 무시한다.
 *      (quantity 가 lots[] 합계와 다른 손상된 레코드가 실제로 존재한다)
 *   4) 날짜는 'YYYY-MM-DD' 와 'YYYY-MM-DD HH:MM' 이 섞여 저장된다.
 *      문자열 정렬 시 같은 날 'YYYY-MM-DD' 가 앞서므로, 항상 normDate()로 정규화해 비교한다.
 *   5) 보유 LOT에서 차감하지 못한 출고(구 미차감)는 자동 리셋한다 — 부채로 쌓지 않고
 *      표시 재고는 실물 LOT 합만 유지한다. (관리자 수동 반영/리셋 불필요)
 *   6) 현재고 확정(isStockBaseline / type:'기준재고')은 입고 가산이 아니라
 *      그 시점 LOT 잔량으로 원장을 덮어쓰는 기준점이다.
 */
var InvCalc = (function () {

    function _num(v) {
        return Number(String(v == null ? '' : v).replace(/,/g, '')) || 0;
    }

    function isStockBaseline(rec) {
        return !!(rec && (
            rec.isStockBaseline
            || rec.baselineAction === 'stock_baseline'
            || rec.type === '기준재고'
            || /현재고 확정/.test(String(rec.source || ''))
        ));
    }

    /** 'YYYY-MM-DD' / 'YYYY-MM-DD HH:MM' → { day, stamp } (stamp는 항상 분까지) */
    function normDate(value) {
        const s = String(value == null ? '' : value).trim();
        const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
        if (!m) return { day: '', stamp: '' };
        return { day: m[1], stamp: m[1] + ' ' + (m[2] || '00:00') };
    }

    /** ISO/로컬 일시 → 'YYYY-MM-DD HH:MM' (표시·정렬용) */
    function _isoToLocalStamp(iso) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) {
            const m = String(iso || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
            return m ? (m[1] + ' ' + m[2]) : '';
        }
        const y = d.getFullYear();
        const mo = String(d.getMonth() + 1).padStart(2, '0');
        const da = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return y + '-' + mo + '-' + da + ' ' + hh + ':' + mm;
    }

    /** 화면·정렬용 일시 — date에 시각이 없으면 createdAt/updatedAt에서 복원 */
    function recordStamp(rec) {
        if (!rec) return '';
        const s = String(rec.date == null ? '' : rec.date).trim();
        const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::\d{2})?)?/);
        if (m && m[2] && m[2] !== '00:00') return m[1] + ' ' + m[2];
        // LOT 수정(lotEditHistory)한 기록은 수정 시각이 아니라 원래 입출고 시각을 쓴다.
        const fromIso = rec.stampAt || (rec.lotEditHistory ? rec.createdAt : rec.updatedAt) || rec.createdAt;
        if (fromIso) {
            const local = _isoToLocalStamp(fromIso);
            if (local) return local;
        }
        if (m && m[2]) return m[1] + ' ' + m[2];
        if (m) return m[1] + ' 00:00';
        return s || '';
    }

    function stampFor(dateLike) {
        const n = normDate(dateLike);
        if (!n.day) return '';
        // 시각이 없던 값이면 '지금 시각'을 붙여 같은 날 입고보다 뒤에 오게 한다.
        if (!/\d{2}:\d{2}/.test(String(dateLike || '').slice(10))) {
            const now = new Date();
            const hh = String(now.getHours()).padStart(2, '0');
            const mm = String(now.getMinutes()).padStart(2, '0');
            return n.day + ' ' + hh + ':' + mm;
        }
        return n.stamp;
    }

    /** 기록 1건이 담고 있는 LOT별 수량. lots[] 우선, 없으면 lotNo/quantity 단일 항목. */
    function entries(rec) {
        const arr = Array.isArray(rec && rec.lots)
            ? rec.lots.filter(l => l && _num(l.qty) > 0)
            : [];
        if (arr.length) {
            return arr.map(l => ({ lotNo: String(l.lotNo || '').trim() || '무표기', qty: _num(l.qty) }));
        }
        return [{ lotNo: String((rec && rec.lotNo) || '').trim() || '무표기', qty: _num(rec && rec.quantity) }];
    }

    /** 기록 1건의 총 수량(부호 없음). lots[] 가 진실. */
    function qtyOf(rec) {
        return entries(rec).reduce((s, e) => s + e.qty, 0);
    }

    /** 기록 1건의 부호 있는 수량 (출고는 음수). 미차감 처리·현재고 확정은 순합계에 넣지 않는다. */
    function signedQtyOf(rec) {
        if (isCancelledRec(rec)) return 0;
        if (rec && (rec.unmatchedAction === 'clear' || rec.unmatchedAction === 'absorb')) return 0;
        if (isStockBaseline(rec)) return 0;
        return (rec && rec.type === '출고' ? -1 : 1) * qtyOf(rec);
    }

    /** quantity 필드가 lots[] 합계와 어긋난 손상 레코드인가 */
    function isQtyCorrupted(rec) {
        if (!rec || !Array.isArray(rec.lots) || !rec.lots.length) return false;
        const declared = _num(rec.quantity);
        return declared > 0 && declared !== qtyOf(rec);
    }

    /** 어느 LOT에서도 차감하지 못한 출고를 담는 가상 LOT 이름 */
    const UNMATCHED = '(미차감 출고)';

    function _applyOutgoing(map, entriesList, unmatchedRef, deductionsRef) {
        entriesList.forEach(e => {
            let remaining = e.qty;

            if (map[e.lotNo] && map[e.lotNo].qty > 0) {
                const used = Math.min(map[e.lotNo].qty, remaining);
                if (deductionsRef && used > 0) deductionsRef.push({ lotNo: e.lotNo, qty: used });
                map[e.lotNo].qty -= used;
                remaining -= used;
            }
            if (remaining > 0) {
                Object.values(map)
                    .filter(l => l.qty > 0)
                    .sort((x, y) => (x.date || '').localeCompare(y.date || ''))
                    .some(l => {
                        const used = Math.min(l.qty, remaining);
                        if (deductionsRef && used > 0) deductionsRef.push({ lotNo: l.lotNo, qty: used });
                        l.qty -= used;
                        remaining -= used;
                        return remaining <= 0;
                    });
            }
            // 자동 리셋: 차감 못 한 출고는 미차감 부채로 쌓지 않는다.
            // 표시 재고 = 실물 LOT 합만 유지(= 구 미차감 리셋과 동일). unmatchedRef는 쓰지 않음.
            if (remaining > 0 && deductionsRef) {
                deductionsRef.push({ lotNo: UNMATCHED, qty: remaining, autoReset: true });
            }
        });
    }

    function _applyBaseline(map, rec) {
        Object.keys(map).forEach(function (k) { delete map[k]; });
        const nd = normDate(recordStamp(rec) || rec.date);
        // lots[] 가 비어 있으면 재고 0으로 확정
        const list = Array.isArray(rec && rec.lots) ? rec.lots : [];
        if (list.length) {
            list.forEach(function (l) {
                if (!l) return;
                const lotNo = String(l.lotNo || '').trim() || '무표기';
                const qty = _num(l.qty);
                if (qty <= 0) return;
                map[lotNo] = {
                    lotNo: lotNo,
                    qty: qty,
                    date: nd.stamp || String(l.date || ''),
                    supplier: rec.supplier || l.supplier || ''
                };
            });
            return;
        }
        const q = _num(rec && rec.quantity);
        if (q > 0) {
            const lotNo = String((rec && rec.lotNo) || '').trim() || '무표기';
            map[lotNo] = { lotNo: lotNo, qty: q, date: nd.stamp, supplier: (rec && rec.supplier) || '' };
        }
    }

    function _applyIncoming(map, rec, entriesList) {
        const nd = normDate(recordStamp(rec) || rec.date);
        entriesList.forEach(e => {
            if (!map[e.lotNo]) map[e.lotNo] = { lotNo: e.lotNo, qty: 0, date: '', supplier: '' };
            map[e.lotNo].qty += e.qty;
            if (!map[e.lotNo].date || nd.stamp > map[e.lotNo].date) {
                map[e.lotNo].date = nd.stamp;
                map[e.lotNo].supplier = rec.supplier || '';
            }
        });
    }

    // 총 재고 = LOT 잔량(map)의 합만 쓴다. map의 각 LOT은 이미 0 밑으로 안 내려가게
    // 드레인됐으므로(_applyOutgoing) 이 합은 항상 실물 잔량이다. 차감 못 한 출고는
    // 자동 리셋되어 부채로 쌓이지 않으므로 총재고에서 다시 빼지 않는다.
    function _totalFromMap(map, unmatched, writeOff) {
        return Object.values(map).reduce((s, l) => s + l.qty, 0);
    }

    /** 계획 취소 등으로 무효 처리된 기록(type '취소' / cancelled) — 재고 재생에서 완전히 제외한다.
     *  (제외하지 않으면 type이 '출고'가 아니라서 "입고"로 가산되어 재고가 그 수량의 2배로 늘어난다.) */
    // 예외(2026-11-12 사용자 확정): 2026-11-10 이전에 취소된 기록은 이미 실물 재고 기준으로 맞춰져
    // 운영 중이라, 종전 계산(취소 기록이 입고로 가산)을 그대로 유지한다. 11월 10일 이후 취소분만 제외.
    var LEGACY_CANCEL_CUTOFF = '2026-11-10';
    function isCancelledRec(rec) {
        if (!rec || !(rec.cancelled === true || rec.type === '취소')) return false;
        var at = String(rec.cancelledAt || '').slice(0, 10);
        if (at && at < LEGACY_CANCEL_CUTOFF) return false;
        return true;
    }

    function _sortRecords(records) {
        return (records || []).filter(r => !isCancelledRec(r)).slice().sort((a, b) => {
            const sa = recordStamp(a);
            const sb = recordStamp(b);
            return sa.localeCompare(sb)
                // 같은 시각이면 현재고 확정을 마지막에 적용(이전 이동을 덮어씀)
                || ((isStockBaseline(a) ? 1 : 0) - (isStockBaseline(b) ? 1 : 0))
                || ((a.type === '출고' ? 1 : 0) - (b.type === '출고' ? 1 : 0));
        });
    }

    /**
     * 미차감 처리
     * - clear: 오차를 착오로 판단해 소멸 — 미차감 0, 표시 재고는 실물 LOT 합계로 복원(증가 가능)
     * - absorb: 보유 LOT FIFO 차감 + 미차감 소멸 (표시 재고 유지)
     */
    function _applyUnmatchedAction(map, rec, unmatchedRef, writeOffRef) {
        const action = rec && rec.unmatchedAction;
        if (action !== 'clear' && action !== 'absorb') return false;
        const declared = _num(rec && rec.quantity);
        const amount = declared > 0
            ? Math.min(declared, unmatchedRef.value)
            : unmatchedRef.value;
        if (amount <= 0) {
            unmatchedRef.value = 0;
            return true;
        }
        if (action === 'absorb') {
            // 반영은 현재 보유 LOT을 과다출고로 처리해 재고를 0으로 만든다.
            Object.keys(map).forEach(function(k) { delete map[k]; });
            unmatchedRef.value = 0;
            return true;
        }
        // clear: 미차감만 소멸. writeOff로 영구히 깎지 않는다 — 리셋 이후 표시 재고는
        // 실물 LOT 합계 그대로(= 오차가 애초에 없었던 것처럼) 보인다.
        unmatchedRef.value = Math.max(0, unmatchedRef.value - amount);
        return true;
    }

    /**
     * 원장을 시간순으로 재생하며 건별 거래 후 재고·차감 내역을 반환한다.
     * @returns {{ rec, stockBefore, stockAfter, unmatchedAfter, deductions }[]}
     */
    function replaySteps(records) {
        const map = {};
        const corrupted = [];
        const unmatchedRef = { value: 0 };
        const writeOffRef = { value: 0 };
        const steps = [];

        _sortRecords(records).forEach(rec => {
            if (isQtyCorrupted(rec)) corrupted.push(rec);
            const stockBefore = _totalFromMap(map, unmatchedRef.value, writeOffRef.value);
            const deductions = rec.type === '출고' ? [] : null;

            if (isStockBaseline(rec)) {
                _applyBaseline(map, rec);
                unmatchedRef.value = 0;
            } else if (_applyUnmatchedAction(map, rec, unmatchedRef, writeOffRef)) {
                // 미차감 clear/absorb
            } else if (rec.type === '출고') {
                _applyOutgoing(map, entries(rec), unmatchedRef, deductions);
            } else {
                _applyIncoming(map, rec, entries(rec));
            }

            steps.push({
                rec,
                stockBefore,
                stockAfter: _totalFromMap(map, unmatchedRef.value, writeOffRef.value),
                unmatchedAfter: unmatchedRef.value,
                deductions
            });
        });

        return steps;
    }

    /**
     * 원장 기록 목록 → LOT별 잔량 + 총 재고.
     *
     * 차감 규칙: ① 출고가 지정한 LOT에서 먼저 차감 → ② 부족하면 오래된 LOT부터(FIFO)
     *           → ③ 그래도 남으면 자동 리셋(미차감 부채로 쌓지 않음).
     * 표시 재고 = 실물 LOT 잔량 합만. unmatched는 항상 0.
     *
     * 반환: { total, lots:[{lotNo,qty,date,supplier}], unmatched, negatives:[...], corrupted:[...] }
     */
    function lotBalances(records) {
        const map = {};
        const corrupted = [];
        const unmatchedRef = { value: 0 };
        const writeOffRef = { value: 0 };

        _sortRecords(records).forEach(rec => {
            if (isQtyCorrupted(rec)) corrupted.push(rec);

            if (isStockBaseline(rec)) {
                _applyBaseline(map, rec);
                unmatchedRef.value = 0;
            } else if (_applyUnmatchedAction(map, rec, unmatchedRef, writeOffRef)) {
                // 과거 미차감 clear/absorb 기록 호환(신규 출고는 자동 리셋이라 부채가 안 쌓임)
            } else if (rec.type === '출고') {
                _applyOutgoing(map, entries(rec), unmatchedRef, null);
            } else {
                _applyIncoming(map, rec, entries(rec));
            }
        });

        // 자동 리셋 정책: 잔여 미차감 부채는 표시하지 않음
        unmatchedRef.value = 0;
        const unmatched = 0;
        const writeOff = writeOffRef.value;
        const lots = Object.values(map);

        const total = _totalFromMap(map, unmatched, writeOff);
        return { total, lots, unmatched, writeOff, negatives: lots.filter(l => l.qty < 0), corrupted };
    }

    /** 원장 기록 목록 → 총 재고. lotBalances().total 과 항상 같다(LOT 기준, 미차감 제외). */
    function totalStock(records) {
        return lotBalances(records).total;
    }

    /** 도료 원장 LOT 키 — 제조 LOT(prodLot) 우선, 없으면 제조사 LOT, 둘 다 없으면 '무표기' */
    function paintLotKey(rec) {
        return String((rec && (rec.prodLot || rec.lotNo)) || '').trim() || '무표기';
    }

    /**
     * 도료 원장(PAINT_INVENTORY) → materialId별 { total, lots:{ lotKey: qty } }.
     * 도료 기록은 lots[] 없이 prodLot/lotNo + quantity 로 저장되므로 LOT 키를 prodLot 우선으로
     * 맞춘 뒤 lotBalances 로 재생한다. 단순 입고−출고 합산은 보유분을 넘긴 출고까지 빼서
     * 상세 팝업(실물 LOT 잔량)과 숫자가 어긋나므로, 도료 재고는 모두 이 함수로 계산한다.
     * opts.excludeId: 수정 중인 기록을 빼고 계산할 때
     */
    function paintBalances(records, opts) {
        const excludeId = opts && opts.excludeId;
        const byMat = {};
        (records || []).forEach(function (r) {
            if (!r || !r.materialId) return;
            if (excludeId && r.id === excludeId) return;
            (byMat[r.materialId] = byMat[r.materialId] || []).push(r);
        });
        const out = {};
        Object.keys(byMat).forEach(function (mid) {
            const bal = lotBalances(byMat[mid].map(function (r) {
                const key = paintLotKey(r);
                return Object.assign({}, r, {
                    lotNo: key,
                    lots: key !== '무표기' ? [{ lotNo: key, qty: _num(r.quantity) }] : undefined
                });
            }));
            const lots = {};
            bal.lots.forEach(function (l) {
                if (l.lotNo !== UNMATCHED) lots[l.lotNo] = Number(l.qty) || 0;
            });
            out[mid] = { total: bal.total, lots: lots, lotList: bal.lots };
        });
        return out;
    }

    /** 도료 1종의 { total, lots } — 원장이 없으면 0 */
    function paintBalance(records, materialId, opts) {
        if (!materialId) return { total: 0, lots: {}, lotList: [] };
        const mine = (records || []).filter(function (r) { return r && r.materialId === materialId; });
        return paintBalances(mine, opts)[materialId] || { total: 0, lots: {}, lotList: [] };
    }

    return { normDate, stampFor, recordStamp, entries, qtyOf, signedQtyOf, isQtyCorrupted, isStockBaseline, lotBalances, replaySteps, totalStock, UNMATCHED, paintLotKey, paintBalances, paintBalance };
})();
