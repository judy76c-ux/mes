/**
 * 기상청 날씨 라우트 (공공데이터포털 기상청 API 프록시)
 * GET /api/weather?date=YYYY-MM-DD  →  { date, weather, temp, source }
 *
 *  - 오늘 : 초단기실황(기온·강수형태) + 초단기예보(하늘상태)   — 격자(KMA_NX, KMA_NY)
 *  - 지난 날 : 종관기상관측(ASOS) 일자료(평균기온·강수량·전운량) — 관측지점(KMA_ASOS_STN)
 *
 * 서버 .env 설정 (api-server/.env)
 *   KMA_SERVICE_KEY=공공데이터포털에서 발급받은 일반 인증키 (Encoding/Decoding 어느 쪽이든 가능)
 *   KMA_NX=57  KMA_NY=119        # 공장 위치 격자 좌표 (기본: 경기도 화성시 남양읍)
 *   KMA_ASOS_STN=119            # 가까운 ASOS 관측지점 번호 (기본: 수원)
 *
 * 필요한 공공데이터포털 활용신청:
 *   - 기상청_단기예보 ((구)_동네예보) 조회서비스  (초단기실황/초단기예보)
 *   - 기상청_지상(종관, ASOS) 일자료 조회서비스
 */
const https = require('https');

const KMA_BASE = 'https://apis.data.go.kr/1360000';
const TIMEOUT_MS = 8000;
const cache = new Map();   // key → { at, value }

function cfg() {
  return {
    key: (process.env.KMA_SERVICE_KEY || '').trim(),
    nx: process.env.KMA_NX || '57',
    ny: process.env.KMA_NY || '119',
    stn: process.env.KMA_ASOS_STN || '119'
  };
}

// 한국 표준시 기준 Date (UTC getter 로 읽는다)
function kstNow() { return new Date(Date.now() + 9 * 3600 * 1000); }
function p2(n) { return String(n).padStart(2, '0'); }
function ymd(d) { return d.getUTCFullYear() + p2(d.getUTCMonth() + 1) + p2(d.getUTCDate()); }
function ymdDash(d) { return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()); }

function httpGetText(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: TIMEOUT_MS }, res => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', c => { buf += c; });
      res.on('end', () => resolve(buf));
    });
    req.on('timeout', () => req.destroy(new Error('기상청 서버 응답 시간 초과')));
    req.on('error', reject);
  });
}

async function callKma(service, op, params) {
  const c = cfg();
  const key = c.key.includes('%') ? c.key : encodeURIComponent(c.key);   // 인코딩 키/디코딩 키 모두 허용
  const qs = Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&');
  const text = await httpGetText(`${KMA_BASE}/${service}/${op}?serviceKey=${key}&dataType=JSON&${qs}`);
  let json;
  try { json = JSON.parse(text); } catch (e) {
    throw new Error('기상청 응답 오류: ' + text.replace(/\s+/g, ' ').slice(0, 140));
  }
  const head = json.response && json.response.header;
  if (!head || head.resultCode !== '00') {
    throw new Error('기상청 오류: ' + ((head && head.resultMsg) || 'unknown') + (head ? ' (' + head.resultCode + ')' : ''));
  }
  const items = json.response.body && json.response.body.items;
  const list = items && items.item;
  return Array.isArray(list) ? list : (list ? [list] : []);
}

const PTY = { 1: '비', 2: '비/눈', 3: '눈', 5: '빗방울', 6: '빗방울/눈날림', 7: '눈날림' };
const SKY = { 1: '맑음', 3: '구름많음', 4: '흐림' };

async function todayWeather() {
  const c = cfg();
  const now = kstNow();

  // 초단기실황: 매시 정각 기준, 40분 이후 제공
  const t1 = new Date(now.getTime() - (now.getUTCMinutes() < 40 ? 3600 * 1000 : 0));
  const ncst = await callKma('VilageFcstInfoService_2.0', 'getUltraSrtNcst', {
    numOfRows: 20, pageNo: 1, base_date: ymd(t1), base_time: p2(t1.getUTCHours()) + '00', nx: c.nx, ny: c.ny
  });
  const obs = {};
  ncst.forEach(i => { obs[i.category] = i.obsrValue; });
  const temp = obs.T1H != null ? Number(obs.T1H) : null;
  const pty = Number(obs.PTY || 0);

  let weather = PTY[pty] || '';
  if (!weather) {
    // 강수 없음 → 초단기예보의 하늘상태. 실패해도 기온은 돌려준다.
    try {
      const t2 = new Date(now.getTime() - (now.getUTCMinutes() < 45 ? 3600 * 1000 : 0));
      const fc = await callKma('VilageFcstInfoService_2.0', 'getUltraSrtFcst', {
        numOfRows: 60, pageNo: 1, base_date: ymd(t2), base_time: p2(t2.getUTCHours()) + '30', nx: c.nx, ny: c.ny
      });
      const sky = fc.filter(i => i.category === 'SKY').sort((a, b) => String(a.fcstTime).localeCompare(String(b.fcstTime)))[0];
      if (sky) weather = SKY[Number(sky.fcstValue)] || '';
    } catch (e) { /* 하늘상태 생략 */ }
  }
  return { weather, temp: temp == null ? '' : temp + '℃', source: '기상청 초단기실황(현재 관측)' };
}

async function pastWeather(dateStr) {
  const c = cfg();
  const d = dateStr.replace(/-/g, '');
  const rows = await callKma('AsosDalyInfoService', 'getWthrDataList', {
    numOfRows: 10, pageNo: 1, dataCd: 'ASOS', dateCd: 'DAY', startDt: d, endDt: d, stnIds: c.stn
  });
  const r = rows[0];
  if (!r) {
    const e = new Error('해당 날짜의 관측 자료가 아직 없습니다. (ASOS 일자료는 보통 다음 날 오전에 제공됩니다)');
    e.status = 404;
    throw e;
  }
  const rain = Number(r.sumRn || 0);
  const tca = r.avgTca === '' || r.avgTca == null ? null : Number(r.avgTca);
  let weather = '';
  if (rain > 0) weather = '비';
  else if (tca != null) weather = tca <= 3 ? '맑음' : (tca <= 7 ? '구름많음' : '흐림');
  const temp = r.avgTa === '' || r.avgTa == null ? '' : Number(r.avgTa) + '℃';
  return { weather, temp, source: '기상청 ASOS 일자료(' + (r.stnNm || c.stn) + ' 평균기온)' };
}

module.exports = function registerWeatherRoutes(app) {
  app.get('/api/weather', async (req, res) => {
    try {
      const date = String(req.query.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'date=YYYY-MM-DD 형식이 필요합니다.' });
      if (!cfg().key) return res.status(503).json({ error: '서버에 KMA_SERVICE_KEY(기상청 인증키)가 설정되지 않았습니다.' });

      const now = kstNow();
      const today = ymdDash(now);
      if (date > today) return res.status(400).json({ error: '미래 날짜의 날씨는 불러올 수 없습니다.' });

      const isToday = date === today;
      const key = isToday ? 'today:' + ymd(now) + p2(now.getUTCHours()) : 'past:' + date;
      const hit = cache.get(key);
      if (hit && (!isToday || Date.now() - hit.at < 10 * 60 * 1000)) return res.json(Object.assign({ date }, hit.value));

      const value = isToday ? await todayWeather() : await pastWeather(date);
      cache.set(key, { at: Date.now(), value });
      res.json(Object.assign({ date }, value));
    } catch (err) {
      console.error('[weather]', err.message);
      res.status(err.status || 502).json({ error: err.message });
    }
  });
};
