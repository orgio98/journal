import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeMaps, convertLegacy, isEmptyDiary, photoBundle, pruneTombstones, referencedPhotoIds } from '../assets/model.js';
import { utf8ToB64, b64ToUtf8, parseRepo, photoPath } from '../assets/sync.js';

test('레코드 단위 병합: 서로 다른 기기의 편집이 모두 보존됨', () => {
  const local = { '2026-12-01': { title: 'A(폰)', updatedAt: 200 }, '2026-12-02': { title: '로컬만', updatedAt: 50 } };
  const remote = { '2026-12-01': { title: 'A(PC)', updatedAt: 100 }, '2026-12-03': { title: '원격만', updatedAt: 70 } };
  const r = mergeMaps(local, remote);
  assert.equal(r.merged['2026-12-01'].title, 'A(폰)');
  assert.equal(r.merged['2026-12-02'].title, '로컬만');
  assert.equal(r.merged['2026-12-03'].title, '원격만');
  assert.deepEqual(r.pulled, ['2026-12-03']);
  assert.equal(r.pushNeeded, true);
});

test('삭제(tombstone)가 다른 기기로 전파됨', () => {
  const local = { p1: { id: 'p1', name: 'x', updatedAt: 100 } };
  const remote = { p1: { id: 'p1', deleted: true, updatedAt: 150 } };
  const r = mergeMaps(local, remote);
  assert.equal(r.merged.p1.deleted, true);
  assert.equal(r.pushNeeded, false);
  const pr = pruneTombstones({ a: { deleted: true, updatedAt: 0 }, b: { updatedAt: 0 } }, 200 * 86400000);
  assert.deepEqual(Object.keys(pr), ['b']);
});

test('빈 원격(새 레포)이 로컬을 덮어쓰지 않음', () => {
  const r = mergeMaps({ a: { updatedAt: 1 } }, {});
  assert.ok(r.merged.a);
  assert.equal(r.pushNeeded, true);
});

test('구버전 v3 데이터 변환: 샘플 제거, 빈 일기 제거, 사진 분리', () => {
  const v3 = {
    updatedAt: 1700000000000,
    places: [
      { id: 'pl_1', name: '롯데콘서트홀', highlight: '교향곡 2악장 현악 ...', date: '2026-12-01' },
      { id: 'pl_9', name: '성심당', date: '2026-11-03', category: '식당/카페', revisit: '⭐⭐ 기회 되면 재방문', photo: 'data:image/jpeg;base64,AAAA' }
    ],
    diaries: {
      '2026-12-01': { title: '연주회와 함께한 차분한 저녁', blocks: [{ id: 'b3', type: 'place', placeId: 'pl_1' }] },
      '2026-11-30': { title: '', blocks: [{ id: 'b_1', type: 'text', text: '' }] },
      '2026-11-03': { title: '대전', blocks: [{ id: 'b1', type: 'text', text: '빵' }, { id: 'b2', type: 'photo', photo: 'data:image/jpeg;base64,BBBB' }, { id: 'b3', type: 'place', placeId: 'pl_9' }] }
    }
  };
  const out = convertLegacy(v3);
  assert.deepEqual(Object.keys(out.places), ['pl_9']);
  assert.deepEqual(Object.keys(out.diaries), ['2026-11-03']);
  assert.equal(out.places.pl_9.revisit, 2);
  assert.equal(out.places.pl_9.photos.length, 1);
  const d = out.diaries['2026-11-03'];
  assert.equal(d.blocks[1].type, 'photo');
  assert.ok(out.photos[d.blocks[1].photoId]);
  assert.equal(photoBundle(d.blocks[1].photoId), '202611');
  // 결정적 ID: 두 번 변환해도 같은 ID
  assert.deepEqual(Object.keys(convertLegacy(v3).photos), Object.keys(out.photos));
  assert.equal(referencedPhotoIds(out.diaries, out.places).size, 2);
});

test('빈 일기 판정', () => {
  assert.equal(isEmptyDiary({ blocks: [{ type: 'text', text: '  ' }] }), true);
  assert.equal(isEmptyDiary({ blocks: [{ type: 'photo', photoId: 'x' }] }), false);
  assert.equal(isEmptyDiary({ title: '제목', blocks: [] }), false);
});

test('UTF-8 base64 왕복 · 레포/경로 파싱', () => {
  const s = '여백의 기록 ✨ 🎼 — "quote"';
  assert.equal(b64ToUtf8(utf8ToB64(s)), s);
  assert.deepEqual(parseRepo('https://github.com/orgio98/journal-data.git'), { owner: 'orgio98', repo: 'journal-data' });
  assert.equal(parseRepo('journal-data'), null);
  assert.equal(photoPath('ph_202612_abc'), 'photos/202612/ph_202612_abc.jpg');
  assert.equal(photoPath('ph_legacy_202611_x'), 'photos/202611/ph_legacy_202611_x.jpg');
});
