// 여백의 기록 — iCalendar(.ics) 파서 & 반복 일정 전개기
// 순수 모듈(DOM 의존 없음): 브라우저와 Node 테스트에서 동일하게 사용합니다.
//
// 지원 범위
//  - 줄 접힘(unfolding), 텍스트 이스케이프(\n \, \; \\)
//  - DTSTART/DTEND/DURATION, 종일(VALUE=DATE)·여러 날 일정
//  - TZID(Intl 기반 변환), UTC(Z), floating 시간
//  - RRULE: DAILY/WEEKLY/MONTHLY/YEARLY + INTERVAL, COUNT, UNTIL, BYDAY(서수 포함),
//           BYMONTHDAY, BYMONTH, WKST
//  - EXDATE, RECURRENCE-ID(수정된 반복 회차), STATUS:CANCELLED
//  - 여러 VCALENDAR가 이어 붙은 텍스트(여러 캘린더 프록시), X-WR-CALNAME

const DAY_MS = 86400000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/* ───────────────────────── 날짜 유틸 ───────────────────────── */

export function pad(n, w = 2) { return String(n).padStart(w, '0'); }

/** 기기 로컬 기준 YYYY-MM-DD */
export function localDateKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 'YYYY-MM-DD' → UTC 자정 ms (달력 산술 전용) */
function keyToUtc(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function utcToKey(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
export function addDaysKey(key, n) { return utcToKey(keyToUtc(key) + n * DAY_MS); }

const dtfCache = new Map();
function getDtf(tz) {
  if (!dtfCache.has(tz)) {
    dtfCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }));
  }
  return dtfCache.get(tz);
}

export function isValidTz(tz) {
  if (!tz) return false;
  try { getDtf(tz); return true; } catch { return false; }
}

function tzOffsetMs(utcMs, tz) {
  const parts = {};
  for (const p of getDtf(tz).formatToParts(new Date(utcMs))) parts[p.type] = p.value;
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return asUtc - utcMs;
}

/**
 * 벽시계 시간(w) + 시간대(tz) → epoch ms
 * tz: 'UTC' | IANA 이름 | null(floating = 기기 로컬)
 */
export function wallToMs(w, tz) {
  if (tz === 'UTC') return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  if (!tz) return new Date(w.y, w.mo - 1, w.d, w.h, w.mi, w.s).getTime();
  const guess = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  const off1 = tzOffsetMs(guess, tz);
  let t = guess - off1;
  const off2 = tzOffsetMs(t, tz);
  if (off2 !== off1) t = guess - off2;
  return t;
}

/* ───────────────────────── 파싱 ───────────────────────── */

export function unescapeText(v) {
  return String(v || '').replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

function parseLine(line) {
  // NAME;PARAM=a;PARAM2="x:y":VALUE  — 따옴표 안의 ':'는 구분자가 아님
  let inQ = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQ = !inQ;
    else if (c === ':' && !inQ) { colon = i; break; }
  }
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segs = [];
  let cur = '';
  inQ = false;
  for (const c of head) {
    if (c === '"') { inQ = !inQ; continue; }
    if (c === ';' && !inQ) { segs.push(cur); cur = ''; continue; }
    cur += c;
  }
  segs.push(cur);
  const name = segs.shift().toUpperCase();
  const params = {};
  for (const s of segs) {
    const eq = s.indexOf('=');
    if (eq > 0) params[s.slice(0, eq).toUpperCase()] = s.slice(eq + 1);
  }
  return { name, params, value };
}

/** 'YYYYMMDD' 또는 'YYYYMMDDTHHMMSS[Z]' → { date:true, key } | { w, tz } */
function parseDateValue(value, params, fallbackTz) {
  const v = String(value || '').trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (h === undefined || params.VALUE === 'DATE') {
    return { date: true, key: `${y}-${mo}-${d}` };
  }
  let tz = null;
  if (z) tz = 'UTC';
  else if (params.TZID) {
    const id = params.TZID.replace(/^\//, '');
    tz = isValidTz(id) ? id : (fallbackTz || null);
  } else tz = fallbackTz || null;
  return { date: false, w: { y: +y, mo: +mo, d: +d, h: +h, mi: +mi, s: +(s || 0) }, tz };
}

function parseDuration(v) {
  const m = String(v || '').match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const sign = m[1] === '-' ? -1 : 1;
  const [w, d, h, mi, s] = m.slice(2).map(x => +(x || 0));
  return sign * ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000;
}

function parseRRule(v) {
  const r = {};
  for (const part of String(v || '').split(';')) {
    const [k, val] = part.split('=');
    if (k && val !== undefined) r[k.toUpperCase()] = val;
  }
  if (!r.FREQ) return null;
  const out = {
    freq: r.FREQ.toUpperCase(),
    interval: Math.max(1, parseInt(r.INTERVAL || '1', 10) || 1),
    count: r.COUNT ? parseInt(r.COUNT, 10) : null,
    until: r.UNTIL || null,
    wkst: WEEKDAYS.indexOf((r.WKST || 'MO').toUpperCase()),
    byday: [],
    bymonthday: [],
    bymonth: []
  };
  if (out.wkst < 0) out.wkst = 1;
  if (r.BYDAY) {
    for (const t of r.BYDAY.split(',')) {
      const mm = t.trim().toUpperCase().match(/^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/);
      if (mm) out.byday.push({ n: mm[1] ? parseInt(mm[1], 10) : 0, wd: WEEKDAYS.indexOf(mm[2]) });
    }
  }
  if (r.BYMONTHDAY) out.bymonthday = r.BYMONTHDAY.split(',').map(x => parseInt(x, 10)).filter(Number.isFinite);
  if (r.BYMONTH) out.bymonth = r.BYMONTH.split(',').map(x => parseInt(x, 10)).filter(Number.isFinite);
  return out;
}

/** dateVal → 비교용 키(종일: 'YYYY-MM-DD', 시간: ms) */
function instantOf(dv) {
  return dv.date ? dv.key : wallToMs(dv.w, dv.tz);
}

/**
 * ICS 텍스트 → 정규화된 이벤트 배열(JSON 직렬화 가능)
 * @param {string} text
 * @param {{defaultTz?: string}} [opts]  TZID 없는 floating 시간에 적용할 시간대(기본: 기기 로컬)
 * @returns {{events: object[], warnings: string[], calendars: string[]}}
 */
export function parseICS(text, opts = {}) {
  const defaultTz = opts.defaultTz && isValidTz(opts.defaultTz) ? opts.defaultTz : null;
  const lines = String(text || '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events = [];
  const warnings = [];
  const calendars = [];
  const stack = [];
  let calName = '';
  let calTz = null;
  let ev = null;

  for (const raw of lines) {
    if (!raw) continue;
    const p = parseLine(raw);
    if (!p) continue;
    if (p.name === 'BEGIN') {
      const comp = p.value.trim().toUpperCase();
      stack.push(comp);
      if (comp === 'VCALENDAR') { calName = ''; calTz = null; }
      if (comp === 'VEVENT' && stack.length >= 2) ev = { props: {}, multi: { EXDATE: [] } };
      continue;
    }
    if (p.name === 'END') {
      const comp = p.value.trim().toUpperCase();
      if (comp === 'VEVENT' && ev) {
        const built = buildEvent(ev, calName, calTz || defaultTz);
        if (built) events.push(built);
        ev = null;
      }
      if (comp === 'VCALENDAR' && calName && !calendars.includes(calName)) calendars.push(calName);
      // 짝이 맞는 BEGIN까지 pop
      const idx = stack.lastIndexOf(comp);
      if (idx >= 0) stack.length = idx;
      continue;
    }
    const top = stack[stack.length - 1];
    if (top === 'VCALENDAR') {
      if (p.name === 'X-WR-CALNAME') calName = unescapeText(p.value);
      else if (p.name === 'X-WR-TIMEZONE' && isValidTz(p.value.trim())) calTz = p.value.trim();
      else if (p.name === 'X-YEOBAEK-WARNING') warnings.push(unescapeText(p.value));
    } else if (top === 'VEVENT' && ev) {
      if (p.name === 'EXDATE') ev.multi.EXDATE.push(p);
      else if (!ev.props[p.name]) ev.props[p.name] = p;
    }
  }
  return { events, warnings, calendars };
}

function buildEvent(raw, calName, fallbackTz) {
  const P = raw.props;
  if (!P.DTSTART) return null;
  const start = parseDateValue(P.DTSTART.value, P.DTSTART.params, fallbackTz);
  if (!start) return null;

  const status = (P.STATUS ? P.STATUS.value : '').trim().toUpperCase();
  const e = {
    uid: P.UID ? P.UID.value.trim() : '',
    title: unescapeText(P.SUMMARY ? P.SUMMARY.value : '').trim() || '(제목 없음)',
    location: unescapeText(P.LOCATION ? P.LOCATION.value : '').trim(),
    description: unescapeText(P.DESCRIPTION ? P.DESCRIPTION.value : '').trim().slice(0, 2000),
    calendar: calName || '',
    cancelled: status === 'CANCELLED',
    allDay: start.date,
    tz: start.date ? null : start.tz,
    start: start.date ? start.key : start.w,
    duration: 0,
    rrule: null,
    exdates: [],
    recurrenceId: null
  };

  // 기간
  if (P.DTEND) {
    const end = parseDateValue(P.DTEND.value, P.DTEND.params, fallbackTz);
    if (end) {
      if (start.date) {
        const endKey = end.date ? end.key : `${end.w.y}-${pad(end.w.mo)}-${pad(end.w.d)}`;
        e.duration = Math.max(1, Math.round((keyToUtc(endKey) - keyToUtc(start.key)) / DAY_MS));
      } else {
        e.duration = Math.max(0, instantOf(end) - instantOf(start));
      }
    }
  } else if (P.DURATION) {
    const ms = parseDuration(P.DURATION.value);
    e.duration = start.date ? Math.max(1, Math.round(ms / DAY_MS)) : Math.max(0, ms);
  } else if (start.date) {
    e.duration = 1;
  }

  if (P.RRULE) e.rrule = parseRRule(P.RRULE.value);
  if (e.rrule && e.rrule.until) {
    const u = parseDateValue(e.rrule.until, {}, e.tz);
    // UNTIL 비교용: 종일 → 키, 시간 → ms (종일 UNTIL이 시간 이벤트에 붙으면 그날 끝까지)
    if (u) e.rrule.untilKey = u.date ? u.key : null;
    if (u) e.rrule.untilMs = u.date ? null : wallToMs(u.w, u.tz);
  }

  for (const ex of raw.multi.EXDATE) {
    for (const v of ex.value.split(',')) {
      const dv = parseDateValue(v, ex.params, e.tz || fallbackTz);
      if (dv) e.exdates.push(dv.date ? dv.key : wallToMs(dv.w, dv.tz));
    }
  }

  if (P['RECURRENCE-ID']) {
    const rid = parseDateValue(P['RECURRENCE-ID'].value, P['RECURRENCE-ID'].params, e.tz || fallbackTz);
    if (rid) e.recurrenceId = rid.date ? rid.key : wallToMs(rid.w, rid.tz);
  }

  if (!e.uid) e.uid = `noid_${e.title}_${JSON.stringify(e.start)}`;
  return e;
}

/* ───────────────────────── 반복 전개 ───────────────────────── */

function daysInMonth(y, m0) { return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate(); }

function nthWeekdayOfMonth(y, m0, wd, n) {
  const dim = daysInMonth(y, m0);
  if (n > 0) {
    const first = new Date(Date.UTC(y, m0, 1)).getUTCDay();
    const day = 1 + ((wd - first + 7) % 7) + (n - 1) * 7;
    return day <= dim ? day : null;
  }
  const last = new Date(Date.UTC(y, m0, dim)).getUTCDay();
  const day = dim - ((last - wd + 7) % 7) + (n + 1) * 7;
  return day >= 1 ? day : null;
}

function monthDayCandidates(y, m0, rule, defaultDay) {
  const dim = daysInMonth(y, m0);
  let days;
  if (rule.bymonthday.length) {
    days = rule.bymonthday.map(d => (d > 0 ? d : dim + d + 1)).filter(d => d >= 1 && d <= dim);
    if (rule.byday.length) {
      const wds = new Set(rule.byday.map(b => b.wd));
      days = days.filter(d => wds.has(new Date(Date.UTC(y, m0, d)).getUTCDay()));
    }
  } else if (rule.byday.length) {
    days = [];
    for (const b of rule.byday) {
      if (b.n) {
        const d = nthWeekdayOfMonth(y, m0, b.wd, b.n);
        if (d) days.push(d);
      } else {
        for (let d = 1; d <= dim; d++) if (new Date(Date.UTC(y, m0, d)).getUTCDay() === b.wd) days.push(d);
      }
    }
  } else {
    days = defaultDay <= dim ? [defaultDay] : []; // 31일 반복 → 30일까지인 달은 건너뜀(RFC 5545)
  }
  return [...new Set(days)].sort((a, b) => a - b);
}

/**
 * 반복 규칙의 회차(시작 날짜 키) 생성기
 * @yields {string} 'YYYY-MM-DD' (이벤트의 벽시계 날짜)
 */
function* occurrenceDates(startKey, rule, rangeEndKey) {
  const s = new Date(keyToUtc(startKey));
  const sy = s.getUTCFullYear(), sm = s.getUTCMonth(), sd = s.getUTCDate(), swd = s.getUTCDay();
  const startMs = keyToUtc(startKey);
  const endMs = keyToUtc(rangeEndKey);
  const MAX_PERIODS = 5000;

  if (rule.freq === 'DAILY') {
    const months = new Set(rule.bymonth);
    const wds = new Set(rule.byday.map(b => b.wd));
    for (let i = 0; i < MAX_PERIODS * 4; i++) {
      const ms = startMs + i * rule.interval * DAY_MS;
      if (ms > endMs) return;
      const d = new Date(ms);
      if (months.size && !months.has(d.getUTCMonth() + 1)) continue;
      if (wds.size && !wds.has(d.getUTCDay())) continue;
      if (rule.bymonthday.length && !rule.bymonthday.includes(d.getUTCDate())) continue;
      yield utcToKey(ms);
    }
    return;
  }

  if (rule.freq === 'WEEKLY') {
    const wds = rule.byday.length ? [...new Set(rule.byday.map(b => b.wd))] : [swd];
    // 주 시작(WKST) 기준으로 정렬
    const order = wds.sort((a, b) => ((a - rule.wkst + 7) % 7) - ((b - rule.wkst + 7) % 7));
    const weekStart = startMs - ((swd - rule.wkst + 7) % 7) * DAY_MS;
    for (let i = 0; i < MAX_PERIODS; i++) {
      const ws = weekStart + i * rule.interval * 7 * DAY_MS;
      if (ws > endMs) return;
      for (const wd of order) {
        const ms = ws + ((wd - rule.wkst + 7) % 7) * DAY_MS;
        if (ms < startMs) continue;
        if (ms > endMs) return;
        if (rule.bymonth.length && !rule.bymonth.includes(new Date(ms).getUTCMonth() + 1)) continue;
        yield utcToKey(ms);
      }
    }
    return;
  }

  if (rule.freq === 'MONTHLY') {
    for (let i = 0; i < MAX_PERIODS; i++) {
      const total = sm + i * rule.interval;
      const y = sy + Math.floor(total / 12), m0 = total % 12;
      if (Date.UTC(y, m0, 1) > endMs) return;
      if (rule.bymonth.length && !rule.bymonth.includes(m0 + 1)) continue;
      for (const d of monthDayCandidates(y, m0, rule, sd)) {
        const ms = Date.UTC(y, m0, d);
        if (ms < startMs) continue;
        if (ms > endMs) return;
        yield utcToKey(ms);
      }
    }
    return;
  }

  if (rule.freq === 'YEARLY') {
    const months = rule.bymonth.length ? [...rule.bymonth].sort((a, b) => a - b) : [sm + 1];
    for (let i = 0; i < MAX_PERIODS; i++) {
      const y = sy + i * rule.interval;
      if (Date.UTC(y, 0, 1) > endMs) return;
      for (const mo of months) {
        const m0 = mo - 1;
        const useByday = rule.byday.length && (rule.bymonth.length || rule.byday.some(b => b.n));
        const sub = { ...rule, byday: useByday ? rule.byday : [] };
        for (const d of monthDayCandidates(y, m0, sub, sd)) {
          const ms = Date.UTC(y, m0, d);
          if (ms < startMs) continue;
          if (ms > endMs) return;
          yield utcToKey(ms);
        }
      }
    }
  }
}

function sameInstant(a, b) { return a === b; }

/**
 * 범위 [fromKey, toKey] 에 걸치는 모든 회차를 펼칩니다.
 * @returns {Array<{id, uid, title, location, description, calendar, allDay,
 *                  startMs?, endMs?, startKey, endKey, timeLabel}>}
 */
export function expandEvents(events, fromKey, toKey) {
  const out = [];
  const overrides = new Map(); // uid → Set(recurrenceId)
  for (const e of events) {
    if (e.recurrenceId !== null && e.recurrenceId !== undefined) {
      if (!overrides.has(e.uid)) overrides.set(e.uid, new Set());
      overrides.get(e.uid).add(e.recurrenceId);
    }
  }
  // 범위를 하루 넓혀 시간대 경계에 걸친 일정을 놓치지 않음
  const searchEnd = addDaysKey(toKey, 1);

  for (const e of events) {
    if (e.cancelled) continue;
    const isOverride = e.recurrenceId !== null && e.recurrenceId !== undefined;

    if (!e.rrule || isOverride) {
      pushOcc(out, e, e.allDay ? e.start : null, fromKey, toKey);
      continue;
    }
    const startKey = e.allDay ? e.start : `${e.start.y}-${pad(e.start.mo)}-${pad(e.start.d)}`;
    const ov = overrides.get(e.uid);
    const ex = e.exdates || [];
    // 시작 전 회차 스킵: 긴 일정의 경우 생성기 자체가 범위 끝에서 멈춥니다.
    let count = 0;
    const spanDays = e.allDay ? e.duration : Math.ceil(e.duration / DAY_MS) + 1;
    for (const dk of occurrenceDates(startKey, e.rrule, searchEnd)) {
      count++;
      if (e.rrule.count && count > e.rrule.count) break;
      let instant;
      if (e.allDay) instant = dk;
      else {
        const [y, mo, d] = dk.split('-').map(Number);
        instant = wallToMs({ ...e.start, y, mo, d }, e.tz);
      }
      if (e.rrule.untilMs != null && !e.allDay && instant > e.rrule.untilMs) break;
      if (e.rrule.untilMs != null && e.allDay && keyToUtc(dk) > e.rrule.untilMs) break;
      if (e.rrule.untilKey && dk > e.rrule.untilKey) break;
      // 범위 이전 회차는 계산만 하고 건너뜀(COUNT 정확도를 위해)
      if (addDaysKey(dk, spanDays) < fromKey) continue;
      if (ex.some(x => sameInstant(x, instant) || x === dk)) continue;
      if (ov && (ov.has(instant) || ov.has(dk))) continue;
      pushOcc(out, e, e.allDay ? dk : null, fromKey, toKey, instant);
    }
  }
  out.sort((a, b) => (a.startKey.localeCompare(b.startKey)) || (a.allDay === b.allDay ? (a.startMs || 0) - (b.startMs || 0) : (a.allDay ? -1 : 1)));
  return out;
}

function fmtTime(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function pushOcc(out, e, allDayKey, fromKey, toKey, instantMs) {
  let startKey, endKey, startMs = null, endMs = null, timeLabel;
  if (e.allDay) {
    startKey = allDayKey;
    endKey = addDaysKey(startKey, Math.max(1, e.duration) - 1);
    timeLabel = '종일';
  } else {
    startMs = instantMs != null ? instantMs : wallToMs(e.start, e.tz);
    endMs = startMs + (e.duration || 0);
    startKey = localDateKey(startMs);
    endKey = localDateKey(Math.max(startMs, endMs - 1));
    timeLabel = e.duration ? `${fmtTime(startMs)}–${fmtTime(endMs)}` : fmtTime(startMs);
  }
  if (endKey < fromKey || startKey > toKey) return;
  out.push({
    id: `${e.uid}@${startKey}${startMs != null ? '_' + startMs : ''}`,
    uid: e.uid,
    title: e.title,
    location: e.location,
    description: e.description,
    calendar: e.calendar,
    allDay: e.allDay,
    startMs, endMs, startKey, endKey, timeLabel,
    multiDay: endKey !== startKey
  });
}

/** 펼친 회차를 날짜별로 색인 */
export function indexByDate(occs, fromKey, toKey) {
  const map = new Map();
  for (const o of occs) {
    let k = o.startKey < fromKey ? fromKey : o.startKey;
    const last = o.endKey > toKey ? toKey : o.endKey;
    let guard = 0;
    while (k <= last && guard++ < 400) {
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(o);
      k = addDaysKey(k, 1);
    }
  }
  return map;
}
