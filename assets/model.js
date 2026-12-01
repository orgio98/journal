// 여백의 기록 — 데이터 모델 & 병합 규칙 (순수 함수, Node 테스트 가능)
//
// 레코드 구조
//  diary  : { date, title, icon, cover, mood, tags, blocks[], updatedAt, deleted? }
//  place  : { id, date, name, category, region, address, lat, lon, highlight,
//             rating(0~5), revisit(0~3), photos[photoId], updatedAt, deleted? }
//  block  : { id, type, text?, checked?, photoId?, caption?, placeId?, event? }
//  photo  : 'ph_YYYYMM_xxxx' → dataURL(JPEG)  (레코드와 분리 저장)
//
// 동기화는 레코드 단위 Last-Writer-Wins(updatedAt) + 삭제 표시(tombstone)

export const SCHEMA = 4;

export const CATEGORIES = ['식당/카페', '관광지/명소', '공연/전시/문화', '숙소/여행', '쇼핑/기타'];
export const REVISIT = { 3: '꼭 다시 가고 싶음', 2: '기회 되면 재방문', 1: '한 번으로 충분' };
export const MOODS = ['😊 평온함', '✨ 영감/즐거움', '🏃 바쁨/집중', '☕ 여유로움', '🌧️ 피곤함', '😢 울적함', '🔥 뿌듯함'];

export function rid(prefix) {
  const r = (globalThis.crypto && crypto.getRandomValues)
    ? Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(36).padStart(2, '0')).join('').slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${r}`;
}

export function newPhotoId(dateKey) {
  const ym = String(dateKey || '').replace(/-/g, '').slice(0, 6) || '000000';
  return `ph_${ym}_${rid('x').slice(2)}`;
}

/** 사진 번들(월) 이름: ph_202612_xxx → 202612 */
export function photoBundle(id) {
  const m = String(id).match(/^ph_(?:legacy_)?(\d{6})_/);
  return m ? m[1] : 'misc';
}

export function isEmptyDiary(d) {
  if (!d || d.deleted) return true;
  if ((d.title || '').trim()) return false;
  if ((d.tags || '').trim()) return false;
  return !(d.blocks || []).some(b =>
    (b.text && b.text.trim()) || b.type === 'photo' || b.type === 'place' || b.type === 'event' || b.type === 'divider');
}

export function diaryPlainText(d) {
  return (d && d.blocks ? d.blocks : [])
    .map(b => b.text || b.caption || (b.event && b.event.title) || '')
    .filter(Boolean).join(' ');
}

export function diaryPhotoIds(d) {
  return (d && d.blocks ? d.blocks : []).filter(b => b.type === 'photo' && b.photoId).map(b => b.photoId);
}

export function referencedPhotoIds(diaries, places) {
  const set = new Set();
  for (const d of Object.values(diaries)) if (!d.deleted) diaryPhotoIds(d).forEach(id => set.add(id));
  for (const p of Object.values(places)) if (!p.deleted) (p.photos || []).forEach(id => set.add(id));
  return set;
}

/**
 * 레코드 맵 병합(LWW). 동률이면 local 유지.
 * @returns {{ merged, pulled: string[], pushNeeded: boolean }}
 *   pulled: 원격 값으로 바뀐 로컬 키, pushNeeded: 원격에 없는/오래된 키 존재
 */
export function mergeMaps(local = {}, remote = {}) {
  const merged = {};
  const pulled = [];
  let pushNeeded = false;
  const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
  for (const k of keys) {
    const a = local[k], b = remote[k];
    if (a && !b) { merged[k] = a; pushNeeded = true; }
    else if (!a && b) { merged[k] = b; pulled.push(k); }
    else if ((b.updatedAt || 0) > (a.updatedAt || 0)) { merged[k] = b; pulled.push(k); }
    else {
      merged[k] = a;
      if ((a.updatedAt || 0) > (b.updatedAt || 0)) pushNeeded = true;
    }
  }
  return { merged, pulled, pushNeeded };
}

/** 오래된 tombstone 정리(기본 180일). 그보다 오래 오프라인인 기기는 삭제가 되살아날 수 있음 */
export function pruneTombstones(map, now = Date.now(), maxAgeDays = 180) {
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (v.deleted && now - (v.updatedAt || 0) > maxAgeDays * 86400000) continue;
    out[k] = v;
  }
  return out;
}

/* ───────── 구버전(v3: index.html 단일 파일 + localStorage/Gist) 변환 ───────── */

const LEGACY_REVISIT = [['⭐⭐⭐', 3], ['⭐⭐', 2], ['⭐', 1]];

function isLegacySample(kind, rec) {
  if (kind === 'place') return rec.id === 'pl_1' && rec.name === '롯데콘서트홀' && /^교향곡 2악장/.test(rec.highlight || '');
  if (kind === 'diary') return rec.title === '연주회와 함께한 차분한 저녁' && (rec.blocks || []).some(b => b.id === 'b3' && b.placeId === 'pl_1');
  return false;
}

/**
 * v3 데이터({places:[], diaries:{}, naverEvents, updatedAt}) → v4 레코드 + 분리된 사진
 * 사진 ID는 결정적으로 생성해 두 기기가 같은 구버전 Gist를 변환해도 충돌하지 않음
 */
export function convertLegacy(data) {
  const out = { diaries: {}, places: {}, photos: {} };
  if (!data || typeof data !== 'object') return out;
  const ts = data.updatedAt || 1;
  const ym = (date) => String(date || '').replace(/-/g, '').slice(0, 6) || '000000';
  const safe = (s) => String(s).replace(/[^A-Za-z0-9]/g, '').slice(0, 24) || 'x';

  for (const p of Array.isArray(data.places) ? data.places : []) {
    if (!p || !p.id || isLegacySample('place', p)) continue;
    const photos = [];
    if (p.photo && /^data:image\//.test(p.photo)) {
      const id = `ph_legacy_${ym(p.date)}_${safe(p.id)}`;
      out.photos[id] = p.photo;
      photos.push(id);
    }
    let revisit = 0;
    for (const [star, n] of LEGACY_REVISIT) if (String(p.revisit || '').startsWith(star)) { revisit = n; break; }
    out.places[p.id] = {
      id: p.id, date: p.date || '', name: p.name || '', category: p.category || '쇼핑/기타',
      region: p.region || '', address: '', lat: null, lon: null,
      highlight: p.highlight || '', rating: 0, revisit, photos, updatedAt: ts
    };
  }

  for (const [date, d] of Object.entries(data.diaries || {})) {
    if (!d || isLegacySample('diary', d)) continue;
    const blocks = (d.blocks || []).map(b => {
      if (b.type === 'photo') {
        if (!b.photo) return null;
        const id = `ph_legacy_${ym(date)}_${safe(date)}${safe(b.id)}`;
        out.photos[id] = b.photo;
        return { id: b.id, type: 'photo', photoId: id, caption: b.caption || '' };
      }
      if (b.type === 'place') return out.places[b.placeId] ? { id: b.id, type: 'place', placeId: b.placeId } : null;
      return { id: b.id, type: b.type || 'text', text: b.text || '', checked: !!b.checked };
    }).filter(Boolean);
    const rec = {
      date, title: d.title || '', icon: d.icon || '🌿', cover: d.coverIdx || 0,
      mood: d.mood || '', tags: d.tags || '', blocks, updatedAt: ts
    };
    if (!isEmptyDiary(rec)) out.diaries[date] = rec;
  }
  return out;
}
