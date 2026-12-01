// 여백의 기록 — GitHub 비공개 레포 동기화 (Contents API)
//
//  <owner>/<repo>  (예: orgio98/journal-data, 반드시 Private)
//   ├─ data/journal.json        일기·장소 레코드 (사진 제외)
//   └─ photos/YYYYMM/<id>.jpg   사진 원본(JPEG, 웹 크기로 최적화됨)
//
// 파일 sha 기반 낙관적 동시성: 다른 기기가 먼저 저장했으면 409/422 → 다시 받아 병합 후 재시도

const API = 'https://api.github.com';
export const JOURNAL_PATH = 'data/journal.json';

export class SyncError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

function b64FromBytes(bytes) {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}
function bytesFromB64(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const utf8ToB64 = (s) => b64FromBytes(new TextEncoder().encode(s));
export const b64ToUtf8 = (b) => new TextDecoder().decode(bytesFromB64(b));

export function parseRepo(s) {
  const m = String(s || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').match(/^([\w.-]+)\/([\w.-]+)$/);
  return m ? { owner: m[1], repo: m[2] } : null;
}

export function photoPath(id) {
  const m = String(id).match(/^ph_(?:legacy_)?(\d{6})_/);
  return `photos/${m ? m[1] : 'misc'}/${id}.jpg`;
}

export class GitHubRepo {
  constructor({ token, repo }) {
    this.token = token;
    const r = parseRepo(repo);
    if (!r) throw new SyncError('레포 형식은 "아이디/레포이름" 입니다. 예: orgio98/journal-data');
    Object.assign(this, r);
  }

  async req(path, { method = 'GET', body, accept = 'application/vnd.github+json', raw = false } = {}) {
    let res;
    try {
      res = await fetch(`${API}/repos/${this.owner}/${this.repo}${path}`, {
        method,
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: accept,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch {
      throw new SyncError('네트워크에 연결할 수 없습니다.', 0);
    }
    if (res.ok) return raw ? res : (res.status === 204 ? null : res.json());
    let detail = '';
    try { detail = (await res.json()).message || ''; } catch { /* noop */ }
    const s = res.status;
    if (s === 401) throw new SyncError('토큰이 유효하지 않거나 만료되었습니다.', s);
    if (s === 403 && /rate limit/i.test(detail)) throw new SyncError('GitHub API 호출 한도를 초과했습니다. 잠시 후 다시 시도하세요.', s);
    if (s === 403) throw new SyncError('토큰에 이 레포의 Contents 쓰기 권한이 없습니다.', s);
    if (s === 404) throw new SyncError('NOT_FOUND', s);
    throw new SyncError(`GitHub 오류 ${s}${detail ? ': ' + detail : ''}`, s);
  }

  /** 레포 접근 확인 + 비공개 여부 */
  async check() {
    let info;
    try { info = await this.req(''); } catch (e) {
      if (e.status === 404) throw new SyncError(`레포 ${this.owner}/${this.repo} 를 찾을 수 없습니다(이름·토큰 대상 레포 확인).`, 404);
      throw e;
    }
    return { private: !!info.private, fullName: info.full_name, canPush: info.permissions ? !!info.permissions.push : true };
  }

  async getJournal() {
    let meta;
    try { meta = await this.req(`/contents/${JOURNAL_PATH}`); } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
    let text;
    if (meta.encoding === 'base64' && meta.content) text = b64ToUtf8(meta.content);
    else {
      // 1MB 초과 파일은 content가 비어 있으므로 raw로 다시 요청
      const res = await this.req(`/contents/${JOURNAL_PATH}`, { accept: 'application/vnd.github.raw', raw: true });
      text = await res.text();
    }
    let data;
    try { data = JSON.parse(text); } catch { throw new SyncError('원격 journal.json 형식이 올바르지 않습니다.'); }
    return { sha: meta.sha, data };
  }

  /** @returns 새 sha. sha 불일치(다른 기기가 먼저 저장)면 SyncError(status 409) */
  async putJournal(data, sha, message) {
    try {
      const r = await this.req(`/contents/${JOURNAL_PATH}`, {
        method: 'PUT',
        body: { message, content: utf8ToB64(JSON.stringify(data)), ...(sha ? { sha } : {}) }
      });
      return r.content.sha;
    } catch (e) {
      if (e.status === 409 || e.status === 422) throw new SyncError('CONFLICT', 409);
      throw e;
    }
  }

  /** 텍스트 파일 읽기 → { sha, text } | null */
  async getText(path) {
    let meta;
    try { meta = await this.req(`/contents/${path}`); } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
    if (meta.encoding === 'base64' && meta.content) return { sha: meta.sha, text: b64ToUtf8(meta.content) };
    const res = await this.req(`/contents/${path}`, { accept: 'application/vnd.github.raw', raw: true });
    return { sha: meta.sha, text: await res.text() };
  }

  /** 텍스트 파일 생성/갱신(기존 sha 자동 조회) */
  async putText(path, text, message) {
    let sha;
    try { sha = (await this.req(`/contents/${path}`)).sha; } catch (e) { if (e.status !== 404) throw e; }
    await this.req(`/contents/${path}`, { method: 'PUT', body: { message, content: utf8ToB64(text), ...(sha ? { sha } : {}) } });
  }

  /** 워크플로 즉시 실행(토큰에 Actions 쓰기 권한 필요) */
  async dispatch(workflowFile) {
    const info = await this.req('');
    await this.req(`/actions/workflows/${workflowFile}/dispatches`, { method: 'POST', body: { ref: info.default_branch || 'main' } });
  }

  /** 사진 업로드. 이미 있으면(422) 성공으로 간주 */
  async putPhoto(id, dataUrl) {
    const b64 = String(dataUrl).split(',')[1];
    if (!b64) return;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.req(`/contents/${photoPath(id)}`, { method: 'PUT', body: { message: `photo ${id}`, content: b64 } });
        return;
      } catch (e) {
        if (e.status === 422) return; // 이미 존재(sha 미지정) → 업로드된 것으로 간주
        // 409: 다른 기기가 같은 순간 커밋해 브랜치 head가 바뀜 → 잠시 후 재시도
        if (e.status === 409 && attempt < 2) { await new Promise(r => setTimeout(r, 800 * (attempt + 1))); continue; }
        throw e;
      }
    }
  }

  async getPhoto(id) {
    try {
      const res = await this.req(`/contents/${photoPath(id)}`, { accept: 'application/vnd.github.raw', raw: true });
      const buf = new Uint8Array(await res.arrayBuffer());
      return `data:image/jpeg;base64,${b64FromBytes(buf)}`;
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
}

/** 구버전(v3) Gist에서 데이터 읽기 — 비밀 Gist는 ID만 있으면 토큰 없이도 조회 가능 */
export async function fetchLegacyGist(gistId, token) {
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId.trim())}`, { headers, cache: 'no-store' });
  if (!res.ok && token) res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId.trim())}`, { cache: 'no-store' });
  if (!res.ok) throw new SyncError(`Gist를 불러오지 못했습니다(HTTP ${res.status}).`, res.status);
  const gist = await res.json();
  const file = gist.files['yeobaek_journal_data.json'] || Object.values(gist.files).find(f => /\.json$/.test(f.filename));
  if (!file) throw new SyncError('Gist에 여백의 기록 데이터 파일이 없습니다.');
  const text = file.truncated || !file.content ? await (await fetch(file.raw_url)).text() : file.content;
  return JSON.parse(text);
}
