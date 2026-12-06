import test from 'node:test';
import assert from 'node:assert/strict';
import { buildICS, eventToOcc, eventsInRange, normalizeEvent, foldLine, alarmLabel } from '../assets/events.js';
import { parseICS, expandEvents } from '../assets/ics.js';

const concert = { id: 'ev_1', title: '정기연주회, 2부; 앙코르', date: '2026-12-12', allDay: false, start: '19:30', end: '21:30', location: '롯데콘서트홀', memo: 'C블록 10열\n티켓 지참', alarm: 60 };

test('시간 일정 → 캘린더 회차', () => {
  const o = eventToOcc(concert);
  assert.equal(o.startKey, '2026-12-12');
  assert.equal(o.timeLabel, '19:30–21:30');
  assert.equal(o.app, true);
  assert.equal(o.calendar, '내 일정');
});

test('종료가 시작보다 빠르면 1시간 일정으로, 자정 넘김 처리', () => {
  assert.equal(normalizeEvent({ ...concert, end: '18:00' }).end, '20:30');
  const late = normalizeEvent({ ...concert, start: '23:30', end: '' });
  assert.equal(late.end, '00:30');
  assert.equal(late.endDate, '2026-12-13');
  const o = eventToOcc({ ...concert, start: '23:00', end: '00:00' });
  assert.equal(o.endKey, '2026-12-12'); // 자정 정각 종료는 같은 날 일정
});

test('.ics: 다른 캘린더가 읽을 수 있고 알람(VALARM) 포함', () => {
  const ics = buildICS([concert, { id: 'ev_2', title: '제주 여행', date: '2026-12-24', endDate: '2026-12-26', allDay: true, alarm: 900 }], Date.UTC(2026, 11, 6));
  assert.match(ics, /BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:.*\r\nTRIGGER:-PT60M\r\nEND:VALARM/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227/); // 종일 종료일은 배타적
  assert.match(ics, /TRIGGER:-PT900M/); // 전날 오전 9시
  assert.ok(ics.split('\r\n').every(l => new TextEncoder().encode(l).length <= 75), '줄 길이 75바이트 이하');
  // 우리 파서로 왕복
  const r = parseICS(ics);
  const occ = expandEvents(r.events, '2026-12-01', '2026-12-31');
  assert.equal(occ[0].title, '정기연주회, 2부; 앙코르');
  assert.equal(occ[0].timeLabel, '19:30–21:30');
  assert.equal(r.events[0].description, 'C블록 10열\n티켓 지참');
  assert.equal(occ[1].startKey, '2026-12-24');
  assert.equal(occ[1].endKey, '2026-12-26');
});

test('당일 오전 9시 알람은 시작 후 트리거', () => {
  const ics = buildICS({ id: 'x', title: '생일', date: '2026-12-20', allDay: true, alarm: -540 });
  assert.match(ics, /TRIGGER:PT540M/);
  assert.equal(alarmLabel({ allDay: true, alarm: -540 }), '당일 오전 9시');
  assert.equal(alarmLabel({ allDay: false, alarm: null }), '알람 없음');
});

test('긴 한글 줄 접기는 문자 경계에서', () => {
  const line = 'SUMMARY:' + '가'.repeat(60);
  const folded = foldLine(line);
  const parts = folded.split('\r\n ');
  assert.ok(parts.length > 1);
  assert.equal(parts.join(''), line);
  assert.ok(parts.every(p => new TextEncoder().encode(p).length <= 75));
});

test('범위 필터 · 삭제된 일정 제외', () => {
  const evs = { a: concert, b: { ...concert, id: 'b', date: '2027-02-01' }, c: { ...concert, id: 'c', deleted: true } };
  assert.deepEqual(eventsInRange(evs, '2026-12-01', '2026-12-31').map(o => o.appId), ['ev_1']);
});
