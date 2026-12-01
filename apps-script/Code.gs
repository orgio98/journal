/**
 * 여백의 기록 — 네이버 캘린더 iCal 프록시 (Google Apps Script 웹앱)
 *
 * 브라우저는 CORS 때문에 네이버 iCal 주소를 직접 읽을 수 없어 이 스크립트가 대신 가져옵니다.
 *
 * 설치
 *  1. script.google.com 새 프로젝트에 이 파일 내용을 붙여넣기
 *  2. 아래 setup() 안의 ICAL_URLS 에 네이버 캘린더 iCal 주소(여러 개 가능) 입력 → setup 1회 실행
 *     실행 로그에 표시되는 ACCESS_KEY 를 복사해 둡니다.
 *  3. 배포 > 새 배포 > 유형: 웹 앱
 *       - 실행 사용자: 나
 *       - 액세스 권한: 모든 사용자   (접근 키로 보호됨)
 *  4. 생성된 …/exec URL 과 ACCESS_KEY 를 앱 ⚙️ 설정의 '네이버 캘린더'에 입력
 *
 * 이후 iCal 주소를 바꾸려면 setup() 을 수정해 다시 실행하면 됩니다(재배포 불필요).
 * 코드 자체를 수정했다면 '배포 관리 > 편집 > 새 버전'으로 재배포해야 반영됩니다.
 */

function setup() {
  const ICAL_URLS = [
    '여기에_네이버_캘린더_iCal_주소_입력',
    // '두번째_캘린더_iCal_주소 (선택)',
  ];
  const props = PropertiesService.getScriptProperties();
  const urls = ICAL_URLS.map(u => String(u).trim()).filter(u => /^(https?|webcal):\/\//i.test(u));
  if (!urls.length) throw new Error('ICAL_URLS 에 iCal 주소를 입력하세요.');
  props.setProperty('ICAL_URLS', JSON.stringify(urls));
  let key = props.getProperty('ACCESS_KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '').slice(0, 24);
    props.setProperty('ACCESS_KEY', key);
  }
  clearCache_();
  Logger.log('캘린더 %s개 저장 완료', urls.length);
  Logger.log('ACCESS_KEY = %s  (앱 설정에 입력하세요)', key);
}

/** 접근 키를 새로 발급(기존 키 폐기) */
function rotateAccessKey() {
  const key = Utilities.getUuid().replace(/-/g, '').slice(0, 24);
  PropertiesService.getScriptProperties().setProperty('ACCESS_KEY', key);
  Logger.log('새 ACCESS_KEY = %s', key);
}

const CACHE_PREFIX = 'ICS_V2_';
const CACHE_TTL = 300;          // 5분
const CHUNK = 90000;            // CacheService 값 한도(100KB) 미만으로 분할

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    const props = PropertiesService.getScriptProperties();
    const key = props.getProperty('ACCESS_KEY');
    if (key && p.key !== key) return json_({ ok: false, error: '접근 키가 올바르지 않습니다.' });

    const urls = JSON.parse(props.getProperty('ICAL_URLS') || '[]');
    if (!urls.length) return json_({ ok: false, error: 'setup()을 먼저 실행해 iCal 주소를 저장하세요.' });

    if (p.force !== '1') {
      const cached = getCache_();
      if (cached) return text_(cached);
    }

    const reqs = urls.map(u => ({
      url: u.replace(/^webcal:\/\//i, 'https://'),
      method: 'get',
      followRedirects: true,
      muteHttpExceptions: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; YeobaekJournal/4.0)' }
    }));
    const responses = UrlFetchApp.fetchAll(reqs);

    const parts = [];
    const warnings = [];
    responses.forEach((res, i) => {
      const code = res.getResponseCode();
      const body = res.getContentText('UTF-8');
      if (code >= 200 && code < 300 && body.indexOf('BEGIN:VCALENDAR') >= 0) parts.push(body.trim());
      else warnings.push(`캘린더 ${i + 1}: HTTP ${code}`);
    });

    if (!parts.length) {
      return json_({ ok: false, error: `iCal을 가져오지 못했습니다 (${warnings.join(', ')}). iCal 주소를 확인하세요.` });
    }
    if (warnings.length) {
      // 앱이 X-YEOBAEK-WARNING 을 읽어 설정 화면에 표시
      parts.push(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//yeobaek//proxy//KO',
        ...warnings.map(w => 'X-YEOBAEK-WARNING:' + w.replace(/[\r\n]/g, ' ')), 'END:VCALENDAR'].join('\r\n'));
    }
    const out = parts.join('\r\n');
    putCache_(out);
    return text_(out);
  } catch (err) {
    return json_({ ok: false, error: (err && err.message) || String(err) });
  }
}

/* 캐시: 한글은 UTF-8 3바이트라 문자 수가 아니라 바이트 기준으로 분할해야 함
   (기존 코드는 95,000자 기준이라 큰 캘린더에서 cache.put 예외 → 전체 요청 실패) */
function putCache_(text) {
  try {
    const gz = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(text, 'text/plain')).getBytes());
    const n = Math.ceil(gz.length / CHUNK);
    if (n > 50) return; // 너무 크면 캐시하지 않음
    const map = {};
    for (let i = 0; i < n; i++) map[CACHE_PREFIX + i] = gz.slice(i * CHUNK, (i + 1) * CHUNK);
    map[CACHE_PREFIX + 'N'] = String(n);
    CacheService.getScriptCache().putAll(map, CACHE_TTL);
  } catch (e) { /* 캐시 실패는 무시 */ }
}

function getCache_() {
  try {
    const c = CacheService.getScriptCache();
    const n = parseInt(c.get(CACHE_PREFIX + 'N') || '0', 10);
    if (!n) return null;
    const keys = [];
    for (let i = 0; i < n; i++) keys.push(CACHE_PREFIX + i);
    const got = c.getAll(keys);
    let gz = '';
    for (const k of keys) { if (!got[k]) return null; gz += got[k]; }
    const blob = Utilities.newBlob(Utilities.base64Decode(gz), 'application/x-gzip');
    return Utilities.ungzip(blob).getDataAsString('UTF-8');
  } catch (e) { return null; }
}

function clearCache_() {
  const c = CacheService.getScriptCache();
  c.remove(CACHE_PREFIX + 'N');
}

function text_(s) { return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.TEXT); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
