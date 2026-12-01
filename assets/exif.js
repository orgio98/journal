// 여백의 기록 — 사진 촬영 정보(EXIF) 파서 (외부 라이브러리 없음)
// JPEG(APP1)와 HEIC/기타(파일 안의 "Exif\0\0" + TIFF 헤더 탐색)를 지원합니다.
// 반환: { date:'YYYY-MM-DD', time:'HH:MM', lat, lon, hasExif }

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

function findTiffStart(u8) {
  // JPEG: SOI 다음 세그먼트들 중 APP1 "Exif\0\0"
  if (u8[0] === 0xFF && u8[1] === 0xD8) {
    let p = 2;
    while (p + 4 < u8.length && u8[p] === 0xFF) {
      const marker = u8[p + 1];
      const len = (u8[p + 2] << 8) | u8[p + 3];
      if (marker === 0xE1 && u8[p + 4] === 0x45 && u8[p + 5] === 0x78 && u8[p + 6] === 0x69 && u8[p + 7] === 0x66 && u8[p + 8] === 0 && u8[p + 9] === 0) {
        return p + 10;
      }
      if (marker === 0xDA || len < 2) break; // 이미지 데이터 시작
      p += 2 + len;
    }
  }
  // 그 외(HEIC 등): "Exif\0\0" 뒤에 TIFF 헤더가 오는 위치 탐색
  for (let i = 0; i + 10 < u8.length; i++) {
    if (u8[i] === 0x45 && u8[i + 1] === 0x78 && u8[i + 2] === 0x69 && u8[i + 3] === 0x66 && u8[i + 4] === 0 && u8[i + 5] === 0) {
      const t = i + 6;
      if ((u8[t] === 0x49 && u8[t + 1] === 0x49 && u8[t + 2] === 0x2A && u8[t + 3] === 0) ||
          (u8[t] === 0x4D && u8[t + 1] === 0x4D && u8[t + 2] === 0 && u8[t + 3] === 0x2A)) return t;
    }
  }
  return -1;
}

/** @param {ArrayBuffer} buf */
export function parseExif(buf) {
  const u8 = new Uint8Array(buf);
  const out = { hasExif: false };
  const t = findTiffStart(u8);
  if (t < 0 || t + 8 > u8.length) return out;
  const dv = new DataView(buf);
  const le = u8[t] === 0x49;
  const u16 = (o) => dv.getUint16(o, le);
  const u32 = (o) => dv.getUint32(o, le);
  const inRange = (o, n = 1) => o >= 0 && o + n <= u8.length;

  function readIfd(off) {
    const tags = {};
    const at = t + off;
    if (!inRange(at, 2)) return tags;
    const n = u16(at);
    for (let i = 0; i < n && i < 400; i++) {
      const e = at + 2 + i * 12;
      if (!inRange(e, 12)) break;
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      const size = (TYPE_SIZE[type] || 1) * count;
      const vOff = size <= 4 ? e + 8 : t + u32(e + 8);
      if (!inRange(vOff, Math.min(size, 4096))) continue;
      tags[tag] = { type, count, vOff };
    }
    return tags;
  }
  const ascii = (v) => {
    let s = '';
    for (let i = 0; i < v.count && i < 64; i++) { const c = u8[v.vOff + i]; if (!c) break; s += String.fromCharCode(c); }
    return s.trim();
  };
  const rationals = (v) => {
    const a = [];
    for (let i = 0; i < v.count && i < 4; i++) {
      const o = v.vOff + i * 8;
      const num = v.type === 10 ? dv.getInt32(o, le) : u32(o);
      const den = v.type === 10 ? dv.getInt32(o + 4, le) : u32(o + 4);
      a.push(den ? num / den : 0);
    }
    return a;
  };

  const ifd0 = readIfd(u32(t + 4));
  out.hasExif = true;
  let dateStr = '';
  if (ifd0[0x8769]) {
    const exif = readIfd(u32(ifd0[0x8769].vOff));
    if (exif[0x9003]) dateStr = ascii(exif[0x9003]);      // DateTimeOriginal
    else if (exif[0x9004]) dateStr = ascii(exif[0x9004]); // CreateDate
  }
  if (!dateStr && ifd0[0x0132]) dateStr = ascii(ifd0[0x0132]); // DateTime
  const m = dateStr.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2})/);
  if (m && m[1] !== '0000') { out.date = `${m[1]}-${m[2]}-${m[3]}`; out.time = `${m[4]}:${m[5]}`; }

  if (ifd0[0x8825]) {
    const g = readIfd(u32(ifd0[0x8825].vOff));
    if (g[2] && g[4]) {
      const [ld, lm, ls] = rationals(g[2]);
      const [od, om, os] = rationals(g[4]);
      let lat = ld + (lm || 0) / 60 + (ls || 0) / 3600;
      let lon = od + (om || 0) / 60 + (os || 0) / 3600;
      if (g[1] && ascii(g[1]).toUpperCase() === 'S') lat = -lat;
      if (g[3] && ascii(g[3]).toUpperCase() === 'W') lon = -lon;
      if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        out.lat = Math.round(lat * 1e6) / 1e6;
        out.lon = Math.round(lon * 1e6) / 1e6;
      }
    }
  }
  return out;
}

/** File/Blob → EXIF. 앞부분 1MB에서 못 찾으면(HEIC 등) 전체(최대 40MB)에서 재시도 */
export async function readExifFromFile(file) {
  try {
    let r = parseExif(await file.slice(0, 1024 * 1024).arrayBuffer());
    if (!r.hasExif && file.size > 1024 * 1024 && file.size < 40 * 1024 * 1024) r = parseExif(await file.arrayBuffer());
    return r;
  } catch {
    return { hasExif: false };
  }
}

/** 두 좌표 사이 거리(m) */
export function distanceM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * 사진들을 '한 번의 방문' 단위로 묶기: 날짜가 다르거나, 300m 넘게 떨어졌거나, 3시간 넘게 차이 나면 새 방문
 * @param {Array<{date?, time?, lat?, lon?}>} items (원래 순서 유지용 index 포함 가능)
 */
export function groupVisits(items, { maxDistM = 300, maxGapMin = 180 } = {}) {
  const sorted = [...items].sort((a, b) => `${a.date || '9999'} ${a.time || ''}`.localeCompare(`${b.date || '9999'} ${b.time || ''}`));
  const groups = [];
  const mins = (t) => { const [h, m] = (t || '00:00').split(':').map(Number); return h * 60 + m; };
  for (const it of sorted) {
    const g = groups[groups.length - 1];
    const last = g && g[g.length - 1];
    const anchor = g && g.find(x => x.lat != null);
    let same = !!g && last.date === it.date;
    if (same && anchor && it.lat != null && distanceM(anchor, it) > maxDistM) same = false;
    if (same && last.time && it.time && mins(it.time) - mins(last.time) > maxGapMin) same = false;
    if (same) g.push(it); else groups.push([it]);
  }
  return groups;
}
