// 여백의 기록 v4 — 노션 스타일 다이어리 · 방문장소 아카이브 · 캘린더 일정 통합
import { parseICS, expandEvents, indexByDate, localDateKey, addDaysKey } from './ics.js';
import { store } from './store.js';
import {
  SCHEMA, CATEGORIES, REVISIT, MOODS, rid, newPhotoId, isEmptyDiary, diaryPlainText, diaryPhotoIds,
  referencedPhotoIds, mergeMaps, pruneTombstones, convertLegacy
} from './model.js';
import { GitHubRepo, SyncError, fetchLegacyGist } from './sync.js';
import { readExifFromFile, groupVisits } from './exif.js';
import { eventsInRange, normalizeEvent, buildICS, ALARMS_TIMED, ALARMS_ALLDAY, alarmLabel } from './events.js';

const APP_VERSION = '4.3.1';
const LEGACY_DATA_KEY = 'yeobaek_unified_journal_v3';
const LEGACY_CFG_KEY = 'yeobaek_unified_cfg_v3';
const NAVER_TTL = 30 * 60 * 1000;

const COVERS = [
  'linear-gradient(120deg, #E0C3FC 0%, #8EC5FC 100%)',
  'linear-gradient(120deg, #F6D365 0%, #FDA085 100%)',
  'linear-gradient(120deg, #D4FC79 0%, #96E6A1 100%)',
  'linear-gradient(120deg, #A1C4FD 0%, #C2E9FB 100%)',
  'linear-gradient(120deg, #FBC2EB 0%, #A6C1EE 100%)',
  'linear-gradient(120deg, #E2E8F0 0%, #CBD5E1 100%)',
  'linear-gradient(120deg, #FFECD2 0%, #FCB69F 100%)',
  'linear-gradient(120deg, #2F3437 0%, #52585C 100%)'
];
const ICONS = ['🌿', '☕', '🎼', '📖', '✈️', '🏛️', '🍽️', '✨', '🌙', '☀️', '🌧️', '❄️', '🌸', '🍂', '🎬', '🎨',
  '🏃', '🧘', '💼', '🎉', '💌', '🛍️', '🚗', '🏠', '🐾', '🍰', '🍷', '⛰️', '🌊', '📷', '🎧', '📝'];

const BLOCK_TYPES = [
  { type: 'text', label: '텍스트', ico: 'Aa', desc: '일반 문단', keys: 'text 텍스트 본문 문단' },
  { type: 'h1', label: '제목 1', ico: 'H1', desc: '# + 스페이스', keys: 'h1 제목 heading' },
  { type: 'h2', label: '제목 2', ico: 'H2', desc: '## + 스페이스', keys: 'h2 소제목 제목' },
  { type: 'bullet', label: '글머리 목록', ico: '•', desc: '- + 스페이스', keys: 'bullet list 목록 리스트 글머리' },
  { type: 'todo', label: '할 일', ico: '☑', desc: '[] + 스페이스', keys: 'todo 할일 할 일 체크' },
  { type: 'quote', label: '인용', ico: '❝', desc: '> + 스페이스', keys: 'quote 인용' },
  { type: 'callout', label: '콜아웃', ico: '💡', desc: '강조 상자', keys: 'callout 콜아웃 강조 메모' },
  { type: 'divider', label: '구분선', ico: '—', desc: '--- 입력', keys: 'divider hr 구분선 선' },
  { type: 'photo', label: '사진', ico: '📷', desc: '사진 첨부(여러 장)', keys: 'photo image 사진 이미지' },
  { type: 'place', label: '방문장소', ico: '📍', desc: '장소 카드 삽입', keys: 'place 장소 방문' },
  { type: 'event', label: '캘린더 일정', ico: '📅', desc: '이 날의 일정 삽입', keys: 'event 일정 캘린더 구글 갤럭시 네이버' }
];
const TEXTUAL = new Set(['text', 'h1', 'h2', 'bullet', 'todo', 'quote', 'callout']);
const PLACEHOLDER = {
  text: "내용을 입력하거나 '/'로 블록 선택", h1: '제목 1', h2: '제목 2', bullet: '목록',
  todo: '할 일', quote: '인용', callout: '강조할 내용'
};
const DOW = ['일', '월', '화', '수', '목', '금', '토'];

/* ───────────────────────── 유틸 ───────────────────────── */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayKey = () => localDateKey(Date.now());
const parts = (k) => { const [y, m, d] = k.split('-').map(Number); return { y, m, d, dow: new Date(y, m - 1, d).getDay() }; };
const fmtShort = (k) => { const p = parts(k); return `${p.m}월 ${p.d}일 (${DOW[p.dow]})`; };
const fmtLong = (k) => { const p = parts(k); return `${p.y}년 ${p.m}월 ${p.d}일 ${DOW[p.dow]}요일`; };
const catIdx = (c) => Math.max(0, CATEGORIES.indexOf(c));
const normName = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
const stars = (n) => n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const supportsFieldSizing = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('field-sizing', 'content');

function ago(ms) {
  if (!ms) return '없음';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return '방금 전';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}
function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad|Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'browser';
}

let toastT;
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('show'), ms);
}

/* ───────────────────────── 상태 ───────────────────────── */
const S = {
  diaries: {},
  places: {},
  events: {},             // 앱에서 직접 만든 일정
  eventsRev: 0,
  em: null,               // 일정 모달 상태
  cfg: { token: '', repo: '', autoSync: true, legacyGistId: '' },
  naver: { events: [], fetchedAt: 0, warnings: [], calendars: [], error: '' },
  pending: {},            // photoId → 생성시각 (업로드 대기)
  view: 'calendar',
  sel: todayKey(),
  calY: new Date().getFullYear(),
  calM: new Date().getMonth(),
  placeCat: '전체',
  placeQ: '',
  placeSort: 'date',
  feedQ: '',
  feedLimit: 20,
  dirty: new Set(),
  editSeq: 0,
  sync: { state: 'off', msg: '', last: 0 },
  dayOccs: new Map(),
  pm: null,               // 장소 모달 상태
  pop: null,              // 팝오버 상태
  slash: null,
  draft: null,
  lastFocusBid: null,
  allowNL: false
};

const syncConfigured = () => !!(S.cfg.token && S.cfg.repo);

/* ───────────────────────── 저장 ───────────────────────── */
let flushT;
function markDirty(key) {
  S.dirty.add(key);
  S.editSeq++;
  clearTimeout(flushT);
  flushT = setTimeout(flushDirty, 350);
  setSaveStatus('저장 중…');
  if (syncConfigured()) { setSyncState('pending'); scheduleSync(); }
}
async function flushDirty() {
  clearTimeout(flushT);
  if (!S.dirty.size) return;
  const keys = [...S.dirty];
  S.dirty.clear();
  const entries = keys.map(k => [k, k.startsWith('d:') ? S.diaries[k.slice(2)] : k.startsWith('e:') ? S.events[k.slice(2)] : S.places[k.slice(2)]]);
  try {
    await store.putRecords(entries);
    setSaveStatus('✓ 저장됨');
  } catch (e) {
    keys.forEach(k => S.dirty.add(k));
    setSaveStatus('저장 실패');
    toast('기기에 저장하지 못했습니다: ' + (e.message || e));
  }
}
function setSaveStatus(t) { const el = $('#saveStatus'); if (el) el.textContent = t; }
const savePending = () => store.kvSet('pending', S.pending);
const saveCfg = () => store.kvSet('cfg', S.cfg);

/* ───────────────────────── 사진 ───────────────────────── */
const photoMem = new Map();
const photoInflight = new Map();
const remoteSlots = { n: 0 };

async function getPhotoUrl(id) {
  if (!id) return null;
  if (photoMem.has(id)) return photoMem.get(id);
  if (photoInflight.has(id)) return photoInflight.get(id);
  const p = (async () => {
    let url = await store.getPhoto(id).catch(() => null);
    if (!url && syncConfigured()) {
      while (remoteSlots.n >= 3) await sleep(120);
      remoteSlots.n++;
      try {
        url = await new GitHubRepo(S.cfg).getPhoto(id);
        if (url) await store.putPhoto(id, url);
      } catch { url = null; } finally { remoteSlots.n--; }
    }
    if (url) {
      photoMem.set(id, url);
      if (photoMem.size > 160) photoMem.delete(photoMem.keys().next().value);
    }
    photoInflight.delete(id);
    return url;
  })();
  photoInflight.set(id, p);
  return p;
}
function hydratePhotos(root = document) {
  for (const img of $$('img[data-photo]:not([data-loaded])', root)) {
    img.dataset.loaded = '1';
    getPhotoUrl(img.dataset.photo).then(url => {
      if (url) img.src = url; else img.classList.add('missing');
    });
  }
}
const photoImg = (id, cls = '', extra = '') =>
  `<img data-photo="${esc(id)}" class="${cls}" alt="" ${extra} src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" />`;

async function loadBitmap(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fallthrough */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
async function compressImage(file, maxEdge = 1280, quality = 0.78) {
  let bmp;
  try { bmp = await loadBitmap(file); } catch {
    throw new Error(/heic|heif/i.test(file.type + file.name) ? 'HEIC 사진은 이 브라우저에서 열 수 없습니다(JPEG로 변환해 주세요).' : '사진을 열 수 없습니다.');
  }
  const w0 = bmp.width, h0 = bmp.height;
  const scale = Math.min(1, maxEdge / Math.max(w0, h0));
  const w = Math.round(w0 * scale), h = Math.round(h0 * scale);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  if (bmp.close) bmp.close();
  return c.toDataURL('image/jpeg', quality);
}
async function addPhotoFromFile(file, dateKey) {
  const dataUrl = await compressImage(file);
  const id = newPhotoId(dateKey);
  await store.putPhoto(id, dataUrl);
  photoMem.set(id, dataUrl);
  S.pending[id] = Date.now();
  savePending();
  return id;
}

// 역지오코딩(OpenStreetMap Nominatim): 지역명 + 근처 장소명/종류 추정. 이용 정책상 초당 1회 이하로 호출
let lastGeo = 0;
const geoCache = new Map();
const OSM_CAT = [
  [/^(amenity):(restaurant|cafe|fast_food|bar|pub|food_court|ice_cream|bakery)$|^shop:(bakery|coffee|pastry|deli|confectionery)$/, '식당/카페'],
  [/^(amenity):(theatre|arts_centre|cinema|concert_hall|library)$|^tourism:(museum|gallery|artwork)$/, '공연/전시/문화'],
  [/^tourism:(hotel|guest_house|hostel|motel|apartment|camp_site|chalet)$/, '숙소/여행'],
  [/^tourism:|^leisure:(park|garden|nature_reserve)|^historic:|^natural:/, '관광지/명소'],
  [/^shop:|^amenity:marketplace$/, '쇼핑/기타']
];
async function reverseGeocode(lat, lon) {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (geoCache.has(key)) return geoCache.get(key);
  const wait = 1100 - (Date.now() - lastGeo);
  if (wait > 0) await sleep(wait);
  lastGeo = Date.now();
  const out = { region: '', name: '', category: '' };
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=18&addressdetails=1&accept-language=ko`;
    const res = await fetch(url);
    if (!res.ok) return out;
    const j = await res.json();
    const a = j.address || {};
    const short = (x) => String(x || '').replace(/(특별자치시|특별자치도|특별시|광역시)$/, '').replace(/^(경기|강원|충청북|충청남|전라북|전라남|경상북|경상남)도$/, '$1');
    // 예: 서울특별시 송파구 → '서울 송파구', 경기도 성남시 분당구 → '경기 성남시 분당구'
    const parts = [a.province || a.state, a.city, a.borough || a.city_district || a.county || a.town]
      .map(short).filter(Boolean);
    out.region = parts.filter((v, i) => parts.indexOf(v) === i).join(' ');
    // 도로·행정구역이 아닌 '장소'일 때만 이름으로 사용
    const cls = `${j.category || j.class || ''}:${j.type || ''}`;
    if (j.name && !/^(highway|boundary|place|landuse|railway|building:yes)/.test(cls)) out.name = j.name;
    for (const [re, cat] of OSM_CAT) if (re.test(cls)) { out.category = cat; break; }
    geoCache.set(key, out);
  } catch { /* 오프라인 등 */ }
  return out;
}

const EXIF_HINT = 'iPhone은 사진 보관함에서 고를 때 위치를 빼고 보낼 수 있어요. 선택 화면 상단 "옵션"에서 위치 포함을 켜거나, "파일"에서 선택해 보세요.';

/** 사진 여러 장 → 압축 저장 + EXIF. 반환 [{id, date, time, lat, lon, hasExif}] */
async function importPhotos(files, fallbackDate, onProgress) {
  const out = [];
  for (let i = 0; i < files.length; i++) {
    onProgress && onProgress(i + 1, files.length);
    try {
      const ex = await readExifFromFile(files[i]);
      const id = await addPhotoFromFile(files[i], ex.date || fallbackDate);
      out.push({ id, ...ex });
    } catch (e) { toast(e.message); }
  }
  return out;
}

/* ───────────────────────── 파일 선택 ───────────────────────── */
let fileCb = null;
function pickFiles(cb, { multiple = true, accept = 'image/*' } = {}) {
  const inp = $('#filePicker');
  inp.accept = accept;
  inp.multiple = multiple;
  fileCb = cb;
  inp.value = '';
  inp.click();
}

/* ───────────────────────── 캘린더 일정 ───────────────────────── */
const occCache = new Map();
function occRange(fromKey, toKey) {
  const k = `${fromKey}|${toKey}|${S.naver.fetchedAt}|${S.naver.sha || ''}|${S.eventsRev}`;
  if (!occCache.has(k)) {
    if (occCache.size > 12) occCache.clear();
    const occ = [...eventsInRange(S.events, fromKey, toKey), ...expandEvents(S.naver.events || [], fromKey, toKey)]
      .sort((a, b) => a.startKey.localeCompare(b.startKey) || (a.allDay === b.allDay ? (a.startMs || 0) - (b.startMs || 0) : (a.allDay ? -1 : 1)));
    occCache.set(k, { list: occ, byDate: indexByDate(occ, fromKey, toKey) });
  }
  return occCache.get(k);
}
const occOn = (key) => occRange(key, key).byDate.get(key) || [];
const calColor = (name) => {
  if (name === '내 일정') return 'cal-app';
  const i = (S.naver.calendars || []).indexOf(name);
  return `cal-c${(i < 0 ? 0 : i) % 5}`;
};

// 캘린더 일정: 비공개 데이터 레포의 GitHub Actions가 매시간 iCal 주소(구글 캘린더 등)를 읽어
// data/calendar.ics 에 저장하고, 앱은 동기화 토큰으로 그 파일을 읽습니다. (구버전 naver.ics 도 읽음)
const CAL_FILES = [['data/calendar.ics', 'data/calendar-status.json'], ['data/naver.ics', 'data/naver-status.json']];
const CAL_WORKFLOWS = ['calendar-sync.yml', 'naver-calendar.yml'];
let naverBusy = false;

async function refreshNaver({ silent = false, dispatch = false } = {}) {
  if (!syncConfigured()) {
    if (!silent) { toast('먼저 설정에서 GitHub 데이터 레포를 연결해 주세요.'); openSettings(); }
    return;
  }
  if (naverBusy) return;
  naverBusy = true;
  const gh = new GitHubRepo(S.cfg);
  try {
    if (dispatch) {
      let ok = false, lastErr = null;
      for (const wf of CAL_WORKFLOWS) {
        try { await gh.dispatch(wf); ok = true; break; } catch (e) { lastErr = e; if (e.status !== 404) break; }
      }
      if (ok) {
        toast('캘린더 갱신을 요청했습니다. 1~2분 뒤 반영됩니다.', 3500);
        S.naver.pendingUntil = Date.now() + 150 * 1000; // 마지막 확인(160초) 때 표시 해제
        [50, 100, 160].forEach(sec => setTimeout(() => refreshNaver({ silent: true }), sec * 1000));
      } else if (!silent) {
        toast(lastErr && lastErr.status === 404 ? '데이터 레포에 캘린더 연동이 설치되지 않았습니다(설정 › 캘린더).' : '즉시 갱신 권한이 없어 최근 저장본을 불러옵니다(토큰에 Actions 권한 필요).', 4000);
      }
    }
    let file = null, statusFile = null;
    for (const [icsPath, statusPath] of CAL_FILES) {
      [file, statusFile] = await Promise.all([gh.getText(icsPath), gh.getText(statusPath).catch(() => null)]);
      if (file || statusFile) break;
    }
    let status = {};
    try { status = statusFile ? JSON.parse(statusFile.text) : {}; } catch { /* noop */ }
    const errs = status.errors || [];
    if (!file) {
      // 외부 캘린더를 아직 연결하지 않은 상태(오류 아님): 앱 일정만 사용 가능
      S.naver = { ...S.naver, fetchedAt: Date.now(), events: [], sha: '', notSetup: !errs.length, error: errs[0] || '' };
      occCache.clear();
    } else {
      const changed = file.sha !== S.naver.sha;
      const r = changed ? parseICS(file.text, { defaultTz: 'Asia/Seoul' }) : null;
      S.naver = {
        ...S.naver,
        ...(r ? { events: r.events, calendars: r.calendars } : {}),
        sha: file.sha,
        fetchedAt: Date.now(),
        updatedAt: status.updatedAt ? Date.parse(status.updatedAt) : 0,
        warnings: errs,
        notSetup: false,
        error: ''
      };
      if (changed) { occCache.clear(); if (!dispatch) S.naver.pendingUntil = 0; }
      if ((S.naver.pendingUntil || 0) && Date.now() > S.naver.pendingUntil) S.naver.pendingUntil = 0;
    }
    await store.kvSet('naver', S.naver);
    if (S.view === 'calendar') renderCalendar();
    if (!silent && !dispatch) toast(S.naver.error ? S.naver.error : S.naver.notSetup ? '외부 캘린더가 아직 연결되지 않았습니다(설정 › 캘린더 일정).' : `캘린더 일정 ${S.naver.events.length}건${errs.length ? ' (일부 오류)' : ''}`, 3500);
  } catch (e) {
    S.naver.error = e.message || String(e);
    await store.kvSet('naver', S.naver);
    if (!silent) toast('캘린더 일정 불러오기 실패: ' + S.naver.error, 4000);
    if (S.view === 'calendar') renderCalendar();
  } finally {
    naverBusy = false;
  }
}

async function installNaverSync() {
  if (!syncConfigured()) return setNaverStatus('먼저 GitHub 데이터 레포와 토큰을 저장하세요.', 'err');
  setNaverStatus('설치 중…');
  try {
    const [py, yml] = await Promise.all(['calendar-sync/calendar_sync.py', 'calendar-sync/calendar-sync.yml'].map(async (f) => {
      const r = await fetch(f, { cache: 'no-store' });
      if (!r.ok) throw new Error(`${f} 를 불러오지 못했습니다.`);
      return r.text();
    }));
    const gh = new GitHubRepo(S.cfg);
    await gh.putText('scripts/calendar_sync.py', py, 'add calendar sync script');
    try {
      await gh.putText('.github/workflows/calendar-sync.yml', yml, 'add calendar sync workflow');
    } catch (e) {
      return setNaverStatus('스크립트는 올렸지만 워크플로 파일은 올리지 못했습니다. 토큰에 "Workflows: Read and write" 권한을 추가하거나, README의 수동 설치를 따르세요.', 'err');
    }
    setNaverStatus('✓ 설치 완료. 이제 아래 링크에서 ICAL_URLS 시크릿(구글 캘린더 비공개 주소)을 등록하세요.', 'ok');
  } catch (e) {
    setNaverStatus('설치 실패: ' + (e.message || e), 'err');
  }
}
function setNaverStatus(msg, cls = '') {
  const el = $('#cfNaverStatus');
  if (el) { el.className = 'status-line ' + cls; el.textContent = msg; }
}

/* ───────────────────────── 동기화 ───────────────────────── */
function setSyncState(state, msg = '') {
  S.sync.state = state;
  S.sync.msg = msg;
  const pill = $('#syncPill');
  if (!pill) return;
  pill.dataset.state = state;
  const label = { off: '동기화 꺼짐', pending: '저장 대기', busy: '동기화 중', ok: '동기화됨', error: '동기화 오류' }[state];
  $('.sync-label', pill).textContent = label;
  pill.title = msg || (state === 'ok' ? `마지막 동기화: ${ago(S.sync.last)}` : label);
}

let syncT = null, syncing = false, syncAgain = false;
function scheduleSync(ms = 4000) {
  if (!syncConfigured() || !S.cfg.autoSync) return;
  clearTimeout(syncT);
  syncT = setTimeout(() => runSync(), ms);
}

function normalizeRemote(data) {
  if (data && data.schema >= 4) return { diaries: data.diaries || {}, places: data.places || {}, events: data.events || {} };
  if (data && (Array.isArray(data.places) || data.diaries)) { const c = convertLegacy(data); return { diaries: c.diaries, places: c.places, events: {} }; }
  return { diaries: {}, places: {}, events: {} };
}
const pushableDiaries = () => Object.fromEntries(Object.entries(S.diaries).filter(([, d]) => (d.updatedAt || 0) > 0));

async function uploadPhotos(gh) {
  const refs = referencedPhotoIds(S.diaries, S.places);
  for (const [id, ts] of Object.entries(S.pending)) {
    if (!refs.has(id)) {
      if (Date.now() - ts > 3 * 86400000) { delete S.pending[id]; await savePending(); } // 저장 안 된 임시 사진
      continue;
    }
    const url = await store.getPhoto(id);
    if (url) await gh.putPhoto(id, url);
    delete S.pending[id];
    await savePending();
  }
}

async function runSync({ manual = false } = {}) {
  if (!syncConfigured()) {
    if (manual) { toast('설정에서 GitHub 데이터 레포와 토큰을 입력해 주세요.'); openSettings(); }
    return;
  }
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  clearTimeout(syncT);
  setSyncState('busy');
  const seqAtStart = S.editSeq;
  let pulledAny = false;
  try {
    await flushDirty();
    const gh = new GitHubRepo(S.cfg);
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await gh.getJournal();
      const rv = remote ? normalizeRemote(remote.data) : { diaries: {}, places: {}, events: {} };
      const md = mergeMaps(pushableDiaries(), rv.diaries);
      const mp = mergeMaps(S.places, rv.places);
      const me = mergeMaps(S.events, rv.events);
      const entries = [];
      for (const k of md.pulled) { S.diaries[k] = md.merged[k]; entries.push(['d:' + k, md.merged[k]]); }
      for (const k of mp.pulled) { S.places[k] = mp.merged[k]; entries.push(['p:' + k, mp.merged[k]]); }
      for (const k of me.pulled) { S.events[k] = me.merged[k]; entries.push(['e:' + k, me.merged[k]]); }
      if (me.pulled.length) S.eventsRev++;
      if (entries.length) { await store.putRecords(entries); pulledAny = true; onPulled(md.pulled, [...mp.pulled, ...me.pulled]); }

      await uploadPhotos(gh); // 사진을 먼저 올려야 다른 기기가 참조 시 바로 받을 수 있음

      if (!remote || md.pushNeeded || mp.pushNeeded || me.pushNeeded || !(remote.data && remote.data.schema >= 4)) {
        const payload = {
          app: 'yeobaek-journal', schema: SCHEMA, updatedAt: Date.now(),
          diaries: pruneTombstones(Object.fromEntries(Object.entries(md.merged).filter(([, d]) => (d.updatedAt || 0) > 0))),
          places: pruneTombstones(mp.merged),
          events: pruneTombstones(me.merged)
        };
        try {
          await gh.putJournal(payload, remote && remote.sha, `sync: ${deviceName()} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);
        } catch (e) {
          if (e.status === 409) { await sleep(300 + attempt * 500); continue; }
          throw e;
        }
      }
      break;
    }
    S.sync.last = Date.now();
    await store.kvSet('lastSync', S.sync.last);
    setSyncState(S.editSeq !== seqAtStart || S.dirty.size ? 'pending' : 'ok');
    if (manual) toast(pulledAny ? '다른 기기의 변경 사항을 받아왔습니다.' : '동기화 완료');
  } catch (e) {
    const msg = e instanceof SyncError && e.message === 'NOT_FOUND' ? '레포 또는 경로를 찾을 수 없습니다.' : (e.message || String(e));
    setSyncState('error', msg);
    if (manual) toast('동기화 실패: ' + msg, 4200);
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; scheduleSync(1500); }
  }
}

function onPulled(diaryKeys, placeKeys) {
  if (S.view === 'diary' && diaryKeys.includes(S.sel)) {
    const a = document.activeElement;
    const blkEl = a && a.closest && a.closest('[data-bid]');
    const keep = blkEl ? { bid: blkEl.dataset.bid, pos: a.selectionStart } : null;
    renderDiary();
    if (keep) focusBlock(keep.bid, keep.pos);
  } else if (S.view !== 'diary' && (diaryKeys.length || placeKeys.length)) {
    render();
  }
}

/* ───────────────────────── 레코드 조작 ───────────────────────── */
function blankDiary(date) {
  return { date, title: '', icon: '🌿', cover: Math.floor(Math.random() * 6), mood: '', tags: '', blocks: [{ id: rid('b'), type: 'text', text: '' }], updatedAt: 0 };
}
// 아직 편집하지 않은 날짜는 draft로만 두고, 첫 편집 시점에 레코드로 승격(빈 일기가 저장·동기화되지 않도록)
function curDiary() {
  const ex = S.diaries[S.sel];
  if (ex && !ex.deleted) {
    if (!Array.isArray(ex.blocks) || !ex.blocks.length) ex.blocks = [{ id: rid('b'), type: 'text', text: '' }];
    return ex;
  }
  if (!S.draft || S.draft.date !== S.sel) S.draft = blankDiary(S.sel);
  return S.draft;
}
function diaryChanged() {
  const d = curDiary();
  d.updatedAt = Date.now();
  if (S.diaries[d.date] !== d) { S.diaries[d.date] = d; S.draft = null; }
  markDirty('d:' + d.date);
}
const liveDiary = (k) => { const d = S.diaries[k]; return d && !isEmptyDiary(d) ? d : null; };
const livePlaces = () => Object.values(S.places).filter(p => !p.deleted);
function placesOn(k) { return livePlaces().filter(p => p.date === k); }
function visitCount(name) { const n = normName(name); return n ? livePlaces().filter(p => normName(p.name) === n).length : 0; }

function savePlaceRecord(rec) {
  rec.updatedAt = Date.now();
  S.places[rec.id] = rec;
  markDirty('p:' + rec.id);
}
function deletePlaceRecord(id) {
  S.places[id] = { id, deleted: true, updatedAt: Date.now() };
  markDirty('p:' + id);
}

/* ───────────────────────── 렌더링: 공통 ───────────────────────── */
function render() {
  $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${S.view}`));
  $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === S.view));
  if (S.view === 'calendar') renderCalendar();
  else if (S.view === 'diary') renderDiary();
  else if (S.view === 'places') renderPlaces();
  else if (S.view === 'feed') renderFeed();
}
function go(view) {
  closePop();
  if (S.view === 'diary') flushDirty();
  S.view = view;
  if (view === 'feed') S.feedLimit = 20;
  render();
  window.scrollTo({ top: 0 });
}
function setSel(k, { moveCal = true } = {}) {
  S.sel = k;
  if (moveCal) { const p = parts(k); S.calY = p.y; S.calM = p.m - 1; }
}

/* ───────────────────────── 렌더링: 캘린더 ───────────────────────── */
function renderCalendar() {
  const el = $('#view-calendar');
  const first = new Date(S.calY, S.calM, 1);
  const startKey = localDateKey(first.getTime() - first.getDay() * 86400000);
  const dim = new Date(S.calY, S.calM + 1, 0).getDate();
  const cells = Math.ceil((first.getDay() + dim) / 7) * 7;
  const endKey = addDaysKey(startKey, cells - 1);
  const occ = occRange(startKey, endKey).byDate;
  const today = todayKey();
  const placeIdx = new Map();
  for (const p of livePlaces()) { if (!placeIdx.has(p.date)) placeIdx.set(p.date, []); placeIdx.get(p.date).push(p); }

  let grid = DOW.map((d, i) => `<div class="cal-dow ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${d}</div>`).join('');
  for (let i = 0; i < cells; i++) {
    const k = addDaysKey(startKey, i);
    const p = parts(k);
    const evs = occ.get(k) || [];
    const pls = placeIdx.get(k) || [];
    const dia = liveDiary(k);
    const chips = [
      ...evs.map(o => `<span class="chip ${calColor(o.calendar)}">${esc(o.title)}</span>`),
      ...pls.map(pl => `<span class="chip chip-place"><span class="chip-ico">📍</span>${esc(pl.name)}</span>`),
      ...(dia ? [`<span class="chip chip-diary"><span class="chip-ico">${esc(dia.icon || '📝')} </span>${esc(dia.title || '일기')}</span>`] : [])
    ];
    const hasPhoto = pls.some(pl => (pl.photos || []).length) || (dia && diaryPhotoIds(dia).length);
    const shown = chips.slice(0, 2).join('') + (chips.length > 2 ? `<span class="chip-more">+${chips.length - 2}</span>` : '');
    grid += `<button class="cal-cell ${p.m - 1 !== S.calM ? 'other' : ''} ${k === S.sel ? 'selected' : ''} ${p.dow === 0 ? 'sun' : p.dow === 6 ? 'sat' : ''}"
      data-act="pickDate" data-date="${k}" aria-label="${fmtLong(k)}${chips.length ? `, 기록 ${chips.length}개` : ''}">
      <span class="cal-num"><span class="${k === today ? 'today' : ''}">${p.d}</span>${hasPhoto ? '<span class="cam">📷</span>' : ''}</span>${shown}</button>`;
  }

  const nv = S.naver;
  const pending = (nv.pendingUntil || 0) > Date.now();
  const refreshBtn = `<button class="btn btn-sm" data-act="refreshNaver" ${pending ? 'disabled' : ''} title="캘린더 일정을 지금 다시 가져오기">${pending ? '⏳ 갱신 중' : '↻ 새로고침'}</button>`;
  const naverLine = !syncConfigured()
    ? `<button class="btn btn-sm btn-ghost muted" data-act="openSettings">캘린더 연결하기 →</button>`
    : ((!nv.fetchedAt && !nv.events.length && !nv.error) || nv.notSetup)
      ? `<button class="btn btn-sm btn-ghost muted" style="flex:1;text-align:left" data-act="openSettings">갤럭시·구글 캘린더 연결하기 →</button>` + refreshBtn
    : (nv.error
      ? `<button class="btn btn-sm btn-ghost" style="color:var(--danger);white-space:normal;text-align:left;flex:1" data-act="openSettings">캘린더 일정: ${esc(nv.error)}</button>`
      : `<span class="small muted" style="flex:1">캘린더 일정 ${nv.events.length}건 · ${nv.updatedAt ? `${ago(nv.updatedAt)} 변경` : `${ago(nv.fetchedAt)} 확인`}${nv.warnings.length ? ' · ⚠️ 일부 캘린더 오류' : ''}</span>`) + refreshBtn;

  el.innerHTML = `
  <div class="cal-layout">
    <div class="card">
      <div class="cal-head">
        <button class="btn" data-act="month" data-d="-1" aria-label="이전 달">◀</button>
        <div class="cal-title">${S.calY}년 ${S.calM + 1}월</div>
        <div class="row"><button class="btn" data-act="goToday">오늘</button><button class="btn" data-act="month" data-d="1" aria-label="다음 달">▶</button></div>
      </div>
      <div class="cal-grid" id="calGrid">${grid}</div>
      <div class="row" style="margin-top:10px">${naverLine}</div>
    </div>
    <div class="card day-panel" id="dayPanel"></div>
  </div>`;
  renderDayPanel();
}

function renderDayPanel() {
  const el = $('#dayPanel');
  if (!el) return;
  const k = S.sel;
  const evs = occOn(k);
  const pls = placesOn(k);
  const dia = liveDiary(k);
  S.dayOccs = new Map(evs.map(o => [o.id, o]));
  const isToday = k === todayKey();
  let html = `<div class="day-head">
    <div><div class="day-title">${fmtLong(k).replace(/^\d+년 /, '')}</div>
    <div class="muted small">${isToday ? '오늘 · ' : ''}일정 ${evs.length} · 장소 ${pls.length} · 일기 ${dia ? '1' : '0'}</div></div>
    <div class="row"><button class="btn" data-act="photoAutoRecord" aria-label="사진으로 장소 자동 기록" title="사진으로 자동 기록">📷</button><button class="btn" data-act="newEvent">+ 일정</button><button class="btn" data-act="newPlace">+ 장소</button><button class="btn btn-primary" data-act="openDiary" data-date="${k}">📝 ${dia ? '일기' : '일기 쓰기'}</button></div>
  </div>`;
  if (!evs.length && !pls.length && !dia) html += `<div class="empty">이 날의 일정이나 기록이 없습니다.</div>`;
  for (const o of evs) {
    const ae = o.app ? S.events[o.appId] : null;
    html += `<div class="item item-event${o.app ? ' item-app' : ''}"${o.app ? ` data-act="editEvent" data-id="${esc(o.appId)}"` : ''}><div class="item-body">
      <strong>${esc(o.title)}</strong>${ae && ae.alarm != null ? ` <span class="small muted">🔔 ${esc(alarmLabel(ae))}</span>` : ''}
      <div class="meta">${esc(o.multiDay ? `${fmtShort(o.startKey)} ~ ${fmtShort(o.endKey)}` : o.timeLabel)}${o.location ? ' · ' + esc(o.location) : ''}${o.calendar ? ` · <span class="badge ${calColor(o.calendar)}">${esc(o.calendar)}</span>` : ''}</div>
    </div><div class="item-actions">
      <button class="btn btn-sm" data-act="eventToPlace" data-occ="${esc(o.id)}">장소로 기록</button>
      <button class="btn btn-sm" data-act="eventToDiary" data-occ="${esc(o.id)}">일기에 넣기</button>
    </div></div>`;
  }
  for (const p of pls) {
    html += `<div class="item item-place" data-act="editPlace" data-id="${esc(p.id)}">
      ${(p.photos || [])[0] ? photoImg(p.photos[0], 'item-thumb') : ''}
      <div class="item-body"><strong>📍 ${esc(p.name)}</strong> <span class="badge cat-${catIdx(p.category)}">${esc(p.category)}</span>
      <div class="meta">${esc(p.region || '지역 미입력')}${p.rating ? ` · <span class="stars">${stars(p.rating)}</span>` : ''}</div>
      ${p.highlight ? `<div class="clamp2">${esc(p.highlight)}</div>` : ''}</div></div>`;
  }
  if (dia) {
    const txt = diaryPlainText(dia);
    html += `<div class="item item-diary" data-act="openDiary" data-date="${k}">
      <div style="font-weight:700;margin-bottom:3px">${esc(dia.icon || '📝')} ${esc(dia.title || '제목 없는 일기')} <span class="muted small">${esc(dia.mood || '')}</span></div>
      <div class="muted clamp3">${esc(txt || '이어서 쓰려면 탭하세요.')}</div></div>`;
  }
  el.innerHTML = html;
  hydratePhotos(el);
}

/* ───────────────────────── 렌더링: 다이어리 ───────────────────────── */
function renderDiary() {
  const el = $('#view-diary');
  const d = curDiary();
  const evs = occOn(S.sel);
  const pls = placesOn(S.sel);
  S.dayOccs = new Map(evs.map(o => [o.id, o]));
  const moods = [...new Set([...(d.mood && !MOODS.includes(d.mood) ? [d.mood] : []), ...MOODS])];
  el.innerHTML = `
  <div class="page-nav">
    <button class="btn" data-act="dayShift" data-d="-1" aria-label="전날">◀</button>
    <input type="date" id="diaryDate" value="${S.sel}" aria-label="날짜" />
    <button class="btn" data-act="dayShift" data-d="1" aria-label="다음날">▶</button>
    <span class="save-status" id="saveStatus">${d.updatedAt ? '✓ 저장됨' : ''}</span>
    <button class="btn btn-sm btn-ghost" data-act="pageMenu" aria-label="페이지 메뉴">⋯</button>
  </div>
  <article class="page">
    <div class="cover" style="background:${COVERS[(d.cover || 0) % COVERS.length]}"><button class="cover-btn" data-act="cycleCover">🎨 커버 변경</button></div>
    <div class="page-body">
      <button class="page-icon" data-act="pickIcon" aria-label="아이콘 변경">${esc(d.icon || '🌿')}</button>
      <input class="page-title" id="pTitle" placeholder="제목 없음" value="${esc(d.title)}" enterkeyhint="next" />
      <div class="props">
        <div class="prop"><div class="prop-label">📅 날짜</div><div>${fmtLong(S.sel)}</div></div>
        <div class="prop"><div class="prop-label">🙂 기분</div><div><select id="pMood"><option value="">선택 안 함</option>${moods.map(m => `<option ${m === d.mood ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></div></div>
        <div class="prop"><div class="prop-label">🏷️ 태그</div><div><input id="pTags" placeholder="쉼표로 구분 (예: 공연, 맛집)" value="${esc(d.tags || '')}" /></div></div>
      </div>
      <div class="context">
        <div class="context-title"><span>🔗 이 날의 일정 · 방문장소 (탭하면 본문에 삽입)</span><button class="btn btn-sm" data-act="newPlace">+ 새 장소</button></div>
        <div class="chips">${evs.length || pls.length
          ? evs.map(o => `<button class="ctx-chip" data-act="eventToDiary" data-occ="${esc(o.id)}">📅 ${esc(o.allDay ? '' : o.timeLabel.split('–')[0] + ' ')}${esc(o.title)}</button>`).join('')
            + pls.map(p => `<button class="ctx-chip" data-act="insertPlace" data-id="${esc(p.id)}">📍 ${esc(p.name)}</button>`).join('')
          : '<span class="small muted">연결된 일정이나 방문장소가 없습니다.</span>'}</div>
      </div>
      <div class="blocks" id="blocks"></div>
      <div class="add-bar">
        ${[['text', '+ 텍스트'], ['h2', '+ 소제목'], ['bullet', '+ 목록'], ['todo', '+ 할 일'], ['quote', '+ 인용'], ['callout', '+ 콜아웃'], ['divider', '+ 구분선'], ['photo', '📷 사진']]
          .map(([t, l]) => `<button class="pill" data-act="appendBlock" data-type="${t}">${l}</button>`).join('')}
      </div>
      <div class="hint">'/' 블록 메뉴 · '# ' 제목 · '- ' 목록 · '[] ' 할 일 · '> ' 인용 · '---' 구분선 · Shift+Enter 줄바꿈</div>
    </div>
  </article>`;
  renderBlocks();
}

function blockHTML(b, solo) {
  const handle = `<button class="blk-handle" data-act="blockMenu" aria-label="블록 메뉴" tabindex="-1">⋮⋮</button>`;
  const ta = (extra = '') => `<textarea class="blk-ta" rows="1" placeholder="${esc(PLACEHOLDER[b.type] || '')}" ${extra}>${esc(b.text || '')}</textarea>`;
  let body = '';
  switch (b.type) {
    case 'bullet': body = `<span class="bullet">•</span>${ta()}`; break;
    case 'todo': body = `<input type="checkbox" data-todo ${b.checked ? 'checked' : ''} aria-label="완료" />${ta()}`; break;
    case 'callout': body = `<span class="callout-ico">💡</span>${ta()}`; break;
    case 'divider': body = `<hr />`; break;
    case 'photo': body = `<figure>${photoImg(b.photoId, '', 'data-act="viewPhoto"')}<input class="cap" data-cap placeholder="사진 설명(캡션)" value="${esc(b.caption || '')}" /></figure>`; break;
    case 'place': {
      const p = S.places[b.placeId];
      body = p && !p.deleted
        ? `<div class="embed" data-act="editPlace" data-id="${esc(p.id)}">${(p.photos || [])[0] ? photoImg(p.photos[0], 'embed-thumb') : ''}
            <div style="flex:1;min-width:0"><div style="font-weight:700">📍 ${esc(p.name)} <span class="badge cat-${catIdx(p.category)}">${esc(p.category)}</span></div>
            <div class="small muted">${[p.region ? esc(p.region) : '', p.rating ? `<span class="stars">${stars(p.rating)}</span>` : '', p.revisit ? esc(REVISIT[p.revisit]) : ''].filter(Boolean).join(' · ')}</div>
            ${p.highlight ? `<div class="clamp2" style="margin-top:3px">${esc(p.highlight)}</div>` : ''}</div></div>`
        : `<div class="embed muted">삭제된 방문장소입니다.</div>`;
      break;
    }
    case 'event': {
      const e = b.event || {};
      body = `<div class="embed event"><div style="flex:1;min-width:0"><div style="font-weight:700">📅 ${esc(e.title || '')}</div>
        <div class="small muted">${esc(e.time || '')}${e.location ? ' · ' + esc(e.location) : ''}${e.calendar ? ' · ' + esc(e.calendar) : ''}</div></div></div>`;
      break;
    }
    default: body = ta();
  }
  return `<div class="blk blk-${b.type}${b.type === 'todo' && b.checked ? ' done' : ''}${solo ? ' solo' : ''}" data-bid="${esc(b.id)}">${handle}<div class="blk-body">${body}</div></div>`;
}

function renderBlocks() {
  const wrap = $('#blocks');
  if (!wrap) return;
  const d = curDiary();
  const solo = d.blocks.length === 1 && TEXTUAL.has(d.blocks[0].type) && !d.blocks[0].text;
  wrap.innerHTML = d.blocks.map(b => blockHTML(b, solo)).join('');
  if (!supportsFieldSizing) $$('.blk-ta', wrap).forEach(autosize);
  hydratePhotos(wrap);
}
function autosize(ta) {
  if (supportsFieldSizing) return;
  ta.style.height = 'auto';
  ta.style.height = ta.scrollHeight + 'px';
}
function focusBlock(bid, pos = 'end') {
  const ta = $(`#blocks [data-bid="${CSS.escape(bid)}"] .blk-ta`);
  if (!ta) return;
  ta.focus({ preventScroll: false });
  const p = pos === 'end' ? ta.value.length : Math.min(pos, ta.value.length);
  try { ta.setSelectionRange(p, p); } catch { /* noop */ }
  S.lastFocusBid = bid;
}
const blockIndex = (bid) => curDiary().blocks.findIndex(b => b.id === bid);
const getBlock = (bid) => curDiary().blocks.find(b => b.id === bid);
function newBlock(type, extra = {}) { return { id: rid('b'), type, text: '', ...extra }; }

function insertBlocksAfter(bid, blocks, { focus = true } = {}) {
  const d = curDiary();
  let i = bid ? d.blocks.findIndex(b => b.id === bid) : d.blocks.length - 1;
  if (i < 0) i = d.blocks.length - 1;
  // 대상이 비어 있는 텍스트 블록이면 교체
  const target = d.blocks[i];
  if (target && target.type === 'text' && !target.text && blocks.length && !TEXTUAL.has(blocks[0].type)) {
    d.blocks.splice(i, 1, ...blocks);
  } else {
    d.blocks.splice(i + 1, 0, ...blocks);
  }
  // 마지막이 비텍스트 블록이면 이어 쓸 빈 텍스트 블록 추가
  const last = d.blocks[d.blocks.length - 1];
  let tail = null;
  if (!TEXTUAL.has(last.type)) { tail = newBlock('text'); d.blocks.push(tail); }
  diaryChanged();
  renderBlocks();
  if (focus) {
    const f = blocks.find(b => TEXTUAL.has(b.type)) || tail;
    if (f) focusBlock(f.id);
  }
}

function setBlockType(bid, type) {
  const b = getBlock(bid);
  if (!b) return;
  closePop();
  if (TEXTUAL.has(type)) {
    b.type = type;
    if (type === 'todo') b.checked = !!b.checked;
    diaryChanged(); renderBlocks(); focusBlock(bid);
  } else if (type === 'divider') {
    b.type = 'divider'; b.text = '';
    const d = curDiary();
    const i = blockIndex(bid);
    const nxt = d.blocks[i + 1];
    if (!nxt || !TEXTUAL.has(nxt.type)) d.blocks.splice(i + 1, 0, newBlock('text'));
    diaryChanged(); renderBlocks(); focusBlock(d.blocks[i + 1].id);
  } else if (type === 'photo') {
    b.text = '';
    renderBlocks();
    addPhotosToDiary(bid);
  }
}

function addPhotosToDiary(afterBid) {
  pickFiles(async (files) => {
    if (!files.length) return;
    toast(`사진 ${files.length}장을 최적화하는 중…`);
    const blocks = [];
    for (const f of files) {
      try { blocks.push(newBlock('photo', { photoId: await addPhotoFromFile(f, S.sel), caption: '' })); } catch (e) { toast(e.message); }
    }
    if (blocks.length) { insertBlocksAfter(afterBid || S.lastFocusBid, blocks, { focus: false }); toast(`사진 ${blocks.length}장을 추가했습니다.`); }
  });
}

/* 블록 키보드 처리 */
function onBlockKeydown(e) {
  const ta = e.target;
  if (!ta.classList.contains('blk-ta')) return;
  const bid = ta.closest('[data-bid]').dataset.bid;
  if (S.slash && S.slash.bid === bid && handleSlashKey(e)) return;
  if (e.isComposing || e.keyCode === 229) return; // 한글 조합 중
  const b = getBlock(bid);
  const s = ta.selectionStart, en = ta.selectionEnd;
  if (e.key === 'Enter' && e.shiftKey) { S.allowNL = true; return; }
  if (e.key === 'Enter') { e.preventDefault(); splitBlock(b, s, en); return; }
  if (e.key === 'Backspace' && s === 0 && en === 0) {
    if (mergeBackward(b)) e.preventDefault();
    return;
  }
  if (e.key === 'ArrowUp' && s === 0) { if (moveFocus(bid, -1)) e.preventDefault(); return; }
  if (e.key === 'ArrowDown' && s === ta.value.length) { if (moveFocus(bid, 1)) e.preventDefault(); }
}

function splitBlock(b, s, en) {
  closePop();
  const d = curDiary();
  const val = b.text || '';
  if ((b.type === 'bullet' || b.type === 'todo' || b.type === 'quote' || b.type === 'callout') && !val) {
    b.type = 'text';
    diaryChanged(); renderBlocks(); focusBlock(b.id);
    return;
  }
  b.text = val.slice(0, s);
  const nt = b.type === 'bullet' || b.type === 'todo' ? b.type : 'text';
  const nb = newBlock(nt, { text: val.slice(en), ...(nt === 'todo' ? { checked: false } : {}) });
  d.blocks.splice(blockIndex(b.id) + 1, 0, nb);
  diaryChanged(); renderBlocks(); focusBlock(nb.id, 0);
}

function mergeBackward(b) {
  const d = curDiary();
  const i = blockIndex(b.id);
  if (b.type !== 'text') { b.type = 'text'; diaryChanged(); renderBlocks(); focusBlock(b.id, 0); return true; }
  const prev = d.blocks[i - 1];
  if (!prev) return false;
  if (TEXTUAL.has(prev.type)) {
    const pos = (prev.text || '').length;
    prev.text = (prev.text || '') + (b.text || '');
    d.blocks.splice(i, 1);
    diaryChanged(); renderBlocks(); focusBlock(prev.id, pos);
    return true;
  }
  if (!b.text) {
    d.blocks.splice(i, 1);
    if (!d.blocks.length) d.blocks.push(newBlock('text'));
    diaryChanged(); renderBlocks();
    const before = d.blocks.slice(0, i).reverse().find(x => TEXTUAL.has(x.type));
    if (before) focusBlock(before.id);
    return true;
  }
  return false;
}

function moveFocus(bid, dir) {
  const tas = $$('#blocks .blk-ta');
  const idx = tas.findIndex(t => t.closest('[data-bid]').dataset.bid === bid);
  const t = tas[idx + dir];
  if (!t) return false;
  t.focus();
  const p = dir < 0 ? t.value.length : 0;
  t.setSelectionRange(p, p);
  return true;
}

const MD_RULES = [
  [/^#\s$/, 'h1'], [/^##\s$/, 'h2'], [/^[-*•]\s$/, 'bullet'], [/^\[\s?\]\s$/, 'todo'], [/^\[x\]\s$/i, 'todo-done'], [/^[>"]\s$/, 'quote'], [/^!\s$/, 'callout']
];
function onBlockInput(e) {
  const t = e.target;
  const blkEl = t.closest('[data-bid]');
  if (!blkEl) return;
  const b = getBlock(blkEl.dataset.bid);
  if (!b) return;
  if (t.hasAttribute('data-cap')) { b.caption = t.value; diaryChanged(); return; }
  if (!t.classList.contains('blk-ta')) return;

  // IME/모바일 키보드가 Enter를 keydown으로 넘기지 않고 줄바꿈을 넣은 경우 → 블록 분할
  if (!S.allowNL && (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph')) {
    const pos = t.selectionStart;
    if (t.value[pos - 1] === '\n') {
      b.text = t.value.slice(0, pos - 1) + t.value.slice(pos);
      if (S.slash && S.slash.bid === b.id) { t.value = b.text; slashPick(S.slash.idx); return; }
      splitBlock(b, pos - 1, pos - 1);
      return;
    }
  }
  S.allowNL = false;
  b.text = t.value;
  autosize(t);

  // 마크다운 단축키 (블록 맨 앞)
  if (b.type === 'text' || b.type === 'bullet') {
    const head = t.value.slice(0, t.selectionStart);
    for (const [re, type] of MD_RULES) {
      if (re.test(head) && !(b.type === 'bullet' && type === 'bullet')) {
        b.text = t.value.slice(head.length);
        b.type = type === 'todo-done' ? 'todo' : type;
        if (b.type === 'todo') b.checked = type === 'todo-done';
        diaryChanged(); renderBlocks(); focusBlock(b.id, 0);
        return;
      }
    }
    if (b.type === 'text' && t.value === '---') { setBlockType(b.id, 'divider'); return; }
  }
  // 슬래시 메뉴
  if (/^\/[^\s/]{0,12}$/.test(t.value) && t.selectionStart === t.value.length) openSlash(b.id, t.value.slice(1), t);
  else if (S.slash) closePop();
  diaryChanged();
}

/* ───────────────────────── 팝오버 ───────────────────────── */
function openPop(html, anchor, state = {}) {
  const root = $('#popRoot');
  root.innerHTML = `<div class="pop" id="pop" role="menu">${html}</div>`;
  const pop = $('#pop');
  const r = anchor.getBoundingClientRect();
  const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  const pw = Math.min(320, window.innerWidth - 16);
  let left = Math.min(Math.max(8, r.left), window.innerWidth - pw - 8);
  pop.style.left = left + 'px';
  const ph = Math.min(pop.scrollHeight, 320);
  if (r.bottom + ph + 8 < vh || r.top < ph + 8) pop.style.top = Math.min(r.bottom + 4, vh - ph - 8) + 'px';
  else pop.style.top = Math.max(8, r.top - ph - 4) + 'px';
  S.pop = { anchor, ...state };
}
function closePop() {
  $('#popRoot').innerHTML = '';
  S.pop = null;
  S.slash = null;
}

function slashItems(q) {
  const s = q.trim().toLowerCase();
  return BLOCK_TYPES.filter(t => !s || t.label.toLowerCase().includes(s) || t.keys.includes(s));
}
function openSlash(bid, q, ta) {
  const items = slashItems(q);
  if (!items.length) { closePop(); return; }
  const idx = S.slash && S.slash.bid === bid && S.slash.stage === 'types' ? Math.min(S.slash.idx, items.length - 1) : 0;
  S.slash = { bid, stage: 'types', items: items.map(i => ({ kind: 'type', ...i })), idx };
  drawSlash(ta);
}
function drawSlash(anchor) {
  const sl = S.slash;
  const title = sl.stage === 'types' ? '블록 선택' : sl.stage === 'place' ? '방문장소 선택' : '이 날의 캘린더 일정';
  const html = `<div class="pop-title">${title}</div>` + sl.items.map((it, i) =>
    `<button class="pop-item ${i === sl.idx ? 'on' : ''}" data-act="slashPick" data-i="${i}" role="menuitem"><span class="ico">${esc(it.ico)}</span><span><div>${esc(it.label)}</div>${it.desc ? `<div class="desc">${esc(it.desc)}</div>` : ''}</span></button>`
  ).join('');
  const keep = S.slash;
  openPop(html, anchor || $(`#blocks [data-bid="${CSS.escape(sl.bid)}"]`), {});
  S.slash = keep;
  const on = $('#pop .pop-item.on');
  if (on) on.scrollIntoView({ block: 'nearest' });
}
function handleSlashKey(e) {
  const sl = S.slash;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    sl.idx = (sl.idx + (e.key === 'ArrowDown' ? 1 : -1) + sl.items.length) % sl.items.length;
    drawSlash(e.target);
    return true;
  }
  if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); slashPick(sl.idx); return true; }
  if (e.key === 'Escape') { e.preventDefault(); closePop(); return true; }
  return false;
}
function slashPick(i) {
  const sl = S.slash;
  if (!sl) return;
  const it = sl.items[i];
  const b = getBlock(sl.bid);
  if (!it || !b) return closePop();
  if (it.kind === 'type') {
    if (it.type === 'place') {
      const pls = placesOn(S.sel);
      S.slash = {
        bid: sl.bid, stage: 'place', idx: 0,
        items: [...pls.map(p => ({ kind: 'place', id: p.id, ico: '📍', label: p.name, desc: p.region })), { kind: 'newPlace', ico: '＋', label: '새 방문장소 기록…', desc: fmtShort(S.sel) }]
      };
      b.text = ''; const ta = $(`#blocks [data-bid="${CSS.escape(b.id)}"] .blk-ta`); if (ta) ta.value = '';
      drawSlash();
      return;
    }
    if (it.type === 'event') {
      const evs = occOn(S.sel);
      if (!evs.length) { closePop(); toast('이 날짜에는 캘린더 일정이 없습니다.'); return; }
      S.dayOccs = new Map(evs.map(o => [o.id, o]));
      S.slash = { bid: sl.bid, stage: 'event', idx: 0, items: evs.map(o => ({ kind: 'event', occ: o.id, ico: '📅', label: o.title, desc: o.timeLabel })) };
      b.text = ''; const ta = $(`#blocks [data-bid="${CSS.escape(b.id)}"] .blk-ta`); if (ta) ta.value = '';
      drawSlash();
      return;
    }
    b.text = '';
    setBlockType(sl.bid, it.type);
    return;
  }
  closePop();
  if (it.kind === 'place') { replaceOrInsert(b, newBlock('place', { placeId: it.id })); return; }
  if (it.kind === 'newPlace') { b.text = ''; openPlaceModal({ date: S.sel, insertAfter: b.id }); return; }
  if (it.kind === 'event') { const o = S.dayOccs.get(it.occ); if (o) replaceOrInsert(b, eventBlock(o)); }
}
function replaceOrInsert(b, nb) {
  b.text = '';
  insertBlocksAfter(b.id, [nb]);
}
function eventBlock(o) {
  return newBlock('event', { event: { title: o.title, time: o.multiDay ? `${fmtShort(o.startKey)} ~ ${fmtShort(o.endKey)}` : o.timeLabel, location: o.location || '', calendar: o.calendar || '', uid: o.uid } });
}

function openBlockMenu(btn) {
  const bid = btn.closest('[data-bid]').dataset.bid;
  const b = getBlock(bid);
  const textual = TEXTUAL.has(b.type);
  const html = `
    <button class="pop-item" data-act="blkMove" data-bid="${esc(bid)}" data-d="-1"><span class="ico">↑</span>위로 이동</button>
    <button class="pop-item" data-act="blkMove" data-bid="${esc(bid)}" data-d="1"><span class="ico">↓</span>아래로 이동</button>
    ${textual ? `<hr /><div class="pop-title">전환</div>${BLOCK_TYPES.filter(t => TEXTUAL.has(t.type) && t.type !== b.type)
      .map(t => `<button class="pop-item" data-act="blkType" data-bid="${esc(bid)}" data-type="${t.type}"><span class="ico">${t.ico}</span>${t.label}</button>`).join('')}` : ''}
    <hr />
    <button class="pop-item" data-act="blkDup" data-bid="${esc(bid)}"><span class="ico">⧉</span>복제</button>
    <button class="pop-item danger" data-act="blkDel" data-bid="${esc(bid)}"><span class="ico">🗑</span>삭제</button>`;
  openPop(html, btn);
}

/* ───────────────────────── 장소 모달 ───────────────────────── */
function openPlaceModal(opts = {}) {
  closePop();
  const ex = opts.id ? S.places[opts.id] : null;
  S.pm = ex
    ? { ...ex, photos: [...(ex.photos || [])], isNew: false, dateTouched: true, exifMsg: '' }
    : {
      id: rid('pl'), date: opts.date || S.sel, category: opts.category || CATEGORIES[0], name: opts.name || '',
      region: opts.region || '', address: '', lat: null, lon: null, highlight: opts.highlight || '',
      rating: 0, revisit: 0, photos: [], isNew: true, dateTouched: !!opts.dateFixed, exifMsg: '',
      insertAfter: opts.insertAfter || null
    };
  if (ex && opts.insertAfter) S.pm.insertAfter = opts.insertAfter;
  drawPlaceModal();
}
function drawPlaceModal() {
  const m = S.pm;
  const root = $('#modalRoot');
  const mapQ = encodeURIComponent(`${m.name} ${m.region}`.trim());
  root.innerHTML = `<div class="modal-back" data-act="modalBack"><div class="modal" role="dialog" aria-modal="true" aria-label="방문장소 기록">
    <h3>${m.isNew ? '📍 방문장소 기록' : '📍 방문장소 수정'}</h3>
    <div class="field"><span class="field-label">사진 (여러 장 · 첫 사진의 촬영일/위치 자동 인식)</span>
      <div class="photo-strip">
        ${m.photos.map((id, i) => `<div class="ph">${photoImg(id)}<button data-act="pmRemovePhoto" data-i="${i}" aria-label="사진 제거">✕</button></div>`).join('')}
        <button class="photo-add" data-act="pmAddPhoto">📷<br/>추가</button>
      </div>
      ${m.exifMsg ? `<span class="exif-pill">${esc(m.exifMsg)}</span>` : ''}
    </div>
    <div class="field"><label for="pmName">장소명 / 공연장 / 상호</label><input id="pmName" data-pm="name" value="${esc(m.name)}" placeholder="예: 롯데콘서트홀, 성심당 본점" autocomplete="off" /></div>
    <div class="field"><span class="field-label">카테고리</span><div class="chips">${CATEGORIES.map(c => `<button class="pill ${c === m.category ? 'active' : ''}" data-act="pmCat" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>
    <div class="row" style="gap:10px">
      <div class="field" style="flex:1"><label for="pmDate">방문 날짜</label><input type="date" id="pmDate" data-pm="date" value="${esc(m.date)}" /></div>
      <div class="field" style="flex:1"><label for="pmRegion">지역</label><input id="pmRegion" data-pm="region" value="${esc(m.region)}" placeholder="예: 서울 송파구" /></div>
    </div>
    <div class="field"><label for="pmHl">하이라이트 / 추천 메뉴 / 관람 포인트</label><textarea id="pmHl" data-pm="highlight" rows="3" placeholder="기억에 남는 메뉴, 좌석 시야, 분위기 등">${esc(m.highlight)}</textarea></div>
    <div class="row wrap" style="gap:16px">
      <div class="field"><span class="field-label">별점</span><div class="star-input">${[1, 2, 3, 4, 5].map(n => `<button class="${n <= m.rating ? 'on' : ''}" data-act="pmRate" data-n="${n}" aria-label="${n}점">★</button>`).join('')}</div></div>
      <div class="field"><span class="field-label">재방문 의사</span><div class="chips">${[3, 2, 1].map(n => `<button class="pill ${m.revisit === n ? 'active' : ''}" data-act="pmRevisit" data-n="${n}">${'⭐'.repeat(n)} ${REVISIT[n]}</button>`).join('')}</div></div>
    </div>
    ${m.name ? `<a class="btn btn-sm" href="https://map.naver.com/p/search/${mapQ}" target="_blank" rel="noopener">🗺️ 네이버 지도에서 보기</a>` : ''}
    <div class="modal-foot">
      ${m.isNew ? '' : `<button class="btn btn-danger" data-act="pmDelete">삭제</button>`}
      <span class="spacer"></span>
      <button class="btn" data-act="closeModal">취소</button>
      <button class="btn btn-primary" data-act="pmSave">저장</button>
    </div>
  </div></div>`;
  hydratePhotos(root);
}
function pmAddPhotos() {
  pickFiles(async (files) => {
    if (!files.length) return;
    const m = S.pm;
    m.exifMsg = '⏳ 사진 최적화 · 촬영 정보 분석 중…';
    drawPlaceModal();
    const firstNew = m.photos.length === 0;
    const items = await importPhotos(files, m.date);
    if (S.pm !== m) return;
    m.photos.push(...items.map(x => x.id));
    const withDate = items.find(x => x.date);
    const withGps = items.find(x => x.lat != null);
    const tags = [];
    if (withDate && (firstNew || !m.dateTouched)) { m.date = withDate.date; tags.push(`촬영일 ${withDate.date}`); }
    if (withGps) {
      m.lat = withGps.lat; m.lon = withGps.lon;
      m.exifMsg = '⏳ 위치로 장소 찾는 중…';
      drawPlaceModal();
      const g = await reverseGeocode(withGps.lat, withGps.lon);
      if (S.pm !== m) return;
      if (g.region && !m.region) { m.region = g.region; tags.push(`지역 ${g.region}`); }
      if (g.name && !m.name.trim()) { m.name = g.name; tags.push(`장소 ${g.name}`); }
      if (g.category && m.isNew && !m.catTouched) m.category = g.category;
      if (!g.region && !g.name) tags.push('GPS 좌표 저장');
    }
    m.exifMsg = tags.length
      ? `✓ 자동 입력: ${tags.join(' · ')}`
      : items.some(x => x.hasExif) ? `사진에 위치 정보가 없습니다. ${EXIF_HINT}` : `사진에 촬영 정보(EXIF)가 없습니다. ${EXIF_HINT}`;
    drawPlaceModal();
  });
}

/** 📷 사진으로 기록: 사진을 방문 단위로 묶어 장소 기록을 자동 생성 */
function photoAutoRecord() {
  pickFiles(async (files) => {
    if (!files.length) return;
    toast(`사진 ${files.length}장 분석 중…`, 60000);
    const items = await importPhotos(files, S.sel, (i, n) => toast(`사진 분석 중 ${i}/${n}`, 60000));
    if (!items.length) return toast('사진을 불러오지 못했습니다.');
    const groups = groupVisits(items);
    const created = [];
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const gps = g.find(x => x.lat != null);
      const date = (g.find(x => x.date) || {}).date || S.sel;
      let geo = { region: '', name: '', category: '' };
      if (gps) { toast(`장소 찾는 중 ${gi + 1}/${groups.length}`, 60000); geo = await reverseGeocode(gps.lat, gps.lon); }
      const time = (g.find(x => x.time) || {}).time || '';
      const rec = {
        id: rid('pl'), date, category: geo.category || '쇼핑/기타',
        name: geo.name || (geo.region ? `${geo.region} 방문` : `사진 기록${time ? ' ' + time : ''}`),
        region: geo.region, address: '', lat: gps ? gps.lat : null, lon: gps ? gps.lon : null,
        highlight: '', rating: 0, revisit: 0, photos: g.map(x => x.id), needsReview: !geo.name
      };
      savePlaceRecord(rec);
      created.push(rec);
    }
    const noInfo = items.every(x => !x.date && x.lat == null);
    if (S.view === 'places') renderPlaces(); else render();
    if (created.length === 1) {
      openPlaceModal({ id: created[0].id });
      S.pm.exifMsg = noInfo ? `사진에 촬영 정보가 없어 오늘 날짜로 기록했습니다. ${EXIF_HINT}`
        : `✓ 자동 기록됨: ${created[0].date}${created[0].region ? ' · ' + created[0].region : ''}${created[0].needsReview ? ' · 장소명을 확인해 주세요' : ''}`;
      drawPlaceModal();
      toast('방문장소를 자동 기록했습니다.');
    } else {
      toast(`방문장소 ${created.length}곳을 자동 기록했습니다.${created.some(c => c.needsReview) ? ' 이름이 없는 곳은 눌러서 수정하세요.' : ''}`, 4500);
    }
  });
}

function pmSave() {
  const m = S.pm;
  if (!m.name.trim()) { toast('장소명을 입력해 주세요.'); $('#pmName').focus(); return; }
  const rec = {
    id: m.id, date: m.date || S.sel, name: m.name.trim(), category: m.category, region: m.region.trim(),
    address: m.address || '', lat: m.lat, lon: m.lon, highlight: m.highlight.trim(),
    rating: m.rating || 0, revisit: m.revisit || 0, photos: m.photos
  };  // 저장하면 '확인 필요' 표시 해제
  savePlaceRecord(rec);
  const insertAfter = m.insertAfter;
  closeModal();
  toast(m.isNew ? '방문장소를 저장했습니다.' : '수정했습니다.');
  if (insertAfter && S.view === 'diary' && rec.date === S.sel) insertBlocksAfter(insertAfter, [newBlock('place', { placeId: rec.id })]);
  else render();
}
function closeModal() {
  const wasSettings = !!$('#cfRepo');
  $('#modalRoot').innerHTML = '';
  S.pm = null;
  S.em = null;
  if (wasSettings && S.view === 'calendar') renderCalendar(); // 설정 변경(연결 등)을 화면에 반영
}

/* ───────────────────────── 일정(앱에서 직접 추가) ───────────────────────── */
function openEventModal(opts = {}) {
  closePop();
  const ex = opts.id ? S.events[opts.id] : null;
  const nowH = new Date().getHours();
  const defStart = `${String(Math.min(nowH + 1, 23)).padStart(2, '0')}:00`;
  S.em = ex
    ? { ...ex, isNew: false }
    : { id: rid('ev'), title: '', date: opts.date || S.sel, endDate: opts.date || S.sel, allDay: false, start: defStart, end: '',
        location: '', memo: '', alarm: S.cfg.lastAlarm !== undefined ? S.cfg.lastAlarm : 30, isNew: true };
  drawEventModal();
  setTimeout(() => { const t = $('#emTitle'); if (t && S.em && S.em.isNew) t.focus(); }, 50);
}
function drawEventModal() {
  const m = S.em;
  const alarms = m.allDay ? ALARMS_ALLDAY : ALARMS_TIMED;
  if (!alarms.some(([v]) => v === m.alarm)) m.alarm = m.allDay ? -540 : (m.alarm == null ? null : 30);
  const exported = m.exportedAt && !m.isNew;
  const stale = exported && (m.updatedAt || 0) > m.exportedAt;
  $('#modalRoot').innerHTML = `<div class="modal-back" data-act="modalBack"><div class="modal" role="dialog" aria-modal="true" aria-label="일정">
    <h3>${m.isNew ? '🗓️ 새 일정' : '🗓️ 일정 수정'}</h3>
    <div class="field"><label for="emTitle">제목</label><input id="emTitle" data-em="title" value="${esc(m.title)}" placeholder="예: 정기연주회" autocomplete="off" /></div>
    <label class="toggle" style="margin-bottom:12px"><input type="checkbox" id="emAllDay" ${m.allDay ? 'checked' : ''} /> 종일</label>
    <div class="row" style="gap:10px">
      <div class="field" style="flex:1"><label for="emDate">${m.allDay ? '시작일' : '날짜'}</label><input type="date" id="emDate" data-em="date" value="${esc(m.date)}" /></div>
      ${m.allDay ? `<div class="field" style="flex:1"><label for="emEndDate">종료일</label><input type="date" id="emEndDate" data-em="endDate" value="${esc(m.endDate || m.date)}" /></div>` : ''}
    </div>
    ${m.allDay ? '' : `<div class="row" style="gap:10px">
      <div class="field" style="flex:1"><label for="emStart">시작</label><input type="time" id="emStart" data-em="start" value="${esc(m.start)}" /></div>
      <div class="field" style="flex:1"><label for="emEnd">종료</label><input type="time" id="emEnd" data-em="end" value="${esc(m.end)}" placeholder="1시간" /></div>
    </div>`}
    <div class="field"><label for="emAlarm">🔔 알람</label><select id="emAlarm">${alarms.map(([v, l]) => `<option value="${v === null ? '' : v}" ${v === m.alarm ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <div class="help">알람은 휴대폰 캘린더가 울립니다. 저장 후 <b>📲 폰 캘린더에 추가</b>를 눌러 주세요.</div></div>
    <div class="field"><label for="emLoc">장소</label><input id="emLoc" data-em="location" value="${esc(m.location)}" placeholder="선택" /></div>
    <div class="field"><label for="emMemo">메모</label><textarea id="emMemo" data-em="memo" rows="2" placeholder="선택">${esc(m.memo)}</textarea></div>
    ${exported ? `<div class="${stale ? 'warn' : 'status-line ok'}">${stale ? '⚠️ 폰 캘린더에 추가한 뒤 수정했습니다. 폰 캘린더의 기존 일정은 자동으로 바뀌지 않으니, 지우고 다시 추가해 주세요.' : `✓ ${new Date(m.exportedAt).toLocaleDateString('ko-KR')} 폰 캘린더에 추가함`}</div>` : ''}
    <div class="modal-foot" style="flex-wrap:wrap">
      ${m.isNew ? '' : '<button class="btn btn-danger" data-act="evDelete">삭제</button>'}
      <span class="spacer"></span>
      <button class="btn" data-act="evSave">저장</button>
      <button class="btn btn-primary" data-act="evSavePhone">📲 저장 + 폰 캘린더에 추가</button>
    </div>
  </div></div>`;
}
function readEventForm() {
  const m = S.em;
  for (const el of $$('#modalRoot [data-em]')) m[el.dataset.em] = el.value;
  m.allDay = $('#emAllDay').checked;
  const a = $('#emAlarm').value;
  m.alarm = a === '' ? null : Number(a);
}
function evSave() {
  readEventForm();
  const m = S.em;
  if (!m.title.trim()) { toast('제목을 입력해 주세요.'); $('#emTitle').focus(); return null; }
  if (!m.date) { toast('날짜를 선택해 주세요.'); return null; }
  const { isNew, ...rest } = m;
  const rec = normalizeEvent({ ...rest, updatedAt: Date.now() });
  S.events[rec.id] = rec;
  S.eventsRev++;
  S.cfg.lastAlarm = rec.alarm; saveCfg();
  markDirty('e:' + rec.id);
  return rec;
}
/** VALARM 포함 .ics 를 내려받으면 휴대폰 캘린더(삼성·구글·iOS)가 내용이 채워진 채 열림 → '저장' */
function sendToPhoneCalendar(rec) {
  const blob = new Blob([buildICS([rec])], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(rec.title || 'event').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  rec.exportedAt = Date.now();
  markDirty('e:' + rec.id);
}

/* ───────────────────────── 렌더링: 방문장소 ───────────────────────── */
function renderPlaces() {
  const el = $('#view-places');
  const q = S.placeQ.trim().toLowerCase();
  let list = livePlaces()
    .filter(p => S.placeCat === '전체' || p.category === S.placeCat)
    .filter(p => !q || `${p.name} ${p.region} ${p.highlight} ${p.category}`.toLowerCase().includes(q));
  const counts = new Map();
  livePlaces().forEach(p => { const n = normName(p.name); counts.set(n, (counts.get(n) || 0) + 1); });
  if (S.placeSort === 'date') list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  else if (S.placeSort === 'rating') list.sort((a, b) => (b.rating || 0) - (a.rating || 0) || (b.date || '').localeCompare(a.date || ''));
  else if (S.placeSort === 'visits') list.sort((a, b) => (counts.get(normName(b.name)) || 0) - (counts.get(normName(a.name)) || 0) || (b.date || '').localeCompare(a.date || ''));
  const total = livePlaces().length;
  el.innerHTML = `
  <div class="toolbar">
    <input class="search" id="placeQ" type="search" placeholder="장소명, 지역, 하이라이트 검색" value="${esc(S.placeQ)}" />
    <button class="btn" data-act="photoAutoRecord" title="사진의 촬영일·위치로 자동 기록">📷 사진으로</button>
    <button class="btn btn-primary" data-act="newPlace">+ 기록</button>
  </div>
  <div class="filter-bar">
    ${['전체', ...CATEGORIES].map(c => `<button class="pill ${c === S.placeCat ? 'active' : ''}" data-act="placeCat" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
  </div>
  <div class="row small muted" style="margin-bottom:10px">
    <span>${list.length} / ${total}곳</span><span class="spacer"></span>
    <select id="placeSort" aria-label="정렬" style="border:1px solid var(--border);background:var(--surface);border-radius:7px;padding:3px 6px;font-size:13px">
      <option value="date" ${S.placeSort === 'date' ? 'selected' : ''}>최근 방문순</option>
      <option value="rating" ${S.placeSort === 'rating' ? 'selected' : ''}>별점순</option>
      <option value="visits" ${S.placeSort === 'visits' ? 'selected' : ''}>방문 횟수순</option>
    </select>
  </div>
  <div class="place-grid">${list.length ? list.map(p => {
    const vc = counts.get(normName(p.name)) || 1;
    const ph = p.photos || [];
    return `<div class="place-card" data-act="editPlace" data-id="${esc(p.id)}">
      ${ph[0] ? `<div class="photo-count">${photoImg(ph[0], 'place-cover')}${ph.length > 1 ? `<span class="n">+${ph.length - 1}</span>` : ''}</div>` : ''}
      <div class="place-body">
        <div class="row" style="align-items:flex-start"><div class="place-name" style="flex:1">${esc(p.name)}${p.needsReview ? ' <span class="badge cat-4">이름 확인</span>' : ''}</div><span class="badge cat-${catIdx(p.category)}">${esc(p.category)}</span></div>
        <div class="place-meta">📅 ${esc(p.date)} · 📍 ${esc(p.region || '지역 미지정')}${vc > 1 ? ` · <strong>${vc}회 방문</strong>` : ''}</div>
        ${p.highlight ? `<div class="place-hl clamp3">${esc(p.highlight)}</div>` : ''}
        <div class="place-foot">
          ${p.rating ? `<span class="stars">${stars(p.rating)}</span>` : ''}${p.revisit ? `<span class="muted">${'⭐'.repeat(p.revisit)} ${esc(REVISIT[p.revisit])}</span>` : ''}
          <span class="spacer"></span>
          ${liveDiary(p.date) ? `<button class="btn btn-sm" data-act="openDiary" data-date="${esc(p.date)}">📝 일기</button>` : ''}
          <a class="btn btn-sm" href="https://map.naver.com/p/search/${encodeURIComponent(`${p.name} ${p.region || ''}`.trim())}" target="_blank" rel="noopener" data-stop>🗺️</a>
        </div>
      </div></div>`;
  }).join('') : `<div class="empty card">${total ? '조건에 맞는 방문장소가 없습니다.' : '아직 기록한 방문장소가 없습니다.<br/><b>📷 사진으로</b>를 누르면 촬영일·위치로 자동 기록됩니다.'}</div>`}</div>`;
  hydratePhotos(el);
}

/* ───────────────────────── 렌더링: 타임라인 ───────────────────────── */
function dayMatches(k, q) {
  if (!q) return true;
  const d = liveDiary(k);
  const hay = [
    d ? `${d.title} ${d.tags} ${d.mood} ${diaryPlainText(d)}` : '',
    ...placesOn(k).map(p => `${p.name} ${p.region} ${p.highlight} ${p.category}`)
  ].join(' ').toLowerCase();
  return q.split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}
function feedCard(k) {
  const d = liveDiary(k);
  const pls = placesOn(k);
  const photos = [...pls.flatMap(p => p.photos || []), ...(d ? diaryPhotoIds(d) : [])];
  let html = `<div class="feed-card" data-act="openDiary" data-date="${k}">
    <div class="row small muted" style="margin-bottom:4px"><span>🗓️ ${fmtLong(k)}</span><span class="spacer"></span><span>${esc(d ? d.mood || '' : '')}</span></div>`;
  if (d && d.title) html += `<div class="feed-title">${esc(d.icon || '📝')} ${esc(d.title)}</div>`;
  if (photos.length) html += `<div class="feed-photos">${photos.slice(0, 8).map(id => photoImg(id)).join('')}</div>`;
  if (d) {
    const lines = d.blocks.filter(b => TEXTUAL.has(b.type) && b.text).slice(0, 5);
    if (lines.length) {
      html += `<div class="feed-text">${lines.map(b => b.type === 'h1' || b.type === 'h2'
        ? `<p><strong>${esc(b.text)}</strong></p>`
        : `<p class="clamp3">${b.type === 'todo' ? (b.checked ? '☑️ ' : '⬜ ') : b.type === 'bullet' ? '• ' : b.type === 'callout' ? '💡 ' : ''}${esc(b.text)}</p>`).join('')}</div>`;
    }
    if (d.tags) html += `<div class="chips" style="margin-top:6px">${d.tags.split(',').map(t => t.trim()).filter(Boolean).map(t => `<span class="badge cat-1">#${esc(t)}</span>`).join('')}</div>`;
  }
  for (const p of pls) html += `<div class="item item-place" style="margin:8px 0 0"><div class="item-body"><strong>📍 ${esc(p.name)}</strong> <span class="badge cat-${catIdx(p.category)}">${esc(p.category)}</span>${p.highlight ? ` <span class="muted">— ${esc(p.highlight)}</span>` : ''}</div></div>`;
  return html + '</div>';
}
function renderFeed() {
  const el = $('#view-feed');
  const q = S.feedQ.trim().toLowerCase();
  const dates = new Set();
  for (const [k, d] of Object.entries(S.diaries)) if (!isEmptyDiary(d)) dates.add(k);
  for (const p of livePlaces()) if (p.date) dates.add(p.date);
  const sorted = [...dates].sort((a, b) => b.localeCompare(a)).filter(k => dayMatches(k, q));
  const today = todayKey();
  const md = today.slice(5);
  const otd = q ? [] : [...dates].filter(k => k.slice(5) === md && k < today).sort((a, b) => b.localeCompare(a));
  el.innerHTML = `<div class="feed">
    <input class="search" id="feedQ" type="search" placeholder="일기·장소·태그 검색 (공백으로 여러 단어)" value="${esc(S.feedQ)}" />
    ${otd.length ? `<div class="otd"><strong>✨ 지난 오늘</strong><div class="row">${otd.map(k => `<button class="pill" data-act="openDiary" data-date="${k}">${parts(today).y - parts(k).y}년 전 · ${esc((liveDiary(k) || {}).title || placesOn(k).map(p => p.name).join(', ') || '기록')}</button>`).join('')}</div></div>` : ''}
    ${sorted.length ? sorted.slice(0, S.feedLimit).map(feedCard).join('') : `<div class="card empty">${q ? '검색 결과가 없습니다.' : '아직 작성된 기록이 없습니다.'}</div>`}
    ${sorted.length > S.feedLimit ? `<button class="btn" data-act="feedMore">더 보기 (${sorted.length - S.feedLimit})</button>` : ''}
  </div>`;
  hydratePhotos(el);
}

/* ───────────────────────── 설정 ───────────────────────── */
async function openSettings() {
  closePop();
  const c = S.cfg;
  const est = await store.estimate();
  const nv = S.naver;
  $('#modalRoot').innerHTML = `<div class="modal-back" data-act="modalBack"><div class="modal" role="dialog" aria-modal="true" aria-label="설정">
    <h3>⚙️ 설정</h3>
    <h4>☁️ GitHub 동기화 (비공개 데이터 레포)</h4>
    <div class="field"><label for="cfRepo">데이터 레포</label><input id="cfRepo" value="${esc(c.repo)}" placeholder="예: 내아이디/journal-data (직접 입력)" autocapitalize="off" autocorrect="off" spellcheck="false" />
      <div class="help">앱을 올린 공개 레포(journal)와 <b>다른 Private 레포</b>를 사용하세요.</div></div>
    <div class="field"><label for="cfToken">Fine-grained 토큰 (해당 레포 Contents: Read and write)</label><input id="cfToken" type="password" value="${esc(c.token)}" placeholder="github_pat_…" autocomplete="off" /></div>
    <label class="toggle"><input type="checkbox" id="cfAuto" ${c.autoSync ? 'checked' : ''} /> 변경 시 자동 동기화</label>
    <div class="row wrap" style="margin-top:10px"><button class="btn" data-act="cfgTest">연결 확인</button><button class="btn" data-act="cfgSync">지금 동기화</button></div>
    <div id="cfSyncStatus" class="status-line ${S.sync.state === 'error' ? 'err' : ''}">${S.sync.state === 'error' ? esc(S.sync.msg) : syncConfigured() ? `마지막 동기화: ${ago(S.sync.last)} · 업로드 대기 사진 ${Object.keys(S.pending).length}장` : '동기화를 설정하지 않으면 이 기기에만 저장됩니다.'}</div>

    <h4>📅 캘린더 일정 (갤럭시 · 구글 캘린더)</h4>
    <div class="help" style="font-size:12px;line-height:1.6"><b>데이터 레포의 GitHub Actions</b>가 매시간 캘린더의 iCal 주소를 읽어 저장합니다.<br/>
      ① 갤럭시 캘린더 일정을 <b>구글 계정</b>에 저장(기존 일정은 캘린더 관리 › 일정 이동)<br/>
      ② PC에서 구글 캘린더 › 설정 › 내 캘린더 › 캘린더 통합 › <b>비공개 주소(iCal 형식)</b> 복사<br/>
      ③ 아래 <b>연동 설치</b> (토큰에 Workflows 권한 필요 — 없으면 README의 수동 설치)<br/>
      ④ 데이터 레포 시크릿 <code>ICAL_URLS</code>에 ②의 주소 등록 (여러 개는 줄바꿈, <code>이름=주소</code> 형식 가능)
      ${c.repo ? `<br/><a href="https://github.com/${esc(c.repo)}/settings/secrets/actions" target="_blank" rel="noopener">→ ${esc(c.repo)} 시크릿 설정 열기</a>` : ''}</div>
    <div class="row wrap" style="margin-top:8px"><button class="btn" data-act="cfgNaverInstall">① 연동 설치</button><button class="btn" data-act="cfgNaverRun">지금 갱신</button></div>
    <div id="cfNaverStatus" class="status-line ${nv.error ? 'err' : nv.fetchedAt ? 'ok' : ''}">${nv.error ? esc(nv.error) : nv.fetchedAt ? `일정 ${nv.events.length}건 · ${esc((nv.calendars || []).join(', ') || '캘린더')} · ${nv.updatedAt ? ago(nv.updatedAt) + ' 변경' : ago(nv.fetchedAt) + ' 확인'}` : '아직 불러오지 않았습니다.'}</div>
    ${(nv.warnings || []).map(w => `<div class="warn">⚠️ ${esc(w)}</div>`).join('')}

    <h4>💾 백업 · 이전 버전</h4>
    <div class="row wrap"><button class="btn" data-act="exportJson">JSON 내보내기(사진 포함)</button><button class="btn" data-act="importJson">JSON 가져오기</button></div>
    <div class="field" style="margin-top:10px"><label for="cfGist">구버전(v3) Gist ID에서 가져오기</label>
      <div class="row"><input id="cfGist" value="${esc(c.legacyGistId)}" placeholder="Gist ID" autocapitalize="off" spellcheck="false" style="flex:1" /><button class="btn" data-act="legacyImport">가져오기</button></div>
      <div class="help">예전 앱의 Gist 백업을 새 구조로 옮깁니다. 같은 기록은 중복되지 않습니다.</div></div>
    <div class="help muted small">기기 저장 공간: ${est ? `${(est.usage / 1048576).toFixed(1)}MB 사용` : '알 수 없음'} · v${APP_VERSION}</div>

    <div class="modal-foot"><span class="spacer"></span><button class="btn" data-act="closeModal">닫기</button><button class="btn btn-primary" data-act="cfgSave">저장</button></div>
  </div></div>`;
}
function readCfgForm() {
  const v = (id) => ($('#' + id) ? $('#' + id).value.trim() : '');
  S.cfg.repo = v('cfRepo');
  S.cfg.token = v('cfToken');
  S.cfg.autoSync = $('#cfAuto') ? $('#cfAuto').checked : S.cfg.autoSync;
  S.cfg.legacyGistId = v('cfGist');
  return saveCfg();
}
function setCfgStatus(msg, cls = '') {
  const el = $('#cfSyncStatus');
  if (el) { el.className = 'status-line ' + cls; el.textContent = msg; }
}

async function exportJson() {
  await flushDirty();
  const refs = referencedPhotoIds(S.diaries, S.places);
  const photos = {};
  for (const id of refs) { const u = await getPhotoUrl(id); if (u) photos[id] = u; }
  const data = { app: 'yeobaek-journal', schema: SCHEMA, exportedAt: new Date().toISOString(), diaries: pushableDiaries(), places: S.places, events: S.events, photos };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `yeobaek-backup-${todayKey()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`백업 파일을 만들었습니다 (사진 ${Object.keys(photos).length}장).`);
}

async function importData(data) {
  let conv;
  if (data && data.schema >= 4) conv = { diaries: data.diaries || {}, places: data.places || {}, events: data.events || {}, photos: data.photos || {} };
  else conv = convertLegacy(data);
  await store.putPhotos(conv.photos);
  for (const id of Object.keys(conv.photos)) S.pending[id] = Date.now();
  await savePending();
  const md = mergeMaps(pushableDiaries(), conv.diaries);
  const mp = mergeMaps(S.places, conv.places);
  md.pulled.forEach(k => { S.diaries[k] = md.merged[k]; markDirty('d:' + k); });
  mp.pulled.forEach(k => { S.places[k] = mp.merged[k]; markDirty('p:' + k); });
  const me = mergeMaps(S.events, conv.events || {});
  me.pulled.forEach(k => { S.events[k] = me.merged[k]; markDirty('e:' + k); });
  if (me.pulled.length) S.eventsRev++;
  await flushDirty();
  render();
  return { diaries: md.pulled.length, places: mp.pulled.length, photos: Object.keys(conv.photos).length };
}

/* ───────────────────────── 구버전 자동 이전 ───────────────────────── */
async function migrateV3() {
  if (await store.kvGet('migratedV3')) return;
  let msg = '';
  try {
    const oldCfg = JSON.parse(localStorage.getItem(LEGACY_CFG_KEY) || 'null');
    if (oldCfg) {
      if (oldCfg.gistId && !S.cfg.legacyGistId) S.cfg.legacyGistId = oldCfg.gistId;
      await saveCfg();
    }
    const raw = localStorage.getItem(LEGACY_DATA_KEY);
    if (raw) {
      const r = await importData(JSON.parse(raw));
      if (r.diaries || r.places) msg = `이전 버전 기록(일기 ${r.diaries} · 장소 ${r.places})을 옮겼습니다.`;
    }
  } catch (e) {
    console.warn('v3 migration failed', e);
  }
  await store.kvSet('migratedV3', Date.now());
  if (msg) toast(msg, 4000);
}

/* ───────────────────────── 이벤트 위임 ───────────────────────── */
const actions = {
  nav: (el) => go(el.dataset.view),
  month: (el) => { S.calM += +el.dataset.d; if (S.calM < 0) { S.calM = 11; S.calY--; } if (S.calM > 11) { S.calM = 0; S.calY++; } renderCalendar(); },
  goToday: () => { setSel(todayKey()); renderCalendar(); },
  pickDate: (el) => {
    const k = el.dataset.date;
    const p = parts(k);
    const otherMonth = p.m - 1 !== S.calM;
    setSel(k, { moveCal: otherMonth });
    if (otherMonth) renderCalendar();
    else {
      $$('#calGrid .cal-cell.selected').forEach(c => c.classList.remove('selected'));
      el.classList.add('selected');
      renderDayPanel();
      if (window.innerWidth < 860) $('#dayPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  },
  openDiary: (el) => { if (el.dataset.date) setSel(el.dataset.date); go('diary'); },
  dayShift: (el) => { flushDirty(); setSel(addDaysKey(S.sel, +el.dataset.d)); renderDiary(); },
  newPlace: () => openPlaceModal({ date: S.sel }),
  newEvent: () => openEventModal({ date: S.sel }),
  editEvent: (el) => openEventModal({ id: el.dataset.id }),
  evSave: () => { const r = evSave(); if (!r) return; closeModal(); render(); toast('일정을 저장했습니다.'); },
  evSavePhone: () => {
    const r = evSave(); if (!r) return;
    sendToPhoneCalendar(r);
    closeModal(); render();
    toast(r.alarm != null ? '휴대폰 캘린더가 열리면 "저장"을 눌러 주세요. 알람은 휴대폰이 울립니다.' : '휴대폰 캘린더가 열리면 "저장"을 눌러 주세요.', 5000);
  },
  evDelete: () => {
    const m = S.em;
    if (!confirm(`'${m.title}' 일정을 삭제할까요?${m.exportedAt ? '\n(휴대폰 캘린더에 추가한 일정은 휴대폰에서 따로 지워 주세요)' : ''}`)) return;
    S.events[m.id] = { id: m.id, deleted: true, updatedAt: Date.now() };
    S.eventsRev++;
    markDirty('e:' + m.id);
    closeModal(); render(); toast('일정을 삭제했습니다.');
  },
  editPlace: (el) => openPlaceModal({ id: el.dataset.id }),
  eventToPlace: (el) => {
    const o = S.dayOccs.get(el.dataset.occ);
    if (!o) return;
    openPlaceModal({ date: o.startKey, dateFixed: true, name: o.location || o.title, highlight: `일정: ${o.title}` });
  },
  eventToDiary: (el) => {
    const o = S.dayOccs.get(el.dataset.occ);
    if (!o) return;
    if (S.view !== 'diary') { setSel(S.sel); go('diary'); }
    insertBlocksAfter(S.lastFocusBid, [eventBlock(o)], { focus: false });
    toast('일정을 일기에 넣었습니다.');
  },
  insertPlace: (el) => insertBlocksAfter(S.lastFocusBid, [newBlock('place', { placeId: el.dataset.id })], { focus: false }),
  appendBlock: (el) => {
    const t = el.dataset.type;
    if (t === 'photo') return addPhotosToDiary(S.lastFocusBid);
    const d = curDiary();
    const last = d.blocks[d.blocks.length - 1];
    if (TEXTUAL.has(t) && last && last.type === 'text' && !last.text) { setBlockType(last.id, t); return; }
    const nb = newBlock(t === 'divider' ? 'divider' : t);
    insertBlocksAfter(d.blocks[d.blocks.length - 1].id, [nb]);
  },
  cycleCover: () => { const d = curDiary(); d.cover = ((d.cover || 0) + 1) % COVERS.length; $('#view-diary .cover').style.background = COVERS[d.cover]; diaryChanged(); },
  pickIcon: (el) => openPop(`<div class="pop-title">아이콘</div><div class="emoji-grid">${ICONS.map(i => `<button data-act="setIcon" data-icon="${i}">${i}</button>`).join('')}</div>`, el),
  setIcon: (el) => { const d = curDiary(); d.icon = el.dataset.icon; $('#view-diary .page-icon').textContent = d.icon; diaryChanged(); closePop(); },
  pageMenu: (el) => openPop(`
    <button class="pop-item" data-act="goCalendarDay"><span class="ico">🗓️</span>캘린더에서 보기</button>
    <button class="pop-item" data-act="newPlace"><span class="ico">📍</span>이 날의 방문장소 기록</button>
    <hr /><button class="pop-item danger" data-act="deleteDiary"><span class="ico">🗑</span>이 날의 일기 삭제</button>`, el),
  goCalendarDay: () => { closePop(); go('calendar'); },
  deleteDiary: () => {
    closePop();
    if (!confirm(`${fmtLong(S.sel)} 일기를 삭제할까요? (방문장소 기록은 유지됩니다)`)) return;
    S.diaries[S.sel] = { date: S.sel, deleted: true, updatedAt: Date.now() };
    markDirty('d:' + S.sel);
    toast('일기를 삭제했습니다.');
    go('calendar');
  },
  blockMenu: (el) => openBlockMenu(el),
  blkMove: (el) => {
    const d = curDiary(); const i = blockIndex(el.dataset.bid); const j = i + +el.dataset.d;
    closePop();
    if (j < 0 || j >= d.blocks.length) return;
    [d.blocks[i], d.blocks[j]] = [d.blocks[j], d.blocks[i]];
    diaryChanged(); renderBlocks(); focusBlock(el.dataset.bid);
  },
  blkType: (el) => setBlockType(el.dataset.bid, el.dataset.type),
  blkDup: (el) => {
    const d = curDiary(); const i = blockIndex(el.dataset.bid);
    closePop();
    d.blocks.splice(i + 1, 0, { ...JSON.parse(JSON.stringify(d.blocks[i])), id: rid('b') });
    diaryChanged(); renderBlocks();
  },
  blkDel: (el) => {
    const d = curDiary(); const i = blockIndex(el.dataset.bid);
    closePop();
    d.blocks.splice(i, 1);
    if (!d.blocks.length) d.blocks.push(newBlock('text'));
    diaryChanged(); renderBlocks();
  },
  slashPick: (el) => slashPick(+el.dataset.i),
  viewPhoto: (el) => {
    if (!el.src || el.src.startsWith('data:image/gif')) return;
    $('#popRoot').innerHTML = `<div class="lightbox" data-act="closeLightbox"><img src="${el.src}" alt="" /></div>`;
  },
  closeLightbox: () => { $('#popRoot').innerHTML = ''; },
  placeCat: (el) => { S.placeCat = el.dataset.cat; renderPlaces(); },
  feedMore: () => { S.feedLimit += 20; renderFeed(); },
  // 장소 모달
  pmAddPhoto: () => pmAddPhotos(),
  pmRemovePhoto: (el) => { S.pm.photos.splice(+el.dataset.i, 1); drawPlaceModal(); },
  pmCat: (el) => { S.pm.category = el.dataset.cat; S.pm.catTouched = true; drawPlaceModal(); },
  photoAutoRecord: () => photoAutoRecord(),
  pmRate: (el) => { const n = +el.dataset.n; S.pm.rating = S.pm.rating === n ? 0 : n; drawPlaceModal(); },
  pmRevisit: (el) => { const n = +el.dataset.n; S.pm.revisit = S.pm.revisit === n ? 0 : n; drawPlaceModal(); },
  pmSave: () => pmSave(),
  pmDelete: () => {
    if (!confirm('이 방문장소 기록을 삭제할까요?')) return;
    deletePlaceRecord(S.pm.id);
    closeModal();
    toast('삭제했습니다.');
    render();
  },
  closeModal: () => closeModal(),
  modalBack: (el, e) => { if (e.target === el) closeModal(); },
  // 상단
  syncNow: () => {
    if (!syncConfigured() || S.sync.state === 'error') { openSettings(); if (S.sync.state === 'error') toast(S.sync.msg, 4000); return; }
    runSync({ manual: true });
  },
  refreshNaver: () => refreshNaver({ dispatch: true }),
  openSettings: () => openSettings(),
  // 설정
  cfgSave: async () => { await readCfgForm(); closeModal(); setSyncState(syncConfigured() ? 'pending' : 'off'); toast('설정을 저장했습니다.'); if (syncConfigured()) { runSync(); refreshNaver({ silent: true }); } else render(); },
  cfgTest: async () => {
    await readCfgForm();
    if (!S.cfg.repo) { $('#cfRepo').focus(); return setCfgStatus('데이터 레포 칸이 비어 있습니다. 회색 글씨는 예시이니 "아이디/레포이름"을 직접 입력하세요.', 'err'); }
    if (!S.cfg.token) { $('#cfToken').focus(); return setCfgStatus('토큰 칸이 비어 있습니다.', 'err'); }
    setCfgStatus('확인 중…');
    try {
      const info = await new GitHubRepo(S.cfg).check();
      if (!info.private) setCfgStatus(`⚠️ ${info.fullName} 은(는) 공개(Public) 레포입니다! 일기가 누구에게나 보입니다. Private 레포를 사용하세요.`, 'err');
      else if (!info.canPush) setCfgStatus('레포는 보이지만 쓰기 권한이 없습니다(토큰의 Contents 권한 확인).', 'err');
      else setCfgStatus(`✓ ${info.fullName} (Private) 연결 확인`, 'ok');
    } catch (e) { setCfgStatus(e.message, 'err'); }
  },
  cfgSync: async () => {
    await readCfgForm();
    setCfgStatus('동기화 중…');
    await runSync({ manual: true });
    setCfgStatus(S.sync.state === 'error' ? S.sync.msg : `✓ 동기화 완료 · ${ago(S.sync.last)}`, S.sync.state === 'error' ? 'err' : 'ok');
  },
  cfgNaverInstall: async () => { await readCfgForm(); await installNaverSync(); },
  cfgNaverRun: async () => { await readCfgForm(); closeModal(); await refreshNaver({ dispatch: true }); },
  exportJson: () => exportJson(),
  importJson: () => pickFiles(async (files) => {
    if (!files[0]) return;
    try {
      const r = await importData(JSON.parse(await files[0].text()));
      toast(`가져오기 완료: 일기 ${r.diaries} · 장소 ${r.places} · 사진 ${r.photos}`, 4000);
    } catch (e) { toast('가져오기 실패: ' + e.message, 4000); }
  }, { multiple: false, accept: 'application/json,.json' }),
  legacyImport: async () => {
    await readCfgForm();
    if (!S.cfg.legacyGistId) return toast('Gist ID를 입력해 주세요.');
    toast('구버전 Gist를 불러오는 중…');
    try {
      const r = await importData(await fetchLegacyGist(S.cfg.legacyGistId));
      toast(`구버전에서 일기 ${r.diaries} · 장소 ${r.places} · 사진 ${r.photos}장을 가져왔습니다.`, 4500);
    } catch (e) { toast('가져오기 실패: ' + e.message, 4500); }
  }
};

function bindEvents() {
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-stop]')) return;
    const el = e.target.closest('[data-act]');
    if (S.pop && !e.target.closest('#pop') && !(el && ['blockMenu', 'pickIcon', 'pageMenu'].includes(el.dataset.act))) closePop();
    if (!el) return;
    const fn = actions[el.dataset.act];
    if (fn) fn(el, e);
  });
  // 팝오버 안을 눌러도 텍스트 영역 포커스(키보드)가 유지되도록
  document.addEventListener('pointerdown', (e) => { if (e.target.closest('#pop')) e.preventDefault(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (S.pop) closePop();
      else if ($('#modalRoot').innerHTML) closeModal();
    }
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.closest('#blocks')) return onBlockInput(e);
    if (t.id === 'pTitle') { curDiary().title = t.value; diaryChanged(); }
    else if (t.id === 'pTags') { curDiary().tags = t.value; diaryChanged(); }
    else if (t.dataset.pm && S.pm) {
      S.pm[t.dataset.pm] = t.value;
      if (t.dataset.pm === 'date') S.pm.dateTouched = true;
    } else if (t.id === 'placeQ') { S.placeQ = t.value; debounce('pq', () => { renderPlaces(); const i = $('#placeQ'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 200); }
    else if (t.id === 'feedQ') { S.feedQ = t.value; S.feedLimit = 20; debounce('fq', () => { renderFeed(); const i = $('#feedQ'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250); }
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'pMood') { curDiary().mood = t.value; diaryChanged(); }
    else if (t.id === 'diaryDate' && t.value) { flushDirty(); setSel(t.value); renderDiary(); }
    else if (t.id === 'placeSort') { S.placeSort = t.value; renderPlaces(); }
    else if (t.id === 'emAllDay' && S.em) { readEventForm(); S.em.alarm = S.em.allDay ? -540 : 30; drawEventModal(); }
    else if (t.hasAttribute('data-todo')) {
      const b = getBlock(t.closest('[data-bid]').dataset.bid);
      b.checked = t.checked;
      t.closest('.blk').classList.toggle('done', t.checked);
      diaryChanged();
    } else if (t.id === 'filePicker') {
      const files = [...t.files];
      const cb = fileCb;
      fileCb = null;
      if (cb) cb(files);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('#blocks')) onBlockKeydown(e);
    else if (e.target.id === 'pTitle' && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      const first = curDiary().blocks.find(b => TEXTUAL.has(b.type));
      if (first) focusBlock(first.id, 0);
    }
  });
  document.addEventListener('focusin', (e) => {
    const blk = e.target.closest && e.target.closest('#blocks [data-bid]');
    if (blk) S.lastFocusBid = blk.dataset.bid;
  });
  // 화면 키보드가 올라오면(visualViewport가 줄어들면) 하단 내비를 숨겨 입력 영역 확보
  if (window.visualViewport) {
    const vv = window.visualViewport;
    const onVV = () => document.body.classList.toggle('kb-open', vv.height < window.innerHeight * 0.78);
    vv.addEventListener('resize', onVV);
  }
  // 캘린더 좌우 스와이프로 월 이동
  let sx = null, sy = null;
  document.addEventListener('touchstart', (e) => { if (e.target.closest('#calGrid')) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; } else sx = null; }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) actions.month({ dataset: { d: dx < 0 ? 1 : -1 } });
  }, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushDirty();
      if (syncConfigured() && S.sync.state === 'pending') runSync();
    } else {
      if (syncConfigured() && Date.now() - S.sync.last > 60000) scheduleSync(300);
      if (syncConfigured() && Date.now() - (S.naver.fetchedAt || 0) > NAVER_TTL) refreshNaver({ silent: true });
    }
  });
  window.addEventListener('online', () => scheduleSync(500));
  window.addEventListener('pagehide', () => flushDirty());
  window.addEventListener('resize', () => { if (S.pop && !S.slash) closePop(); });
}
const debTimers = {};
function debounce(key, fn, ms) { clearTimeout(debTimers[key]); debTimers[key] = setTimeout(fn, ms); }

/* ───────────────────────── 시작 ───────────────────────── */
async function init() {
  bindEvents();
  try {
    const r = await store.loadRecords();
    S.diaries = r.diaries;
    S.places = r.places;
    S.events = r.events || {};
    S.cfg = { ...S.cfg, ...((await store.kvGet('cfg')) || {}) };
    S.pending = (await store.kvGet('pending')) || {};
    S.naver = { ...S.naver, ...((await store.kvGet('naver')) || {}) };
    S.sync.last = (await store.kvGet('lastSync')) || 0;
    await migrateV3();
  } catch (e) {
    toast('기기 저장소를 열 수 없습니다: ' + (e.message || e), 6000);
  }
  setSyncState(syncConfigured() ? (S.sync.last ? 'ok' : 'pending') : 'off');
  render();
  store.persist();
  if (syncConfigured() && Date.now() - (S.naver.fetchedAt || 0) > NAVER_TTL) refreshNaver({ silent: true });
  if (syncConfigured()) scheduleSync(600);
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* noop */ });
  }
  // 자정이 지나면 '오늘' 표시 갱신
  let lastDay = todayKey();
  setInterval(() => { const t = todayKey(); if (t !== lastDay) { lastDay = t; if (S.view === 'calendar') renderCalendar(); } }, 60000);
}

init();

// 디버깅/테스트용
window.__yeobaek = { S, store, runSync, render };
