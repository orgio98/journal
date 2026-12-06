#!/usr/bin/env python3
"""여백의 기록 — 캘린더 일정 수집 → data/calendar.ics

GitHub Actions(비공개 데이터 레포)에서 실행되어 여러 캘린더의 일정을 하나의 .ics로 합칩니다.
표준 라이브러리만 사용합니다.

레포 Settings › Secrets and variables › Actions › Repository secrets
  ICAL_URLS             iCal 주소들(줄바꿈 구분). 예: 구글 캘린더 '비공개 주소(iCal 형식)'
                        '이름=주소' 형식으로 쓰면 앱에 그 이름으로 표시됩니다.
                        예) 갤럭시=https://calendar.google.com/calendar/ical/.../basic.ics
  NAVER_ID, NAVER_APP_PASSWORD   (선택) 네이버 캘린더 CalDAV
  PAST_DAYS / FUTURE_DAYS        (선택) 보관 기간, 기본 730 / 400일 (반복 일정은 항상 유지)
"""
import base64
import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from urllib.parse import urljoin

DAV = '{DAV:}'
CAL = '{urn:ietf:params:xml:ns:caldav}'
OUT_ICS = os.environ.get('OUT_ICS', 'data/calendar.ics')
OUT_STATUS = os.environ.get('OUT_STATUS', 'data/calendar-status.json')


class CalDAVError(Exception):
    pass


class Client:
    def __init__(self, base, user, password):
        self.base = base if base.endswith('/') else base + '/'
        token = base64.b64encode(f'{user}:{password}'.encode()).decode()
        self.headers = {'Authorization': f'Basic {token}', 'User-Agent': 'YeobaekJournal/4 (CalDAV)'}

    def request(self, method, url, body=None, depth=None, ctype='application/xml; charset=utf-8'):
        """PROPFIND/REPORT도 리다이렉트를 따라가도록 직접 처리"""
        for _ in range(5):
            h = dict(self.headers)
            if body is not None:
                h['Content-Type'] = ctype
            if depth is not None:
                h['Depth'] = str(depth)
            req = urllib.request.Request(url, data=body.encode() if body else None, headers=h, method=method)
            try:
                with urllib.request.urlopen(req, timeout=40) as res:
                    return res.status, res.read().decode('utf-8', 'replace'), res.geturl()
            except urllib.error.HTTPError as e:
                if e.code in (301, 302, 303, 307, 308) and e.headers.get('Location'):
                    url = urljoin(url, e.headers['Location'])
                    continue
                text = e.read().decode('utf-8', 'replace')[:300]
                if e.code == 401:
                    realm = e.headers.get('WWW-Authenticate', '')
                    raise CalDAVError('인증 실패(401): NAVER_ID 또는 애플리케이션 비밀번호를 확인하세요.'
                                      + (f' [server: {realm[:80]}]' if realm else ''))
                return e.code, text, url
        raise CalDAVError('리다이렉트가 너무 많습니다.')

    def propfind(self, url, props, depth=0):
        body = ('<?xml version="1.0" encoding="utf-8"?>'
                '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>'
                + props + '</d:prop></d:propfind>')
        code, text, final = self.request('PROPFIND', url, body, depth)
        if code != 207:
            raise CalDAVError(f'PROPFIND {url} → HTTP {code} {text[:120]}')
        return parse_multistatus(text), final


def parse_multistatus(text):
    """[(href, {tag: element})] — 200 propstat만"""
    out = []
    root = ET.fromstring(text)
    for resp in root.iter(DAV + 'response'):
        href_el = resp.find(DAV + 'href')
        href = href_el.text.strip() if href_el is not None and href_el.text else ''
        props = {}
        for ps in resp.findall(DAV + 'propstat'):
            st = ps.find(DAV + 'status')
            if st is not None and st.text and ' 200 ' not in st.text + ' ':
                continue
            prop = ps.find(DAV + 'prop')
            if prop is None:
                continue
            for child in prop:
                props[child.tag] = child
        out.append((href, props))
    return out


def first_href(el):
    if el is None:
        return None
    h = el.find(DAV + 'href')
    return h.text.strip() if h is not None and h.text else None


def discover_calendars(cli):
    principal = None
    for start in (cli.base, urljoin(cli.base, '/.well-known/caldav')):
        try:
            res, final = cli.propfind(start, '<d:current-user-principal/>')
        except CalDAVError as e:
            if '401' in str(e):
                raise
            continue
        for _, props in res:
            principal = first_href(props.get(DAV + 'current-user-principal'))
            if principal:
                principal = urljoin(final, principal)
                break
        if principal:
            break
    if not principal:
        raise CalDAVError('CalDAV principal을 찾지 못했습니다.')

    res, final = cli.propfind(principal, '<c:calendar-home-set/>')
    home = None
    for _, props in res:
        home = first_href(props.get(CAL + 'calendar-home-set'))
        if home:
            home = urljoin(final, home)
            break
    if not home:
        raise CalDAVError('calendar-home-set을 찾지 못했습니다.')

    res, final = cli.propfind(home, '<d:displayname/><d:resourcetype/><c:supported-calendar-component-set/>', depth=1)
    cals = []
    for href, props in res:
        rt = props.get(DAV + 'resourcetype')
        if rt is None or rt.find(CAL + 'calendar') is None:
            continue
        comps = props.get(CAL + 'supported-calendar-component-set')
        if comps is not None and len(comps):
            names = {c.get('name', '').upper() for c in comps}
            if 'VEVENT' not in names:
                continue  # 할 일(VTODO) 전용 캘린더 제외
        dn = props.get(DAV + 'displayname')
        name = (dn.text or '').strip() if dn is not None else ''
        cals.append({'url': urljoin(final, href), 'name': name or href.rstrip('/').split('/')[-1]})
    return cals


def _query(cli, cal_url, start, end):
    tr = f'<c:time-range start="{start}" end="{end}"/>' if start else ''
    body = ('<?xml version="1.0" encoding="utf-8"?>'
            '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
            '<d:prop><d:getetag/><c:calendar-data/></d:prop>'
            '<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">' + tr +
            '</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>')
    code, text, _ = cli.request('REPORT', cal_url, body, depth=1)
    return code, (_split(cal_url, text) if code == 207 else ({}, []))


def _split(cal_url, text):
    """multistatus → ({href: ics}, [본문 없이 href만 온 항목])"""
    data, bare = {}, []
    base = cal_url.rstrip('/')
    for href, props in parse_multistatus(text):
        if not href or href.rstrip('/') == base or urljoin(cal_url, href).rstrip('/') == base:
            continue  # 컬렉션 자신
        cd = props.get(CAL + 'calendar-data')
        if cd is not None and cd.text and 'BEGIN:VCALENDAR' in cd.text:
            data[href] = cd.text.strip()
        else:
            bare.append(href)
    return data, bare


def _multiget(cli, cal_url, hrefs):
    data = {}
    for i in range(0, len(hrefs), 40):
        chunk = hrefs[i:i + 40]
        body = ('<?xml version="1.0" encoding="utf-8"?>'
                '<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
                '<d:prop><d:getetag/><c:calendar-data/></d:prop>'
                + ''.join(f'<d:href>{h}</d:href>' for h in chunk) + '</c:calendar-multiget>')
        code, text, _ = cli.request('REPORT', cal_url, body, depth=1)
        if code != 207:
            return data, code
        got, _ = _split(cal_url, text)
        data.update(got)
    return data, 207


def _list_resources(cli, cal_url):
    res, _ = cli.propfind(cal_url, '<d:getetag/><d:getcontenttype/><d:resourcetype/>', depth=1)
    base = cal_url.rstrip('/')
    out = []
    for href, props in res:
        if not href or urljoin(cal_url, href).rstrip('/') == base:
            continue
        rt = props.get(DAV + 'resourcetype')
        if rt is not None and rt.find(DAV + 'collection') is not None:
            continue
        out.append(href)
    return out


def _get_each(cli, cal_url, hrefs, limit=800):
    data = {}
    for h in hrefs[:limit]:
        code, text, _ = cli.request('GET', urljoin(cal_url, h))
        if code == 200 and 'BEGIN:VCALENDAR' in text:
            data[h] = text.strip()
    return data


def fetch_events(cli, cal_url, start, end, name=''):
    """서버마다 지원 방식이 달라 순서대로 시도:
    ① calendar-query(기간) ② calendar-query(전체) ③ multiget ④ PROPFIND 목록 + multiget/GET"""
    diag = []
    code, (data, bare) = _query(cli, cal_url, start, end)
    diag.append(f'query={code}:{len(data)}/{len(bare)}')
    if not data and not bare:
        code, (data, bare) = _query(cli, cal_url, None, None)
        diag.append(f'query_all={code}:{len(data)}/{len(bare)}')
    if bare:
        got, c = _multiget(cli, cal_url, bare)
        diag.append(f'multiget={c}:{len(got)}')
        data.update(got)
        if not got:
            got = _get_each(cli, cal_url, bare)
            diag.append(f'get={len(got)}')
            data.update(got)
    if not data:
        try:
            hrefs = _list_resources(cli, cal_url)
            diag.append(f'list={len(hrefs)}')
            if hrefs:
                got, c = _multiget(cli, cal_url, hrefs)
                diag.append(f'multiget2={c}:{len(got)}')
                if not got:
                    got = _get_each(cli, cal_url, hrefs)
                    diag.append(f'get2={len(got)}')
                data.update(got)
        except CalDAVError as e:
            diag.append(f'list_err={str(e)[:60]}')
    print(f'[{name}] ' + ' '.join(diag))
    return [data[h] for h in sorted(data)]


def with_calname(vcal, name):
    """각 VCALENDAR 블록에 X-WR-CALNAME 삽입(앱에서 캘린더별 색상 구분)"""
    safe = name.replace('\\', '\\\\').replace(',', '\\,').replace(';', '\\;').replace('\n', ' ')
    text = re.sub(r'\r?\n', '\r\n', vcal)
    text = re.sub(r'^X-WR-CALNAME:.*\r\n', '', text, flags=re.M)
    return re.sub(r'BEGIN:VCALENDAR\r\n', f'BEGIN:VCALENDAR\r\nX-WR-CALNAME:{safe}\r\n', text, count=1)


def fetch_url(url):
    url = re.sub(r'^webcal://', 'https://', url.strip(), flags=re.I)
    req = urllib.request.Request(url, headers={'User-Agent': 'YeobaekJournal/4'})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            text = res.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        hint = ' (주소가 바뀌었거나 재설정됨)' if e.code in (401, 403, 404) else ''
        raise CalDAVError(f'HTTP {e.code}{hint}') from None
    if 'BEGIN:VCALENDAR' not in text:
        raise CalDAVError('iCal 형식이 아님')
    return re.sub(r'\r?\n', '\r\n', text.strip())


def calname_of(text):
    m = re.search(r'^X-WR-CALNAME:(.*)$', text, flags=re.M)
    return m.group(1).strip().replace('\\,', ',') if m else ''


def drop_old_events(text, cutoff):
    """반복 규칙이 없고 cutoff(YYYYMMDD) 이전에 끝난 VEVENT 제거 → 파일 크기 축소"""
    def keep(m):
        block = m.group(0)
        if 'RRULE:' in block or 'RECURRENCE-ID' in block:
            return block
        d = re.search(r'^(?:DTEND|DTSTART)[^:\r\n]*:(\d{8})', block, flags=re.M)
        return block if not d or d.group(1) >= cutoff else ''
    return re.sub(r'BEGIN:VEVENT\r\n.*?END:VEVENT\r\n', keep, text, flags=re.S)


def parse_sources(raw):
    out = []
    for i, line in enumerate([x.strip() for x in re.split(r'[\r\n]+', raw or '') if x.strip()], 1):
        name, url = '', line
        m = re.match(r'^([^=]{1,40})=(\w+://.+)$', line)
        if m and '://' not in m.group(1):
            name, url = m.group(1).strip(), m.group(2).strip()
        out.append((name, url, i))
    return out


def write_if_changed(path, text):
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    try:
        with open(path, encoding='utf-8', newline='') as f:
            if f.read() == text:
                return False
    except FileNotFoundError:
        pass
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(text)
    return True


def main():
    user = os.environ.get('NAVER_ID', '').strip().split('@')[0]
    pw = re.sub(r'\s+', '', os.environ.get('NAVER_APP_PASSWORD', ''))  # 복사 시 섞인 공백·줄바꿈 제거
    sources = parse_sources(os.environ.get('ICAL_URLS') or os.environ.get('EXTRA_ICAL_URLS', ''))
    now = dt.datetime.now(dt.timezone.utc)
    fmt = lambda d: d.strftime('%Y%m%dT%H%M%SZ')
    past = int(os.environ.get('PAST_DAYS', '730'))
    start = fmt(now - dt.timedelta(days=past))
    end = fmt(now + dt.timedelta(days=int(os.environ.get('FUTURE_DAYS', '400'))))
    cutoff = (now - dt.timedelta(days=past)).strftime('%Y%m%d')

    parts, cal_status, errors = [], [], []

    # 1) iCal 주소(구글 캘린더 등) — 주소에 비밀 토큰이 있으므로 로그에 절대 출력하지 않음
    for name, url, i in sources:
        label = name or f'캘린더 {i}'
        try:
            raw = fetch_url(url)
            text = drop_old_events(raw, cutoff)
            label = name or calname_of(text) or label
            print(f'[{label}] raw_events={raw.count("BEGIN:VEVENT")} bytes={len(raw)}')
            if name:
                text = with_calname(text, name)
            n = text.count('BEGIN:VEVENT')
            parts.append(text)
            cal_status.append({'name': label, 'count': n})
            print(f'[{label}] events={n}')
        except Exception as e:  # noqa: BLE001
            errors.append(f'{label}: {e}')

    # 2) 네이버 CalDAV (선택)
    if user and pw:
        try:
            cli = Client(os.environ.get('CALDAV_URL', 'https://caldav.calendar.naver.com/'), user, pw)
            for cal in discover_calendars(cli):
                try:
                    evs = fetch_events(cli, cal['url'], start, end, cal['name'])
                    parts += [with_calname(v, cal['name']) for v in evs]
                    cal_status.append({'name': cal['name'], 'count': len(evs)})
                except CalDAVError as e:
                    errors.append(f"{cal['name']}: {e}")
        except Exception as e:  # noqa: BLE001 — 네이버 실패가 다른 캘린더 수집을 막지 않도록
            errors.append(f'네이버: {e}')

    if not sources and not (user and pw):
        errors.append('ICAL_URLS 시크릿에 캘린더 iCal 주소(예: 구글 캘린더 비공개 주소)를 등록하세요.')

    status = {'ok': not errors, 'calendars': cal_status, 'errors': errors}
    changed = False
    if parts:
        changed = write_if_changed(OUT_ICS, '\r\n'.join(parts) + '\r\n')
        if changed:
            status['updatedAt'] = now.isoformat(timespec='seconds')
    try:
        with open(OUT_STATUS, encoding='utf-8') as f:
            prev = json.load(f)
    except (FileNotFoundError, ValueError):
        prev = {}
    if 'updatedAt' not in status and prev.get('updatedAt'):
        status['updatedAt'] = prev['updatedAt']
    write_if_changed(OUT_STATUS, json.dumps(status, ensure_ascii=False, indent=1) + '\n')

    print(f'calendars={cal_status} changed={changed} errors={errors}')
    if errors and not parts:
        sys.exit(1)


if __name__ == '__main__':
    main()
