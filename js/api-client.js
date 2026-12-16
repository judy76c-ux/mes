/**
 * MES API 클라이언트
 * Express API 서버 → MariaDB 연동 레이어
 */

const ApiClient = (function() {
  const API_BASE_LS_KEY = '__mes_api_base__';
  const DEFAULT_FILE_API_BASE = 'http://192.168.10.2:3000';

  // API 서버 주소 결정 우선순위:
  //   1) window.__MES_API_BASE__ override
  //   2) localStorage __mes_api_base__
  //   3) HTTP/HTTPS 접속 시 → 같은 호스트의 :3000 포트
  //   4) file:// 직접 열기 → DEFAULT_FILE_API_BASE (192.168.10.2:3000)
  function resolveApiBase() {
    try {
      const saved = window.__MES_API_BASE__;
      if (saved && String(saved).trim()) return String(saved).trim().replace(/\/$/, '');
    } catch (e) {}

    try {
      const lsBase = localStorage.getItem(API_BASE_LS_KEY);
      if (lsBase && lsBase.trim()) return lsBase.trim().replace(/\/$/g, '');
    } catch (e) {}

    if (typeof location !== 'undefined' && location.protocol) {
      // file:// — hostname 없음(빈 문자열)이므로 protocol만으로 판별
      if (location.protocol === 'file:') {
        return DEFAULT_FILE_API_BASE;
      }
      if (location.protocol === 'http:' || location.protocol === 'https:') {
        const h = location.hostname;
        if (h) return `${location.protocol}//${h}:3000`;
      }
    }
    return '';
  }

  function getApiBase() {
    return resolveApiBase();
  }

  // 타임아웃이 있는 fetch (기본 10초)
  async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(method, path, body, timeoutMs) {
    const API_BASE = getApiBase();
    if (!API_BASE) {
      throw new Error('API 서버 주소가 설정되지 않았습니다. 관리/설정 > 시스템 탭에서 API 서버 URL을 입력하세요.');
    }
    const options = {
      method,
      headers: { 'Content-Type': 'application/json' }
    };
    if (body !== undefined) options.body = JSON.stringify(body);

    let res;
    try {
      res = await fetchWithTimeout(API_BASE + path, options, timeoutMs);
    } catch (e) {
      // AbortError → 타임아웃, TypeError → 네트워크 오류 (Failed to fetch)
      if (e.name === 'AbortError') {
        throw new Error(`API 서버 응답 시간 초과 (${API_BASE})`);
      }
      throw new Error(`API 서버 연결 실패 (${API_BASE}) — 서버가 실행 중이고 같은 네트워크에 있는지 확인하세요.`);
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(`API 오류 [${method} ${path}]: ${err.error || res.statusText}`);
    }
    return res.json();
  }

  function _noteSuccessfulMutation(storeName) {
    if (typeof Storage !== 'undefined' && typeof Storage.noteExternalMutation === 'function') {
      Storage.noteExternalMutation(storeName || '');
    }
    // 새 MES 창에서 저장한 데이터는 원래 창의 메모리 캐시에도 반영돼야 한다.
    // API 성공 후에만 알리고, 설정 등 스토어가 특정되지 않은 변경은 제외한다.
    if (!storeName || typeof window === 'undefined') return;
    try {
      if (!window.opener || window.opener.closed) return;
      const origin = window.location.origin;
      window.opener.postMessage(
        { type: 'mes:store-mutated', store: storeName },
        origin === 'null' ? '*' : origin
      );
    } catch (e) { /* 독립 창이나 다른 출처의 부모 창은 무시 */ }
  }

  // 헬스체크 (init 대용) — 5초 타임아웃
  async function init() {
    const result = await request('GET', '/health', undefined, 5000);
    if (result.status !== 'ok') throw new Error('API 서버 응답 이상');
    console.log('✅ API 서버 연결 성공:', result.timestamp);
  }

  async function getDashboardSummary(date) {
    const query = date ? `?date=${encodeURIComponent(date)}` : '';
    return request('GET', `/api/dashboard/summary${query}`, undefined, 10000);
  }

  // 전체 조회
  // options.lite: 사진 필드를 뺀 목록 (서버 PHOTO_FIELDS 대상 스토어만 적용, 그 외는 무시)
  async function getAll(storeName, options) {
    const query = options && options.lite ? '?lite=1' : '';
    return request('GET', `/api/docs/${storeName}${query}`, undefined, 60000);
  }

  // 단건 조회 (lite 목록에서 빠진 사진·원문까지 전체)
  async function getById(storeName, id) {
    return request('GET', `/api/docs/${storeName}/${encodeURIComponent(id)}`, undefined, 30000);
  }

  // 단건 저장 (upsert)
  async function save(storeName, data) {
    if (!data.id) throw new Error('id 필드 필요');
    const result = await request('PUT', `/api/docs/${storeName}/${data.id}`, data);
    _noteSuccessfulMutation(storeName);
    return result;
  }

  // 배치 저장
  async function saveAll(storeName, dataArray) {
    const result = await request('POST', `/api/docs/${storeName}/bulk`, { rows: dataArray });
    _noteSuccessfulMutation(storeName);
    return result;
  }

  // 삭제
  async function remove(storeName, id) {
    const result = await request('DELETE', `/api/docs/${storeName}/${id}`);
    _noteSuccessfulMutation(storeName);
    return result;
  }

  // 기상청 날씨/기온 (서버 프록시)
  async function getWeather(date) {
    return request('GET', `/api/weather?date=${encodeURIComponent(date)}`, undefined, 15000);
  }

  // 설정 조회
  async function getConfig(key) {
    return request('GET', `/api/config/${key}`);
  }

  // 설정 저장
  async function setConfig(key, value) {
    const result = await request('PUT', `/api/config/${key}`, value);
    _noteSuccessfulMutation('');
    return result;
  }

  async function getBackupConfig() {
    return request('GET', '/api/backups/config');
  }

  async function saveBackupConfig(config) {
    const result = await request('PUT', '/api/backups/config', config);
    _noteSuccessfulMutation('');
    return result;
  }

  async function listBackups() {
    return request('GET', '/api/backups');
  }

  async function createBackup() {
    return request('POST', '/api/backups');
  }

  async function cleanupBackups() {
    return request('POST', '/api/backups/cleanup');
  }

  async function deleteBackup(fileName) {
    return request('DELETE', `/api/backups/${encodeURIComponent(fileName)}`);
  }

  function backupDownloadUrl(fileName) {
    return `${getApiBase()}/api/backups/${encodeURIComponent(fileName)}`;
  }

  async function restoreBackup(fileName) {
    return request('POST', `/api/backups/${encodeURIComponent(fileName)}/restore`, {}, 60000);
  }

  // 로봇 프로그램(JBI) 원본 파일 저장 위치·상태 (관리/설정 > 시스템)
  async function getRobotFileStatus() {
    return request('GET', '/api/robot-files/status');
  }

  async function getNasConfig() {
    return request('GET', '/api/nas-config');
  }

  async function saveNasConfig(config) {
    const result = await request('PUT', '/api/nas-config', config);
    _noteSuccessfulMutation('');
    return result;
  }

  async function listNasBackups() {
    return request('GET', '/api/nas-backups');
  }

  function nasBackupDownloadUrl(fileName) {
    return `${getApiBase()}/api/nas-backups/${encodeURIComponent(fileName)}`;
  }

  async function copyNasToLocal(fileName) {
    return request('POST', `/api/nas-backups/${encodeURIComponent(fileName)}/copy-to-local`, {});
  }

  async function restoreNasBackup(fileName) {
    return request('POST', `/api/nas-backups/${encodeURIComponent(fileName)}/restore`, {}, 60000);
  }

  // 시스템 상태 정보 조회
  async function getSystemInfo() {
    return request('GET', '/api/system', undefined, 8000);
  }

  // 사진 업로드: base64 data URL → NAS 서버 저장, URL 반환
  function dataUrlToFile(dataUrl, filename) {
    const parts = String(dataUrl || '').split(',');
    const meta = parts[0] || '';
    const base64 = parts[1] || '';
    const mime = (meta.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], filename, { type: mime, lastModified: Date.now() });
  }

  function compressImageFile(file, options = {}) {
    const maxSize = options.maxSize || 1280;
    const quality = options.quality || 0.72;
    if (!file || !String(file.type || '').startsWith('image/')) return Promise.resolve(file);
    if (/image\/gif/i.test(file.type || '')) return Promise.resolve(file);
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = function(e) {
        const img = new Image();
        img.onload = function() {
          try {
            const ratio = Math.min(1, maxSize / Math.max(img.width || 1, img.height || 1));
            const w = Math.max(1, Math.round((img.width || 1) * ratio));
            const h = Math.max(1, Math.round((img.height || 1) * ratio));
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d', { alpha: false });
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            const dataUrl = canvas.toDataURL('image/jpeg', quality);
            const baseName = String(file.name || 'photo').replace(/\.[^.]+$/, '');
            const compressed = dataUrlToFile(dataUrl, `${baseName}_compressed.jpg`);
            resolve(compressed.size < file.size ? compressed : file);
          } catch (err) {
            resolve(file);
          }
        };
        img.onerror = () => resolve(file);
        img.src = e.target.result;
      };
      reader.onerror = () => resolve(file);
      reader.readAsDataURL(file);
    });
  }

  async function uploadPhoto(file, subdir, options = {}) {
    const uploadFile = await compressImageFile(file, options);
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = async function(e) {
        try {
          const dataUrl = e.target.result; // "data:image/jpeg;base64,..."
          const commaIdx = dataUrl.indexOf(',');
          const base64 = dataUrl.slice(commaIdx + 1);
          const contentType = options.forceContentType || dataUrl.slice(5, commaIdx).split(';')[0];
          const ext = String(uploadFile.name || file.name || 'jpg').split('.').pop().toLowerCase();
          const safeName = options.filename
            ? String(options.filename)
            : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
          // 자동 YYYY-MM 폴더 추가 (옵션으로 끌 수 있음)
          const baseSub = subdir || 'misc';
          const fullSubdir = options.noAutoYearMonth
            ? baseSub
            : `${baseSub}/${new Date().toISOString().slice(0, 7)}`;
          const result = await request('POST', '/api/photos', {
            subdir: fullSubdir,
            filename: safeName,
            data: base64,
            contentType
          }, 30000);
          resolve(result.url);
        } catch (err) {
          reject(err);
        }
      };
      reader.onerror = () => reject(new Error('파일 읽기 실패'));
      reader.readAsDataURL(uploadFile);
    });
  }

  function photoUrl(relUrl) {
    if (!relUrl) return '';
    if (relUrl.startsWith('http') || relUrl.startsWith('data:')) return relUrl;
    return (getApiBase() || '') + relUrl;
  }

  // 텔레그램 발송: recipients = [{ chatId, name }]
  async function sendNotify(templateCode, recipients, templateParams) {
    const params = templateParams || {};
    return request('POST', '/api/notify', {
      templateCode,
      templateKey: params.templateKey || templateCode,
      count: params.count,
      extraInfo: params.extraInfo,
      title: params.title,
      body: params.body,
      senderName: params.senderName,
      recipients,
      templateParams: params
    }, 20000);
  }

  // Slack 발송 (쪽지 미러): audience 'all'은 채널, 'role'·'user'는 DM. targets = [{ slackId, name }]
  async function sendSlackNotify(payload) {
    return request('POST', '/api/notify/slack', payload || {}, 30000);
  }

  // 알림 설정 확인
  async function checkNotifyConfig() {
    return request('GET', '/api/notify/config', undefined, 5000);
  }

  // 텔레그램 연결 테스트 (등록 Chat ID로 실제 메시지 발송)
  async function testNotifyConnection(payload) {
    return request('POST', '/api/notify/test', payload || {}, 20000);
  }

  // Slack 테스트 (slackId로 DM, 채널에 실제 메시지 1건 발송)
  async function testSlackConnection(payload) {
    return request('POST', '/api/notify/slack/test', payload || {}, 20000);
  }

  async function deletePhoto(relUrl) {
    return request('DELETE', '/api/photos', { url: relUrl });
  }

  async function mkdirPhotos(subdirs) {
    return request('POST', '/api/photos/mkdirs', { subdirs });
  }

  async function getPhotosStats(subdirs) {
    return request('POST', '/api/photos/stats', { subdirs });
  }

  // API 서버 주소 반환 (에러 메시지·UI 표시용)
  function getBase() { return getApiBase(); }

  return {
    init, getAll, getById, getDashboardSummary, getWeather, save, saveAll, remove, getConfig, setConfig,
    getBackupConfig, saveBackupConfig, listBackups, createBackup,
    cleanupBackups, deleteBackup, backupDownloadUrl, restoreBackup,
    getRobotFileStatus,
    getNasConfig, saveNasConfig,
    listNasBackups, nasBackupDownloadUrl, copyNasToLocal, restoreNasBackup,
    getSystemInfo,
    uploadPhoto, deletePhoto, photoUrl, mkdirPhotos, getPhotosStats,
    sendNotify, sendSlackNotify, checkNotifyConfig, testNotifyConnection, testSlackConnection,
    getBase
  };
})();
