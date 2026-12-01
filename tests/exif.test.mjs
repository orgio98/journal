import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseExif, groupVisits, distanceM } from '../assets/exif.js';

const load = (f) => { const b = fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const near = (a, b, eps = 1e-4) => Math.abs(a - b) < eps;

test('JPEG: 촬영일(DateTimeOriginal 우선)과 GPS', () => {
  const r = parseExif(load('concert.jpg'));
  assert.equal(r.hasExif, true);
  assert.equal(r.date, '2026-11-28');
  assert.equal(r.time, '19:42');
  assert.ok(near(r.lat, 37.512919) && near(r.lon, 127.102466), `${r.lat},${r.lon}`);
});

test('남반구·서경 부호, EXIF 없는 사진', () => {
  const r = parseExif(load('south.jpg'));
  assert.ok(r.lat < 0 && near(r.lat, -33.856784) && near(r.lon, 151.215297));
  assert.deepEqual(parseExif(load('noexif.jpg')), { hasExif: false });
});

test('HEIC 등 비JPEG 컨테이너에서도 Exif 블록 탐색', () => {
  const r = parseExif(load('fake.heic'));
  assert.equal(r.date, '2026-11-29');
  assert.ok(near(r.lat, 36.32767));
});

test('방문 묶기: 같은 날·근거리 → 1곳, 다른 날/먼 곳 → 분리', () => {
  const a = parseExif(load('concert.jpg')), b = parseExif(load('concert2.jpg')), c = parseExif(load('bakery.jpg'));
  assert.ok(distanceM(a, b) < 100);
  const g = groupVisits([c, b, a]);
  assert.equal(g.length, 2);
  assert.equal(g[0].length, 2);
  assert.equal(g[0][0].time, '19:42');
  // 같은 날이라도 2km 떨어지면 분리
  const far = { ...b, lat: b.lat + 0.02 };
  assert.equal(groupVisits([a, far]).length, 2);
  // 정보 없는 사진들은 한 묶음
  assert.equal(groupVisits([{}, {}]).length, 1);
});
