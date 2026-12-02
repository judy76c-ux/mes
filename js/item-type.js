/**
 * 품목구분(itemType) 공용 유틸 — A/S품 표기·판정의 단일 기준
 *
 * 저장·표시 모두 'A/S품' 하나로 통일한다. 예전 표기('A/S', 'A/S용', 'AS', 'AS용')는
 * 읽을 때만 받아들이고(isAs/norm), 새로 저장하는 값은 항상 ItemType.AS 를 쓴다.
 * 화면마다 따로 'A/S' 문자열을 비교하거나 startsWith('A') 로 판정하지 않는다.
 * (scripts/verify-as-labels.js 가 이 규칙을 검사한다.)
 */
const ItemType = (function () {
    const AS = 'A/S품';
    const AS_RE = /^A\s*\/?\s*S\s*(품|용)?$/i;

    /** 값이 A/S 계열(A/S품, A/S, A/S용, AS, AS용)인지 */
    function isAs(value) {
        const s = String(value == null ? '' : value).trim();
        return !!s && AS_RE.test(s);
    }

    /** A/S 계열 표기는 'A/S품'으로, 그 외는 앞뒤 공백만 정리해 돌려준다 */
    function norm(value) {
        const s = String(value == null ? '' : value).trim();
        return AS_RE.test(s) ? AS : s;
    }

    /** 제품/자재/도료 등 itemType 필드를 가진 레코드가 A/S품인지 */
    function recordIsAs(record) {
        return !!record && isAs(record.itemType);
    }

    return { AS, isAs, norm, recordIsAs };
})();
