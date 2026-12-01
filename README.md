# 여백의 기록 v4

노션 스타일 다이어리 · 방문장소 아카이브 · 네이버 캘린더 일정을 한 화면에서 다루는 개인용 웹앱(PWA)입니다.
GitHub Pages로 배포하고 iPhone/iPad Safari에서 **홈 화면에 추가**해 앱처럼 씁니다.

## 기능

| 화면 | 내용 |
|---|---|
| 🗓️ 캘린더 | 네이버 일정(CalDAV · 반복·종일·여러 날) + 방문장소 + 일기를 한 달력에. 좌우 스와이프로 월 이동, 일정 → "장소로 기록"/"일기에 넣기" |
| 📝 다이어리 | 노션식 블록 에디터: `/` 슬래시 메뉴, `# ` `## ` `- ` `[] ` `> ` `---` 단축키, Enter 분할·Backspace 병합, 블록 이동/전환/복제, 사진(여러 장)·장소·일정 블록, 아이콘·커버·기분·태그 |
| 📍 방문장소 | **📷 사진으로 자동 기록**(촬영일·GPS로 방문 단위 묶기 → 날짜·지역·장소명·카테고리 자동), 사진 여러 장, 별점·재방문 의사, 방문 횟수, 정렬·검색, 네이버 지도 바로가기, 수정·삭제 |
| 📚 타임라인 | 일기+장소 통합 피드, 다중 단어 검색, "지난 오늘" |
| ☁️ 동기화 | 비공개 GitHub 레포에 자동 저장(기기 간 레코드 단위 병합, 삭제 전파, 변경 이력 = 커밋 기록) |
| 💾 백업 | JSON 내보내기/가져오기(사진 포함), 구버전(v3) 데이터 자동 이전 |

오프라인에서도 열리며(서비스 워커), 다크 모드를 지원합니다.

## 설치

### 1. 앱 배포 (이 레포 `journal`, 공개)
GitHub → `orgio98/journal` → **Settings › Pages** → Source: `Deploy from a branch`, Branch: `main` / `(root)` 저장.
몇 분 뒤 `https://orgio98.github.io/journal/` 에서 열립니다. Safari로 열어 공유 › **홈 화면에 추가**.

> iOS Safari는 홈 화면에 추가하지 않은 사이트의 저장 데이터를 7일 미사용 시 지울 수 있습니다. 홈 화면 앱으로 쓰고, 아래 동기화를 켜 두세요.

### 2. 데이터 레포 (비공개) + 토큰
일기는 **앱 레포와 다른 Private 레포**에 저장합니다. (`journal`은 Pages용이라 공개 상태)

1. 새 레포 `journal-data` 생성 — **Private**, README 포함 체크
2. GitHub › Settings › Developer settings › **Fine-grained tokens** › Generate new token
   - Repository access: *Only select repositories* → `journal-data`
   - Repository permissions:
     - **Contents: Read and write** (필수 — 일기·사진 동기화)
     - **Actions: Read and write** (권장 — 앱의 📅 버튼으로 네이버 일정 즉시 갱신)
     - **Workflows: Read and write** (권장 — 앱에서 네이버 연동 원클릭 설치)
3. 앱 ⚙️ 설정 › GitHub 동기화에 `orgio98/journal-data` 와 토큰 입력 → **연결 확인**(공개 레포면 경고가 뜹니다) → 저장

데이터 구조:
```
journal-data/
├─ data/journal.json            일기·장소 (사진 제외, 텍스트만)
├─ data/naver.ics               네이버 일정 (Actions가 매시간 갱신)
├─ data/naver-status.json       네이버 수집 상태·오류
├─ photos/YYYYMM/<id>.jpg       사진 (긴 변 1280px JPEG로 최적화)
├─ scripts/naver_caldav.py      네이버 CalDAV 수집 스크립트
└─ .github/workflows/naver-calendar.yml
```

### 3. 네이버 캘린더
네이버 캘린더는 **iCal 구독 주소를 제공하지 않고 CalDAV만 지원**합니다. 브라우저나 Apps Script로는 CalDAV를 읽을 수 없어서,
데이터 레포의 **GitHub Actions**가 매시간 CalDAV로 일정을 읽어 `data/naver.ics`로 저장하고, 앱은 동기화 토큰으로 그 파일을 읽습니다.

1. **네이버 애플리케이션 비밀번호 만들기** — 네이버 › 내정보 › 보안설정에서 **2단계 인증**을 켠 뒤, 같은 화면의 **애플리케이션 비밀번호 관리**에서 새 비밀번호를 생성합니다. (로그인 비밀번호로는 CalDAV 접속이 거부됩니다)
2. **연동 설치** — 앱 ⚙️ 설정 › 네이버 캘린더 › **① 연동 설치**. 토큰에 Workflows 권한이 없다면 수동으로:
   - 이 레포의 `naver-sync/naver_caldav.py` → `journal-data`의 `scripts/naver_caldav.py`
   - 이 레포의 `naver-sync/naver-calendar.yml` → `journal-data`의 `.github/workflows/naver-calendar.yml`
   (GitHub 웹에서 *Add file › Create new file* 후 내용 붙여넣기)
3. **시크릿 등록** — `journal-data` › Settings › Secrets and variables › Actions › New repository secret
   - `NAVER_ID` : 네이버 아이디(@ 앞부분)
   - `NAVER_APP_PASSWORD` : 1번에서 만든 애플리케이션 비밀번호
   - `EXTRA_ICAL_URLS` (선택) : 함께 볼 다른 캘린더의 iCal 주소(예: 구글 캘린더 비공개 주소), 여러 개는 줄바꿈으로
4. `journal-data` › **Actions** 탭 › *naver-calendar* › **Run workflow**로 첫 실행 → 초록색이면 성공. 이후 앱의 📅 버튼을 누르면 갱신됩니다.

- 기본으로 과거 2년 ~ 앞으로 400일의 일정을 가져옵니다(`PAST_DAYS`, `FUTURE_DAYS` 시크릿으로 조절).
- 실패하면 앱 캘린더 하단과 설정에 오류가 표시되고, Actions 실행 기록에서 자세한 로그를 볼 수 있습니다.
- 비공개 레포의 Actions는 무료 플랜 기준 월 2,000분이 제공되며, 매시간 실행은 월 약 720분을 씁니다.

### 4. 이전 버전에서 옮기기
같은 주소(`orgio98.github.io`)에서 쓰던 구버전 데이터는 첫 실행 때 **자동으로** 옮겨집니다(샘플 데이터·빈 일기 제외).
다른 기기에 있던 구버전 Gist 백업은 ⚙️ 설정 › "구버전 Gist ID에서 가져오기"로 옮길 수 있습니다.

### 사진 촬영 정보 참고
- 위치로 장소명을 찾을 때 OpenStreetMap(Nominatim)을 쓰므로 국내 작은 가게는 이름 대신 '○○구 방문'으로 기록될 수 있습니다(카드에 '이름 확인' 표시).
- iPhone 사진 보관함에서 고를 때 위치가 빠질 수 있습니다. 선택 화면 상단 **옵션 › 위치 포함**을 켜거나 '파일'에서 고르세요.

## 개발

```
index.html            앱 셸
assets/app.js         UI · 에디터 · 동기화 오케스트레이션
assets/exif.js        사진 EXIF(촬영일·GPS) 파서 · 방문 묶기 (순수 모듈)
assets/ics.js         iCal 파서 + 반복 일정 전개 (순수 모듈)
assets/model.js       데이터 모델 · 병합 규칙 · 구버전 변환 (순수 모듈)
assets/store.js       IndexedDB
assets/sync.js        GitHub Contents API
naver-sync/           네이버 CalDAV 수집 스크립트 + 워크플로 (데이터 레포에 설치)
sw.js                 서비스 워커
tests/                단위 테스트 (npm test)
```

로컬 실행: `python3 -m http.server` 후 `http://localhost:8000` (ES 모듈이라 파일을 더블클릭해서는 열리지 않습니다).
테스트: `npm test` (Node 20+, 의존성 없음).

배포 후 서비스 워커 캐시를 강제로 갱신하려면 `sw.js`의 `VERSION`을 올리세요.
