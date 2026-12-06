// 여백의 기록 — IndexedDB 저장소
// localStorage(약 5MB)는 사진 몇십 장이면 가득 차므로 IndexedDB를 사용합니다.
//  records : 'd:YYYY-MM-DD' → diary, 'p:<id>' → place, 'e:<id>' → 앱 일정
//  photos  : photoId → dataURL
//  kv      : 설정·캐시·동기화 상태

const DB_NAME = 'yeobaek-journal';
const DB_VER = 1;
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of ['records', 'photos', 'kv']) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('다른 탭에서 앱이 열려 있어 저장소를 업그레이드할 수 없습니다.'));
  });
  return dbPromise;
}

function tx(storeName, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const st = t.objectStore(storeName);
    let result;
    Promise.resolve(fn(st)).then(r => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('저장 트랜잭션이 중단되었습니다.'));
  }));
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const store = {
  async loadRecords() {
    const diaries = {}, places = {}, events = {};
    await tx('records', 'readonly', st => new Promise((res, rej) => {
      const cur = st.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return res();
        const k = String(c.key);
        if (k.startsWith('d:')) diaries[k.slice(2)] = c.value;
        else if (k.startsWith('p:')) places[k.slice(2)] = c.value;
        else if (k.startsWith('e:')) events[k.slice(2)] = c.value;
        c.continue();
      };
      cur.onerror = () => rej(cur.error);
    }));
    return { diaries, places, events };
  },

  /** entries: Array<['d:2026-12-01', value] | [key, undefined → 삭제]> */
  putRecords(entries) {
    if (!entries.length) return Promise.resolve();
    return tx('records', 'readwrite', st => {
      for (const [k, v] of entries) v === undefined ? st.delete(k) : st.put(v, k);
    });
  },

  getPhoto(id) { return tx('photos', 'readonly', st => reqP(st.get(id))); },
  putPhoto(id, dataUrl) { return tx('photos', 'readwrite', st => { st.put(dataUrl, id); }); },
  putPhotos(map) {
    const ents = Object.entries(map);
    if (!ents.length) return Promise.resolve();
    return tx('photos', 'readwrite', st => { for (const [k, v] of ents) st.put(v, k); });
  },
  photoKeys() { return tx('photos', 'readonly', st => reqP(st.getAllKeys())); },

  kvGet(k) { return tx('kv', 'readonly', st => reqP(st.get(k))); },
  kvSet(k, v) { return tx('kv', 'readwrite', st => { st.put(v, k); }); },

  async estimate() {
    if (navigator.storage && navigator.storage.estimate) {
      try { return await navigator.storage.estimate(); } catch { /* noop */ }
    }
    return null;
  },
  async persist() {
    if (navigator.storage && navigator.storage.persist) {
      try { return await navigator.storage.persist(); } catch { /* noop */ }
    }
    return false;
  }
};
