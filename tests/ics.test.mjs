// 실행: TZ=Asia/Seoul node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseICS, expandEvents, indexByDate, unescapeText } from '../assets/ics.js';

const wrap = (body, head = '') => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//NAVER//Calendar//KO', 'X-WR-CALNAME:내 캘린더', head,
  'BEGIN:VTIMEZONE', 'TZID:Asia/Seoul', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'END:STANDARD', 'END:VTIMEZONE',
  body, 'END:VCALENDAR'
].filter(Boolean).join('\r\n');

const ev = (lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const range = (evs, a, b) => expandEvents(evs, a, b);

test('이스케이프와 줄 접힘', () => {
  const ics = wrap(ev([
    'UID:a1', 'DTSTART;TZID=Asia/Seoul:20261205T193000', 'DTEND;TZID=Asia/Seoul:20261205T213000',
    'SUMMARY:정기연주회\\, 2부 \\; 앙코르',
    'LOCATION:롯데콘서트홀\\,',
    ' 서울 송파구',
    'DESCRIPTION:첫줄\\n둘째줄'
  ]));
  const { events } = parseICS(ics);
  assert.equal(events.length, 1);
  assert.equal(events[0].title, '정기연주회, 2부 ; 앙코르');
  assert.equal(events[0].location, '롯데콘서트홀,서울 송파구');
  assert.equal(events[0].description, '첫줄\n둘째줄');
  assert.equal(events[0].calendar, '내 캘린더');
  assert.equal(unescapeText('a\\\\b'), 'a\\b');
});

test('TZID / UTC 시간 → KST 표시', () => {
  const ics = wrap([
    ev(['UID:t1', 'DTSTART;TZID=Asia/Seoul:20261205T193000', 'DTEND;TZID=Asia/Seoul:20261205T213000', 'SUMMARY:KST']),
    ev(['UID:t2', 'DTSTART:20261205T163000Z', 'DTEND:20261205T170000Z', 'SUMMARY:UTC 자정 넘김'])
  ].join('\r\n'));
  const occ = range(parseICS(ics).events, '2026-12-01', '2026-12-31');
  const kst = occ.find(o => o.uid === 't1');
  assert.equal(kst.startKey, '2026-12-05');
  assert.equal(kst.timeLabel, '19:30–21:30');
  const utc = occ.find(o => o.uid === 't2');
  // 16:30Z = 다음날 01:30 KST
  assert.equal(utc.startKey, '2026-12-06');
  assert.equal(utc.timeLabel, '01:30–02:00');
});

test('VALARM 안의 SUMMARY/DESCRIPTION이 이벤트를 덮지 않음', () => {
  const ics = wrap(ev([
    'UID:al', 'DTSTART;VALUE=DATE:20261210', 'SUMMARY:진짜 제목',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:알림', 'SUMMARY:알림 제목', 'TRIGGER:-PT10M', 'END:VALARM'
  ]));
  const { events } = parseICS(ics);
  assert.equal(events[0].title, '진짜 제목');
});

test('종일 · 여러 날 일정(DTEND 배타적)', () => {
  const ics = wrap(ev(['UID:trip', 'DTSTART;VALUE=DATE:20261229', 'DTEND;VALUE=DATE:20270102', 'SUMMARY:연말 여행']));
  const occ = range(parseICS(ics).events, '2026-12-01', '2027-01-31');
  assert.equal(occ.length, 1);
  assert.equal(occ[0].startKey, '2026-12-29');
  assert.equal(occ[0].endKey, '2027-01-01');
  const idx = indexByDate(occ, '2026-12-27', '2027-01-03');
  assert.deepEqual([...idx.keys()], ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']);
});

test('WEEKLY BYDAY + UNTIL + EXDATE', () => {
  const ics = wrap(ev([
    'UID:w', 'DTSTART;TZID=Asia/Seoul:20261201T090000', 'DTEND;TZID=Asia/Seoul:20261201T100000',
    'RRULE:FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20261217T145959Z', 'EXDATE;TZID=Asia/Seoul:20261210T090000', 'SUMMARY:스터디'
  ]));
  const keys = range(parseICS(ics).events, '2026-11-01', '2027-01-31').map(o => o.startKey);
  assert.deepEqual(keys, ['2026-12-01', '2026-12-03', '2026-12-08', '2026-12-15', '2026-12-17']);
});

test('DAILY COUNT (범위 이전 회차도 COUNT에 포함)', () => {
  const ics = wrap(ev(['UID:d', 'DTSTART;TZID=Asia/Seoul:20261128T070000', 'RRULE:FREQ=DAILY;COUNT=5', 'SUMMARY:운동']));
  const keys = range(parseICS(ics).events, '2026-12-01', '2026-12-31').map(o => o.startKey);
  assert.deepEqual(keys, ['2026-12-01', '2026-12-02']);
});

test('MONTHLY 31일 → 31일 없는 달 건너뜀, 마지막 금요일', () => {
  const ics = wrap([
    ev(['UID:m31', 'DTSTART;VALUE=DATE:20260131', 'RRULE:FREQ=MONTHLY', 'SUMMARY:월말정산']),
    ev(['UID:lastfri', 'DTSTART;VALUE=DATE:20261030', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR', 'SUMMARY:마지막 금요일'])
  ].join('\r\n'));
  const occ = range(parseICS(ics).events, '2026-01-01', '2027-01-31');
  const m31 = occ.filter(o => o.uid === 'm31').map(o => o.startKey);
  assert.deepEqual(m31, ['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31', '2026-08-31', '2026-10-31', '2026-12-31', '2027-01-31']);
  const lf = occ.filter(o => o.uid === 'lastfri').map(o => o.startKey);
  assert.deepEqual(lf, ['2026-10-30', '2026-11-27', '2026-12-25', '2027-01-29']);
});

test('YEARLY 기념일 — 시작 연도와 무관하게 먼 미래 월에도 표시', () => {
  const ics = wrap(ev(['UID:bd', 'DTSTART;VALUE=DATE:20150314', 'DTEND;VALUE=DATE:20150315', 'RRULE:FREQ=YEARLY', 'SUMMARY:생일']));
  const occ = range(parseICS(ics).events, '2028-03-01', '2028-03-31');
  assert.equal(occ.length, 1);
  assert.equal(occ[0].startKey, '2028-03-14');
});

test('RECURRENCE-ID 수정 회차와 취소 일정', () => {
  const ics = wrap([
    ev(['UID:r', 'DTSTART;TZID=Asia/Seoul:20261207T200000', 'DTEND;TZID=Asia/Seoul:20261207T210000', 'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:레슨']),
    ev(['UID:r', 'RECURRENCE-ID;TZID=Asia/Seoul:20261214T200000', 'DTSTART;TZID=Asia/Seoul:20261215T190000', 'DTEND;TZID=Asia/Seoul:20261215T200000', 'SUMMARY:레슨(변경)']),
    ev(['UID:c', 'DTSTART;VALUE=DATE:20261220', 'STATUS:CANCELLED', 'SUMMARY:취소된 모임'])
  ].join('\r\n'));
  const occ = range(parseICS(ics).events, '2026-12-01', '2026-12-31');
  assert.deepEqual(occ.map(o => `${o.startKey} ${o.title}`), [
    '2026-12-07 레슨', '2026-12-15 레슨(변경)', '2026-12-21 레슨'
  ]);
});

test('여러 VCALENDAR 병합 + 프록시 경고', () => {
  const a = wrap(ev(['UID:x1', 'DTSTART;VALUE=DATE:20261201', 'SUMMARY:A']));
  const b = wrap(ev(['UID:x2', 'DTSTART;VALUE=DATE:20261202', 'SUMMARY:B']), 'X-YEOBAEK-WARNING:기념일 캘린더 HTTP 404').replace('내 캘린더', '기념일');
  const r = parseICS(a + '\r\n' + b);
  assert.equal(r.events.length, 2);
  assert.deepEqual(r.calendars, ['내 캘린더', '기념일']);
  assert.deepEqual(r.warnings, ['기념일 캘린더 HTTP 404']);
  assert.equal(r.events[1].calendar, '기념일');
});
