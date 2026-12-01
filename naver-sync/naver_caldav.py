#!/usr/bin/env python3
"""여백의 기록 — 네이버 캘린더(CalDAV) → data/naver.ics

네이버 캘린더는 iCal 구독 주소를 제공하지 않지만 CalDAV는 지원합니다.
이 스크립트는 GitHub Actions(비공개 데이터 레포)에서 실행되어, 네이버 CalDAV의 모든 캘린더를
하나의 .ics 텍스트로 합쳐 data/naver.ics 에 저장합니다. 표준 라이브러리만 사용합니다.

환경 변수 (레포 Settings › Secrets and variables › Actions)
  NAVER_ID              네이버 아이디(@naver.com 앞부분)
  NAVER_APP_PASSWORD    네이버 '애플리케이션 비밀번호' (로그인 비밀번호 아님)
  EXTRA_ICAL_URLS       (선택) 함께 가져올 다른 iCal 주소, 줄바꿈/쉼표로 구분 (예: 구글 캘린더 비공개 주소)
  PAST_DAYS / FUTURE_DAYS (선택) 가져올 기간, 기본 730 / 400 일
  CALDAV_URL            (선택) 기본 https://caldav.calendar.naver.com/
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
OUT_ICS = os.environ.get('OUT_ICS', 'data/naver.ics')
OUT_STATUS = os.environ.get('OUT_STATUS', 'data/naver-status.json')


class CalDAVError(Exception):
    pass


class Client:
    def __init__(self, base, user, password):
        self.base = base if base.endswith('/') else base + '/'
        token = base64.b64encode(f'{user}:{password}'.encode()).decode()
        self.headers = {'Authorization': f'Basic {token}', 'User-Agent': 'YeobaekJournal/4 (CalDAV)'}

    def request(self, method, url, body=None, depth=None, ctype='application/xml; charset=utf-8'):  # noqa: E501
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


def fetch_extra(url):
    url = re.sub(r'^webcal://', 'https://', url.strip(), flags=re.I)
    req = urllib.request.Request(url, headers={'User-Agent': 'YeobaekJournal/4'})
    with urllib.request.urlopen(req, timeout=40) as res:
        text = res.read().decode('utf-8', 'replace')
    if 'BEGIN:VCALENDAR' not in text:
        raise CalDAVError('iCal 형식이 아님')
    return text.strip()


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
    print(f'id_len={len(user)} pw_len={len(pw)}')  # 값은 출력하지 않고 길이만(공백·오타 진단용)
    extra = [u for u in re.split(r'[\s,]+', os.environ.get('EXTRA_ICAL_URLS', '')) if u]
    now = dt.datetime.now(dt.timezone.utc)
    fmt = lambda d: d.strftime('%Y%m%dT%H%M%SZ')
    start = fmt(now - dt.timedelta(days=int(os.environ.get('PAST_DAYS', '730'))))
    end = fmt(now + dt.timedelta(days=int(os.environ.get('FUTURE_DAYS', '400'))))

    parts, cal_status, errors = [], [], []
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
        except (CalDAVError, urllib.error.URLError, ET.ParseError) as e:
            errors.append(f'네이버: {e}')
    elif not extra:
        errors.append('NAVER_ID / NAVER_APP_PASSWORD 시크릿이 설정되지 않았습니다.')

    for i, url in enumerate(extra, 1):
        try:
            parts.append(fetch_extra(url))
            cal_status.append({'name': f'추가 캘린더 {i}', 'count': None})
        except Exception as e:  # noqa: BLE001
            errors.append(f'추가 캘린더 {i}: {e}')

    status = {'ok': not errors, 'calendars': cal_status, 'errors': errors}
    if parts:
        ics = '\r\n'.join(parts) + '\r\n'
        changed = write_if_changed(OUT_ICS, ics)
        if changed:
            status['updatedAt'] = now.isoformat(timespec='seconds')
    else:
        changed = False
    # 상태 파일: 내용이 바뀐 경우에만 갱신(불필요한 커밋 방지)
    try:
        with open(OUT_STATUS, encoding='utf-8') as f:
            prev = json.load(f)
    except (FileNotFoundError, ValueError):
        prev = {}
    if 'updatedAt' not in status and prev.get('updatedAt'):
        status['updatedAt'] = prev['updatedAt']
    write_if_changed(OUT_STATUS, json.dumps(status, ensure_ascii=False, indent=1) + '\n')

    print(f'calendars={cal_status} events_blocks={len(parts)} changed={changed} errors={errors}')
    if errors and not parts:
        sys.exit(1)


if __name__ == '__main__':
    main()
