# 여백의 기록 v4

노션 스타일 다이어리 · 방문장소 아카이브 · 네이버 캘린더 일정을 한 화면에서 다루는 개인용 웹앱(PWA)입니다.
GitHub Pages로 배포하고 iPhone/iPad Safari에서 **홈 화면에 추가**해 앱처럼 씁니다.

## 기능

| 화면 | 내용 |
|---|---|
| 🗓️ 캘린더 | 네이버 일정(반복·종일·여러 날) + 방문장소 + 일기를 한 달력에. 좌우 스와이프로 월 이동, 일정 → "장소로 기록"/"일기에 넣기" |
| 📝 다이어리 | 노션식 블록 에디터: `/` 슬래시 메뉴, `# ` `## ` `- ` `[] ` `> ` `---` 단축키, Enter 분할·Backspace 병합, 블록 이동/전환/복제, 사진(여러 장)·장소·일정 블록, 아이콘·커버·기분·태그 |
| 📍 방문장소 | 사진 여러 장, 첫 사진의 촬영일·GPS 자동 입력, 별점·재방문 의사, 방문 횟수, 정렬·검색, 네이버 지도 바로가기, 수정·삭제 |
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
   - Permissions › Repository › **Contents: Read and write**
3. 앱 ⚙️ 설정 › GitHub 동기화에 `orgio98/journal-data` 와 토큰 입력 → **연결 확인**(공개 레포면 경고가 뜹니다) → 저장

데이터 구조:
```
journal-data/
├─ data/journal.json        일기·장소 (사진 제외, 텍스트만)
└─ photos/YYYYMM/<id>.jpg   사진 (긴 변 1280px JPEG로 최적화)
```

### 3. 네이버 캘린더 (선택)
1. PC 네이버 캘린더에서 가져올 캘린더의 **iCal 주소**를 복사합니다(캘린더 설정/공유 메뉴). 여러 캘린더 가능.
2. [script.google.com](https://script.google.com) 새 프로젝트에 `apps-script/Code.gs` 붙여넣기
3. `setup()` 안 `ICAL_URLS`에 주소 입력 → `setup` 실행 → 로그의 **ACCESS_KEY** 복사
4. **배포 › 새 배포 › 웹 앱** (실행: 나 / 액세스: 모든 사용자) → `/exec` URL 복사
5. 앱 ⚙️ 설정 › 네이버 캘린더에 URL과 ACCESS_KEY 입력 → **저장 후 불러오기**

일정은 앱을 열 때 30분이 지났으면 자동 갱신되고, 상단 📅 버튼으로 즉시 갱신할 수 있습니다.

### 4. 이전 버전에서 옮기기
같은 주소(`orgio98.github.io`)에서 쓰던 구버전 데이터는 첫 실행 때 **자동으로** 옮겨집니다(샘플 데이터·빈 일기 제외).
다른 기기에 있던 구버전 Gist 백업은 ⚙️ 설정 › "구버전 Gist ID에서 가져오기"로 옮길 수 있습니다.

## 개발

```
index.html            앱 셸
assets/app.js         UI · 에디터 · 동기화 오케스트레이션
assets/ics.js         iCal 파서 + 반복 일정 전개 (순수 모듈)
assets/model.js       데이터 모델 · 병합 규칙 · 구버전 변환 (순수 모듈)
assets/store.js       IndexedDB
assets/sync.js        GitHub Contents API
apps-script/Code.gs   네이버 iCal 프록시
sw.js                 서비스 워커
tests/                단위 테스트 (npm test)
```

로컬 실행: `python3 -m http.server` 후 `http://localhost:8000` (ES 모듈이라 파일을 더블클릭해서는 열리지 않습니다).
테스트: `npm test` (Node 20+, 의존성 없음).

배포 후 서비스 워커 캐시를 강제로 갱신하려면 `sw.js`의 `VERSION`을 올리세요.
