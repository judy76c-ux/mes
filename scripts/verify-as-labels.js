// A/S 표기 회귀 검사: A/S 품목구분은 'A/S품' 하나로만 저장·표시하고, 판정은 ItemType.isAs 로만 한다.
// 사용: node scripts/verify-as-labels.js   (위반이 있으면 종료 코드 1)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'js');
const SKIP_FILES = new Set(['item-type.js', 'production_mgmt.js', 'injection.js']); // 앞의 것은 정의 파일, 나머지 둘은 로드되지 않는 죽은 코드
const RULES = [
    { re: /(['"`])A\/S\1/, msg: "'A/S' 문자열 — ItemType.AS / ItemType.isAs 를 쓴다" },
    { re: /(['"`])A\/S용\1|(['"`])AS용\2|(['"`])AS\3/, msg: "'A/S용'/'AS' 문자열 — ItemType.AS / ItemType.isAs 를 쓴다" },
    { re: /startsWith\(\s*['"]A['"]\s*\)/, msg: "startsWith('A') 판정 — ItemType.isAs 를 쓴다" },
    { re: /indexOf\(\s*['"]A\/S['"]\s*\)|includes\(\s*['"]A\/S['"]\s*\)/, msg: "'A/S' 부분 문자열 판정 — ItemType.isAs 를 쓴다" },
    { re: /itemType\s*(===|!==|==|!=)\s*['"]A\/S품['"]/, msg: "itemType 를 'A/S품' 과 직접 비교 — 옛 표기를 놓친다. ItemType.isAs 를 쓴다" },
    { re: />A\/S<\/span>|>A\/S용<\/span>/, msg: "배지 문구는 'A/S품' 으로 표기한다" }
];

function walk(dir, out) {
    for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        const st = fs.statSync(p);
        if (st.isDirectory()) { if (name !== 'vendor') walk(p, out); }
        else if (name.endsWith('.js') && !SKIP_FILES.has(name)) out.push(p);
    }
    return out;
}

let bad = 0;
for (const file of walk(ROOT, [])) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '');   // 주석은 제외
        for (const r of RULES) {
            if (r.re.test(code)) {
                bad++;
                console.log(`${path.relative(path.join(__dirname, '..'), file)}:${i + 1}  ${r.msg}\n    ${line.trim().slice(0, 140)}`);
            }
        }
    });
}
console.log(bad ? `\n위반 ${bad}건` : 'A/S 표기 검사 통과');
process.exit(bad ? 1 : 0);
