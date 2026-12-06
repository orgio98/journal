// 여백의 기록 — 앱에서 직접 만든 일정 (순수 모듈, Node 테스트 가능)
//
// event: { id, title, date:'YYYY-MM-DD', endDate:'YYYY-MM-DD', allDay, start:'HH:MM', end:'HH:MM',
//          location, memo, alarm: 분(시작 기준 몇 분 전, 음수면 시작 후) | null, updatedAt, deleted? }
//
// 웹앱은 닫혀 있을 때 예약 알림을 띄울 수 없으므로, 알람은 .ics(VALARM 포함)로 휴대폰 캘린더에
// 넘겨 휴대폰 캘린더가 울리게 합니다.

import { addDaysKey, localDateKey, pad } from './ics.js';

export const ALARMS_TIMED = [
  [null, '알람 없음'], [0, '정시'], [5, '5분 전'], [10, '10분 전'], [30, '30분 전'],
  [60, '1시간 전'], [120, '2시간 전'], [1440, '1일 전']
];
export const ALARMS_ALLDAY = [
  [null, '알람 없음'], [-540, '당일 오전 9시'], [900, '전날 오전 9시'], [2340, '2일 전 오전 9시']
];
export const alarmLabel = (ev) => {
  const list = ev.allDay ? ALARMS_ALLDAY : ALARMS_TIMED;
  const hit = list.find(([v]) => v === (ev.alarm ?? null));
  return hit ? hit[1] : (ev.alarm == null ? '알람 없음' : `${ev.alarm}분 전`);
};

const toMin = (t) => { const [h, m] = String(t || '00:00').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
function localMs(dateKey, hhmm) {
  const [y, mo, d] = dateKey.split('-').map(Number);
  const mins = toMin(hhmm);
  return new Date(y, mo - 1, d, Math.floor(mins / 60), mins % 60).getTime();
}

/** 시작·끝 정규화: 끝이 시작보다 빠르면 시작+1시간(시간 일정) / 시작일(종일) */
export function normalizeEvent(ev) {
  const e = { ...ev };
  e.title = String(e.title || '').trim();
  e.endDate = e.endDate && e.endDate >= e.date ? e.endDate : e.date;
  if (!e.allDay) {
    e.start = e.start || '09:00';
    e.end = e.end || '';
    const s = localMs(e.date, e.start);
    let en = e.end ? localMs(e.endDate, e.end) : s + 3600000;
    if (en <= s) en = s + 3600000;
    e.endDate = localDateKey(en - 1 >= s ? en - 1 : s);
    const d = new Date(en);
    e.end = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (e.end === '00:00') e.endDate = localDateKey(en); // 자정 종료
  }
  if (e.alarm === '' || e.alarm === undefined) e.alarm = null;
  if (e.alarm != null) e.alarm = Number(e.alarm);
  return e;
}

/** 캘린더 화면용 회차(외부 iCal 회차와 같은 모양) */
export function eventToOcc(ev) {
  const e = normalizeEvent(ev);
  if (e.allDay) {
    return {
      id: `app:${e.id}`, uid: `${e.id}@yeobaek`, appId: e.id, app: true,
      title: e.title || '(제목 없음)', location: e.location || '', description: e.memo || '',
      calendar: '내 일정', allDay: true, startMs: null, endMs: null,
      startKey: e.date, endKey: e.endDate, timeLabel: '종일', multiDay: e.endDate !== e.date
    };
  }
  const startMs = localMs(e.date, e.start);
  const endMs = e.end === '00:00' ? localMs(e.endDate, '00:00') : localMs(e.endDate, e.end);
  return {
    id: `app:${e.id}`, uid: `${e.id}@yeobaek`, appId: e.id, app: true,
    title: e.title || '(제목 없음)', location: e.location || '', description: e.memo || '',
    calendar: '내 일정', allDay: false, startMs, endMs,
    startKey: e.date, endKey: localDateKey(Math.max(startMs, endMs - 1)),
    timeLabel: `${e.start}–${e.end}`, multiDay: localDateKey(Math.max(startMs, endMs - 1)) !== e.date
  };
}

export function eventsInRange(events, fromKey, toKey) {
  return Object.values(events || {})
    .filter(e => e && !e.deleted && e.date)
    .map(eventToOcc)
    .filter(o => !(o.endKey < fromKey || o.startKey > toKey));
}

/* ───────── .ics 만들기 (RFC 5545) ───────── */

const escText = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const dateOnly = (key) => key.replace(/-/g, '');

/** 75바이트(UTF-8) 단위 줄 접기 — 한글이 중간에서 잘리지 않게 문자 단위로 자름 */
export function foldLine(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = '', bytes = 0, limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > limit) { out.push(cur); cur = ''; bytes = 0; limit = 74; }
    cur += ch; bytes += b;
  }
  if (cur) out.push(cur);
  return out.join('\r\n ');
}

/** @param {object[]} events  @returns {string} */
export function buildICS(events, now = Date.now()) {
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//yeobaek//journal//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const raw of [].concat(events)) {
    const e = normalizeEvent(raw);
    L.push('BEGIN:VEVENT', `UID:${e.id}@yeobaek`, `DTSTAMP:${utcStamp(now)}`);
    if (e.allDay) {
      L.push(`DTSTART;VALUE=DATE:${dateOnly(e.date)}`, `DTEND;VALUE=DATE:${dateOnly(addDaysKey(e.endDate, 1))}`);
    } else {
      const s = localMs(e.date, e.start);
      const en = e.end === '00:00' ? localMs(e.endDate, '00:00') : localMs(e.endDate, e.end);
      L.push(`DTSTART:${utcStamp(s)}`, `DTEND:${utcStamp(en)}`);
    }
    L.push(`SUMMARY:${escText(e.title || '(제목 없음)')}`);
    if (e.location) L.push(`LOCATION:${escText(e.location)}`);
    if (e.memo) L.push(`DESCRIPTION:${escText(e.memo)}`);
    if (e.alarm != null) {
      const m = Number(e.alarm);
      L.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escText(e.title || '일정 알림')}`,
        `TRIGGER:${m >= 0 ? '-' : ''}PT${Math.abs(m)}M`, 'END:VALARM');
    }
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(foldLine).join('\r\n') + '\r\n';
}
