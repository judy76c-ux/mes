/**
 * 날씨 라우트 (Open-Meteo 프록시 — 인증키 불필요)
 * GET /api/weather?date=YYYY-MM-DD  →  { date, weather, temp, source }
 *
 *  - 최근 60일 이내 : https://api.open-meteo.com/v1/forecast
 *  - 60일 이전      : https://archive-api.open-meteo.com/v1/archive
 *  - 일별 weather_code(WMO) → 날씨 문구, 최저~최고 기온 → "8~17℃"
 *
 * 선택 설정 (api-server/.env) — 없으면 경기도 화성시 남양읍 좌표를 쓴다
 *   WEATHER_LAT=37.21
 *   WEATHER_LON=126.82
 */
const https = require('https');

const TIMEOUT_MS = 8000;
const cache = new Map();   // key → { at, value }

function cfg() {
  return {
    lat: process.env.WEATHER_LAT || '37.21',
    lon: process.env.WEATHER_LON || '126.82'
  };
}

// 한국 표준시 기준 Date (UTC getter 로 읽는다)
function kstNow() { return new Date(Date.now() + 9 * 3600 * 1000); }
function p2(n) { return String(n).padStart(2, '0'); }
function ymdDash(d) { return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()); }

function httpGetText(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: TIMEOUT_MS }, res => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', c => { buf += c; });
      res.on('end', () => resolve(buf));
    });
    req.on('timeout', () => req.destroy(new Error('날씨 서버 응답 시간 초과')));
    req.on('error', reject);
  });
}

// WMO weather_code → 한글
function codeText(c) {
  c = Number(c);
  if (c === 0) return '맑음';
  if (c === 1) return '대체로 맑음';
  if (c === 2) return '구름많음';
  if (c === 3) return '흐림';
  if (c === 45 || c === 48) return '안개';
  if (c >= 51 && c <= 57) return '이슬비';
  if (c === 66 || c === 67) return '진눈깨비';
  if (c >= 61 && c <= 65) return '비';
  if (c >= 71 && c <= 77) return '눈';
  if (c >= 80 && c <= 82) return '소나기';
  if (c === 85 || c === 86) return '눈';
  if (c >= 95 && c <= 99) return '뇌우';
  return '';
}

async function fetchDay(date, todayStr) {
  const c = cfg();
  const diffDays = Math.round((Date.parse(todayStr) - Date.parse(date)) / 86400000);
  const base = diffDays > 60 ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
  const url = `${base}?latitude=${encodeURIComponent(c.lat)}&longitude=${encodeURIComponent(c.lon)}`
    + '&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=Asia%2FSeoul'
    + `&start_date=${date}&end_date=${date}`;
  const text = await httpGetText(url);
  let json;
  try { json = JSON.parse(text); } catch (e) {
    throw new Error('날씨 응답 오류: ' + text.replace(/\s+/g, ' ').slice(0, 140));
  }
  if (json.error) throw new Error('날씨 서버 오류: ' + (json.reason || 'unknown'));
  const d = json.daily;
  if (!d || !d.time || !d.time.length || d.temperature_2m_max[0] == null) {
    const e = new Error('해당 날짜의 날씨 자료가 아직 없습니다.');
    e.status = 404;
    throw e;
  }
  const max = Math.round(d.temperature_2m_max[0]);
  const min = Math.round(d.temperature_2m_min[0]);
  return {
    weather: codeText(d.weather_code[0]),
    temp: min + '~' + max + '℃',
    source: 'Open-Meteo 일별 자료 (최저~최고 기온)'
  };
}

module.exports = function registerWeatherRoutes(app) {
  app.get('/api/weather', async (req, res) => {
    try {
      const date = String(req.query.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'date=YYYY-MM-DD 형식이 필요합니다.' });

      const now = kstNow();
      const today = ymdDash(now);
      if (date > today) return res.status(400).json({ error: '미래 날짜의 날씨는 불러올 수 없습니다.' });

      const isToday = date === today;
      const hit = cache.get(date);
      if (hit && (!isToday || Date.now() - hit.at < 30 * 60 * 1000)) return res.json(Object.assign({ date }, hit.value));

      const value = await fetchDay(date, today);
      cache.set(date, { at: Date.now(), value });
      res.json(Object.assign({ date }, value));
    } catch (err) {
      console.error('[weather]', err.message);
      res.status(err.status || 502).json({ error: err.message });
    }
  });
};
