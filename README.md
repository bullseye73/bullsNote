# BullsNote

**노트와 할일을 한곳에.** 생각은 노트로 적고, 해야 할 일은 할일로 꺼내고, 하루는 "오늘" 화면에서 한눈에 봅니다.

Windows · macOS · Linux 데스크톱 앱과 iPhone · iPad · Android에서 설치해 쓰는 웹 앱(PWA)을 지원합니다.

![오늘 화면](docs/images/today.jpg)

- **버전:** 2.0.3
- **플랫폼:** Windows · macOS · Linux · PWA
- **스택:** Electron, React 18, TypeScript, Vite
- **라이선스:** [MIT](LICENSE)

---

## 목차

- [소개](#소개)
- [주요 기능](#주요-기능)
- [단축키](#단축키)
- [데이터는 어디에 저장되나요](#데이터는-어디에-저장되나요)
- [빌드 가이드](#빌드-가이드)
- [모바일에서 쓰기 (PWA)](#모바일에서-쓰기-pwa)
- [AI 연결 (Gemini · MCP)](#ai-연결-gemini--mcp)
- [웹 클리퍼 (Chrome 확장프로그램)](#웹-클리퍼-chrome-확장프로그램)
- [프로젝트 구조](#프로젝트-구조)
- [문제 해결](#문제-해결)
- [라이선스](#라이선스)

---

## 소개

BullsNote는 **노트와 할일, 두 기둥**으로 이루어진 개인 지식관리 앱입니다.

| 원칙 | 의미 |
|---|---|
| 노트와 할일이 이어져 있다 | 노트 속 체크리스트를 바로 할일로 만들고, 할일을 완료하면 원래 노트의 체크박스도 함께 체크됩니다. |
| 일정은 할일을 보여주는 방법이다 | 따로 일정을 관리하지 않습니다. 할일의 마감일과 기간이 목록·보드·타임라인에서 서로 다른 모양으로 보입니다. |
| 로그인 없이 바로 시작하거나 클라우드로 이어쓴다 | 설치 후 게스트 모드로 바로 시작하거나, Supabase 계정(Google·이메일·매직링크)으로 여러 기기에서 이어서 쓸 수 있습니다. |
| 데이터는 내 것이다 | 노트는 내 기기(`.md` 볼트/브라우저)에 1차 저장됩니다. 클라우드 동기화는 RLS가 적용된 내 Supabase 프로젝트를 사용하며, Google Drive 수동 백업·가져오기도 지원합니다. |

![첫 화면](docs/images/welcome.jpg)

---

## 주요 기능

### 오늘 — 하루를 한 화면에

앱을 열면 가장 먼저 보이는 화면입니다.

- **오늘 할 일:** 마감이 지난 할일, 오늘 마감인 할일, 진행 중인 할일을 모아 보여줍니다. 그날 완료한 일은 아래 "완료" 묶음에 남습니다.
- **오늘 일정:** 알림 시각이 있는 할일을 시간 순서로 보여주고, 지금 시각을 선으로 표시합니다.
- **진행 중인 기간 작업:** 여러 날에 걸친 작업이 얼마나 지났는지 막대로 보여줍니다.
- **날짜 이동:** ‹ › 버튼과 달력으로 어제나 내일, 원하는 날짜로 옮겨 볼 수 있습니다.
- **오늘 브리핑 (AI):** 버튼을 누르면 할 일·일정·오늘 노트를 3~4줄로 요약합니다. 요약은 그날 노트에 저장됩니다.

### 오늘 노트 (Daily Note) — 하루 계획표

![오늘 노트](docs/images/daily-note.jpg)

- 날짜별로 노트가 하나씩 만들어집니다. 오늘 화면에서 바로 편집할 수 있습니다.
- 템플릿은 "오늘 순서 · 주의할 점 · 메모" 세 칸입니다. "오늘 순서"에는 그날 할 일이 미리 채워집니다.
- 빠른 입력에서 "오늘 노트"를 고르면 메모 칸에 `HH:MM 내용` 한 줄이 붙습니다.

### 빠른 입력 — 한 줄로 할일 만들기 (`⌘N` / `Ctrl+N`)

![빠른 입력](docs/images/quick-capture.jpg)

`내일 3시 견적서 회신 #업무`처럼 쓰면 날짜·시각·태그를 알아서 읽습니다.

| 이렇게 쓰면 | 이렇게 읽어요 |
|---|---|
| 오늘 · 내일 · 모레 · 글피 | 마감일 |
| 11/20 · 11월 20일 · 금요일 · 3일 후 | 마감일 |
| 3시 · 오후 2시 반 · 14:30 | 알림 시각 (오전·오후 없이 1~7시는 오후로 봄) |
| #업무 | 태그 |

- 날짜가 있으면 할일로, 없으면 노트로 저장됩니다. `Tab`으로 할일 · 노트 · 오늘 노트를 바꿀 수 있습니다.
- **AI로 해석 (✨):** "다음 주 화요일 오전까지"처럼 규칙으로 읽기 어려운 문장은 Gemini가 다시 읽습니다. 결과가 이상하면 버리고 기존 해석을 그대로 씁니다.
- **클립보드 가져오기 (`⌘J` / `Ctrl+J`):** 클립보드의 글을 가져와 노트로 저장합니다. 긴 글은 AI로 요약할 수 있습니다.

### 할일 — 목록 · 보드 · 타임라인

같은 할일을 세 가지 모양으로 봅니다. 상태(대기 · 진행 중 · 완료 · 중단), 기간, 폴더, 태그로 거를 수 있습니다.

| 목록 | 보드 |
|---|---|
| ![할일 목록](docs/images/todos-list.jpg) | ![할일 보드](docs/images/todos-board.jpg) |

![타임라인](docs/images/todos-timeline.jpg)

- **목록:** 미완료 할일이 마감일이 빠른 순서로 보입니다. 맨 위 입력칸에서 바로 추가할 수 있습니다.
- **보드:** 상태별 칸반입니다. 카드를 드래그 앤 드롭으로 다른 열에 놓아 상태를 바로 변경하거나, 카드를 눌러 상세 창에서 상태와 날짜를 바꿉니다. 열 제목을 더블클릭하거나 연필 아이콘을 눌러 상태 이름을 바꿀 수 있으며(최대 24자), 보드 우측의 `+ 상태 추가`로 커스텀 상태를 추가하거나 기본 4가지 외 커스텀 상태를 삭제할 수 있습니다. 추가·수정된 상태는 필터 칩과 에디터·노트 목록의 상태 메뉴에도 즉시 반영되며, 커스텀 상태를 삭제하면 해당 상태의 할일은 안전하게 `대기` 상태로 옮겨집니다. "기본 이름 복원" 버튼으로 기본 상태 이름을 되돌릴 수 있습니다.
- **타임라인:** 할일 기간을 막대로 보는 간트 차트입니다. 근무일(주말·공휴일 제외)로 기간을 계산할 수 있습니다.
- **체크리스트 연결:** 노트의 체크리스트 항목 옆 "+ 할일로"를 누르면 할일이 만들어지고, 두 체크 상태가 서로 따라갑니다.

### 노트 — 블록 에디터

![노트 에디터](docs/images/note-editor.jpg)

- **블록 에디터:** Notion처럼 `/`로 표·코드·Mermaid 다이어그램·이미지·파일을 넣고, 블록을 끌어서 순서를 바꿉니다.
- **코드 블록:** Mermaid를 포함한 19개 언어의 Shiki 문법 강조와 줄 번호·접기·복사를 지원합니다.
- **Mermaid 다이어그램 에디터:** `/` 메뉴("Mermaid 다이어그램")나 상단 편집 툴바로 삽입하면 코드와 실시간 Drawing을 나란히 보는 **분할 에디터(`에디터`) 모드**로 바로 열립니다.
  - 기본 **Flowchart** 스타터 코드와 5종 템플릿(Flowchart · Sequence · ERD · Gantt · Mindmap)을 제공하며, `에디터`(분할) · `다이어그램` · `코드` 보기를 전환할 수 있습니다(다이어그램 보기 더블클릭 시 분할 에디터 복귀).
  - **Shiki Mermaid 문법 강조 & 실시간 Lint:** 코드 편집 시 실시간 구문 검사를 수행해 툴바 상태 배지(`✓ 구문 정상` / `⚠ N행 오류`)와 줄 번호 거터의 오류 행을 하이라이트하며, 문법 오류 시 마지막 정상 다이어그램을 유지합니다.
  - **테마 · 모양 프리셋 & 저장:** 기본 `Redux Color` 테마와 `Neo` 모양(Look)을 포함해 테마 6종(`Redux Color` · `Redux` · `Neo` · `기본` · `Forest` · `Neutral`)과 모양 3종(`Neo` · `Classic` · `Hand Drawn`)을 선택할 수 있으며, 선택값은 `localStorage`에 저장되고 다크/라이트 모드에 맞춰 자동 대응합니다.
  - **미리보기 전용 컨트롤 & 인쇄:** 테마·모양 선택, 인라인 줌/드래그 패닝(`-` · `100%` · `+`), **SVG 복사**, **확대 모달**(25%~300% 줌 · SVG 다운로드)을 미리보기 화면 내 전용 컨트롤로 제공하며, **인쇄(`⌘P` / `Ctrl+P`)** 시에는 코드와 툴바를 숨기고 렌더링된 SVG 다이어그램만 출력합니다.
- **날짜 넣기:** `@오늘`, `@내일`처럼 쓰면 날짜가 들어갑니다.
- **목차:** 오른쪽 가장자리의 얇은 막대에 마우스를 올리면(모바일은 탭) 제목 목록이 펼쳐집니다. 본문을 가리지 않습니다.
- **정리:** 폴더 · 하위 노트(트리) · 고정 · 즐겨찾기 · 7가지 색상 라벨로 정리합니다. 본문의 `#태그`는 자동으로 모입니다.
- **신규 · 미확인 뱃지 (`UnreadBadgeService`):** 동기화·외부 유입으로 새로 추가된 노트와 할일은 사이드바·모바일 탭의 미확인 카운트 뱃지와 항목별 `NEW` 뱃지로 표시됩니다. 항목을 열면 개별 읽음 처리되며 "모두 읽음" 버튼으로 일괄 해제할 수 있고, PWA Badging API(`navigator.setAppBadge`)·브라우저 탭 제목·Electron OS 앱 아이콘 뱃지(`badge:setCount`)에도 총 미확인 갯수가 실시간 동기화됩니다.
- **댓글 · 답글(스레드):** 노트 하단에 댓글과 1단계 하위 답글을 달고, 수정·삭제·해결됨 표시 및 미해결 필터링을 할 수 있습니다. 댓글 내용은 노트 검색에도 포함됩니다.
- **독립 창에서 편집:** 에디터 상단 버튼 또는 노트 목록 `⋯` 메뉴의 "새 창에서 열기"로 노트를 별도 창에 띄워 나란히 보며 편집할 수 있습니다. 메인 창과 독립 창 간 변경·삭제 내용은 실시간으로 동기화됩니다.
- **편집 히스토리:** 최대 30개까지 자동으로 저장하고, 한 번에 되돌릴 수 있습니다.
- **내보내기:** 인쇄 미리보기, PDF 저장, 마크다운·HTML·일반 텍스트로 복사하거나 파일로 저장할 수 있습니다. 데스크톱 앱에서는 선택한 노트의 HTML만 오프스크린 창에서 단독 렌더링(`electron/print-ipc.js` · `exportUtils.ts`)하므로 노트 목록이나 사이드바가 섞이지 않습니다.

### 알림 · Google Calendar

![알림](docs/images/reminder.jpg)

- **알림 시각:** 날짜·시각을 정하고 반복(매일 · 평일 · 매주 · 매월)을 고를 수 있습니다.
- **마감일 알림:** 마감일만 정한 할일은 그날 09:00에 알려줍니다.
- **Google Calendar 연동:** Google 계정을 연결하면 알림이 캘린더에도 등록됩니다. 그러면 휴대폰에서도 10분 전과 정각에 알림을 받습니다.

### 클라우드 동기화 · 계정 (Supabase)

- **원클릭 로그인 (`LoginView` · `SupabaseAccountModal`):** Google 원클릭 로그인(웹 PKCE 리디렉트 · Electron 데스크톱 루프백 PKCE), 이메일/비밀번호 회원가입·로그인, 매직링크(비밀번호 없는 로그인), 인증 메일 재발송을 지원합니다. 로그인 없이 게스트 모드로도 바로 사용할 수 있습니다.
- **단일 클라우드 동기화 엔진 (`primarySyncEngine`):** 로그인 시 Supabase(`bullsnote_notes` · `bullsnote_projects` · `bullsnote_settings`)를 단일 기본 동기화 엔진(`'supabase' | 'local'`)으로 사용하며, RLS(Row Level Security)로 본인 데이터만 격리·동기화해 기존 Drive와의 이중 동기화(split-brain)를 제거했습니다.
- **Google Drive 수동 백업 · 1회 가져오기:** Google Drive는 자동 노트 동기화 대신 **수동 백업 및 기존 노트 1회 가져오기** 용도로 전환되었습니다. **Google Calendar · Google Tasks**는 기존처럼 독립적인 양방향 연동으로 유지됩니다.
- **자체 Supabase 연결:** 자세한 프로젝트 생성 및 스키마 적용 방법은 [`docs/SUPABASE_SETUP.md`](docs/SUPABASE_SETUP.md)를 참고하세요.

### 모바일

| 노트 목록 | 노트 편집 |
|---|---|
| <img src="docs/images/mobile-list.jpg" width="280" alt="모바일 노트 목록"> | <img src="docs/images/mobile-note.jpg" width="280" alt="모바일 노트 편집"> |

- **휴대폰:** 한 화면에 하나씩 보여주고, 아래 탭(폴더 · 노트목록 · 할일관리 · 플래너 · 오늘노트 · 새 노트)으로 이동합니다.
- **태블릿:** 목록과 에디터를 두 칸으로 보여줍니다.
- **노트 편집:** 위쪽 막대 하나에 주요 버튼만 두고, 나머지는 `⋯` 메뉴로 옮겼습니다. 아래로 스크롤하면 제목 영역이 접힙니다.

---

## 단축키

| 동작 | macOS | Windows · Linux |
|---|---|---|
| 빠른 입력 | `⌘N` | `Ctrl+N` |
| 검색 | `⌘K` | `Ctrl+K` |
| 클립보드로 빠른 입력 | `⌘J` | `Ctrl+J` |
| 인쇄 | `⌘P` | `Ctrl+P` |
| 빠른 입력에서 종류 바꾸기 | `Tab` | `Tab` |
| 빠른 입력에서 메모 추가 | `⇧Enter` | `Shift+Enter` |

---

## 데이터는 어디에 저장되나요

| 환경 | 저장 위치 |
|---|---|
| 데스크톱 앱 | `문서/BullsNote` 폴더에 노트 한 개당 `.md` 파일 한 개로 저장됩니다. 맨 위 frontmatter에 정보가 들어가고 본문은 Markdown입니다. 다른 편집기로 고친 내용도 앱이 감지해 다시 읽습니다. 저장 폴더는 사이드바에서 바꿀 수 있습니다. |
| 웹 · PWA | 브라우저 저장소에 저장됩니다. |
| Supabase 클라우드 (선택) | 로그인 시 단일 기본 동기화 엔진(`primarySyncEngine: 'supabase'`)으로 동작하며, RLS가 적용된 `bullsnote_notes` · `bullsnote_projects` · `bullsnote_settings` 테이블에 동기화됩니다. |
| Google Drive (수동 백업 · 1회 가져오기) | 필요 시 내 Drive의 BullsNote 폴더로 수동 백업하거나 기존 노트를 1회 가져옵니다. |

---

## 빌드 가이드

### 준비물

| 항목 | 버전 |
|---|---|
| Node.js | 22 이상 (CI와 같은 버전) |
| npm | Node.js에 포함된 버전 |
| macOS용 빌드 | macOS 필요 |
| Linux용 빌드 | Linux 또는 WSL2 권장 |

### 설치

```bash
git clone https://github.com/bullseye73/bullsNote.git
```

```bash
cd bullsNote && npm install
```

### 개발 실행

| 명령 | 하는 일 |
|---|---|
| `npm run dev` | Vite 개발 서버(5190 포트)와 Electron 데스크톱 앱을 함께 실행 |
| `npm run dev:browser` | 브라우저용 개발 서버만 실행 (같은 Wi-Fi의 휴대폰에서 `http://<PC IP>:5190`으로 접속 가능) |
| `npm test` | 단위 테스트(Vitest) 실행 |
| `npm run build` | 타입 검사 후 웹 빌드 (`dist/`) |

### 데스크톱 설치 파일 만들기

```bash
npm run dist
```

현재 OS용 설치 파일이 `release/` 폴더에 만들어집니다. 특정 OS용은 `npm run dist:win`, `npm run dist:mac`, `npm run dist:linux`로 만듭니다.

| OS | 결과물 |
|---|---|
| Windows | NSIS 설치 파일, 포터블 실행 파일 |
| macOS | `.dmg`, `.zip` |
| Linux | `.AppImage`, `.deb` |

### 환경 변수 (선택)

Supabase 클라우드 인증·동기화와 Google Calendar/Tasks/Drive 수동 백업을 빌드 시 내장하려면 프로젝트 루트에 `.env.local`(또는 `.env`) 파일을 만들고 아래 값을 넣으세요. 이 파일은 Git에 올리지 않습니다.

```
VITE_SUPABASE_URL=<Supabase Project URL>
VITE_SUPABASE_ANON_KEY=<Supabase Anon Key>
VITE_GOOGLE_CLIENT_ID=<Google Cloud OAuth 클라이언트 ID>
VITE_GOOGLE_CLIENT_SECRET=<데스크톱 앱 클라이언트 보안 비밀>
```

값이 없어도 앱은 동작합니다. 로그인 화면·계정 모달의 **"Supabase 연결 설정"** 또는 Google 연동 창의 **"고급"** 메뉴에서 사용자가 직접 입력해 `localStorage`에 저장할 수 있습니다. (세부 설정: [`docs/SUPABASE_SETUP.md`](docs/SUPABASE_SETUP.md))

### 릴리스 (GitHub Actions)

`v`로 시작하는 태그를 올리면 `.github/workflows/release.yml`이 세 OS용 설치 파일과 자동 업데이트 메타데이터(`*.yml`, `*.blockmap`)를 만들어 GitHub Release에 올립니다.

데스크톱 앱은 실행 후 백그라운드에서 새 버전을 자동 확인·다운로드(`electron/updater.js`)하고, 준비가 끝나면 재시작 확인 팝업(`UpdateModal`)을 띄웁니다. 타이틀바의 버전 배지(`v...`)를 클릭해 수동으로 확인할 수도 있으며, 미서명 macOS 빌드에서는 GitHub Releases `.dmg` 다운로드 안내로 폴백합니다.

```bash
npm version minor
```

```bash
git push origin main --tags
```

> 저장소의 **Settings → Actions → General → Workflow permissions**를 "Read and write"로 바꿔 두어야 Release에 파일이 올라갑니다.

---

## 모바일에서 쓰기 (PWA)

`main` 브랜치에 푸시하면 `.github/workflows/deploy-pwa.yml`이 GitHub Pages에 웹 앱을 배포합니다. 처음 한 번은 저장소의 **Settings → Pages → Source**를 "GitHub Actions"로 바꿔 주세요.

- **iPhone · iPad (Safari):** 배포 주소에 접속한 뒤 공유 → **홈 화면에 추가**를 누릅니다.
- **Android (Chrome):** 배포 주소에 접속한 뒤 메뉴(`⋮`) → **앱 설치**를 누릅니다.

홈 화면 아이콘으로 열면 주소창 없이 앱처럼 실행됩니다. PC와 같은 데이터를 쓰려면 PC 앱의 동기화 창에 있는 QR 코드나 연동 코드로 연결하세요.

---

## AI 연결 (Gemini · MCP)

AI 기능은 모두 선택 사항이며, 켜지 않아도 앱의 모든 기본 기능을 쓸 수 있습니다.

### Gemini (앱 안에서 쓰는 AI)

사이드바 아래 **AI 연결**에서 개인 Gemini API 키를 넣으면 켜집니다. 키는 내 기기에만 저장됩니다.

- **에디터:** `/` 메뉴와 "AI 보조"로 요약, 다듬기, 이어 쓰기를 합니다.
- **오늘 브리핑:** 할 일·일정·오늘 노트를 3~4줄로 요약합니다.
- **빠른 입력:** ✨ 버튼으로 날짜·시각을 AI가 다시 읽습니다.
- **클립보드 정리:** 긴 글을 요약해서 노트로 저장합니다.

AI는 버튼을 누를 때만 호출됩니다.

### MCP (Claude Desktop · Gemini CLI에서 BullsNote 쓰기, 데스크톱 전용)

사이드바 저장 폴더 옆의 🔌 버튼을 누르면 Claude Desktop이나 Gemini CLI에 BullsNote MCP 서버가 등록됩니다. 사용자 PC에 Node.js가 없어도 됩니다.

| 도구 | 하는 일 |
|---|---|
| `save_note` | 대화 내용을 노트로 저장 (기본 위치: "AI 노트" 폴더) |
| `list_projects` | 폴더 목록 확인 |
| `add_todo` | 할일 추가 (마감일 · 알림 시각 · 메모) |
| `list_today` | 오늘 할 일 · 오늘 완료한 일 · 오늘 일정 조회 |
| `search_notes` | 노트·할일 찾기 (제목 · 본문) |
| `read_note` | 노트·할일 전체 내용 읽기 |
| `update_note` | 노트 수정 (제목 · 덧붙이기 · 일부 바꾸기 · 전체 교체) |
| `update_todo` | 할일 수정 (제목 · 마감일 · 알림 시각 · 메모 · 상태) |
| `complete_todo` | 할일 완료 (하위 할일과 원본 노트 체크박스 포함) |

예: Claude에게 "내일 오후 3시에 보고서 회신 할일 추가해줘"라고 말하면 BullsNote 할일에 바로 들어갑니다. 노트를 수정하면 수정 전 글이 그 노트의 기록에 남아 앱에서 되돌릴 수 있습니다(앱이 켜져 있을 때 남긴 기록에는 이미지가 빠집니다).

---

## 웹 클리퍼 (Chrome 확장프로그램)

브라우저에서 보고 있는 웹 페이지나 선택한 텍스트를 로컬 BullsNote 데스크톱 앱으로 바로 보내는 **BullsNote Clipper & Sidekick** Chrome 확장프로그램(Manifest V3, `extension/`)과 Electron 로컬 브리지(`electron/clipper-bridge.js`, `127.0.0.1:41905`)를 제공합니다.

- **Popup & Side Panel 실시간 동기화:** `chrome.storage.local`을 통해 초안과 저장 상태를 공유하므로 팝업과 사이드 패널을 오가도 입력 내용이 그대로 유지됩니다.
- **기본 폴더(`03_Resources`) 및 동일 URL 업데이트:** `노트` 모드는 기본적으로 `03_Resources` 폴더에 저장되며(`할일관리` · `Daily Note` 모드도 지원), 같은 URL을 다시 클립하면 중복 생성 대신 기존 노트를 업데이트합니다.
- **Markdown → BlockNote 변환:** 클립된 마크다운 본문은 `NotesController`에서 BlockNote 블록 JSON으로 변환되어 에디터 서식 그대로 저장됩니다.
- **AI 마크다운 요약 & 자동 키워드 태그:** Chrome 내장 AI(`Summarizer` / `LanguageModel`) 또는 로컬 규칙 기반 폴백으로 본문을 마크다운 요약하고, 제목·본문에서 핵심 키워드 태그를 자동 추출합니다(외부 서버 전송 없음).
- **오프라인 대기열:** 데스크톱 앱이 꺼져 있으면 `chrome.storage.local` 대기열(최대 100건)에 임시 저장했다가 앱 연결 시 자동으로 일괄 전송합니다.
- **스토어 등록 & 개인정보 보호:** 권한 근거와 Local-First 개인정보 처리방침은 [`extension/CHROMEWEBSTORE.md`](extension/CHROMEWEBSTORE.md)를 참고하세요.

---

## 프로젝트 구조

MVC 구조입니다. 규칙(model)은 화면과 분리된 순수 함수로 두고, 단위 테스트로 검증합니다.

```mermaid
flowchart LR
    subgraph Runtime["클라이언트 런타임 & 확장"]
        Desktop["Desktop App (Electron 44)"]
        PWA["Web / Mobile PWA"]
        Clipper["Chrome Extension\n(BullsNote Clipper · MV3)"]
    end

    subgraph ElectronIPC["Electron Main & IPC (electron/)"]
        Bridge["clipper-bridge.js\n(127.0.0.1:41905 HTTP)"]
        AuthIPC["google-auth-ipc.js\n(PKCE Loopback OAuth)"]
        PrintIPC["print-ipc.js\n(Offscreen PDF/Print)"]
        Updater["updater.js\n(electron-updater · macOS 폴백)"]
    end

    subgraph App["BullsNote MVC (src/)"]
        View["View (src/view/)\nLoginView · SupabaseAccountModal · UpdateModal\nToday · Todos · NoteEditorView"]
        Ctrl["Controller (src/controller/)\nNotesController (primarySyncEngine · 상태 · 히스토리)"]
        Model["Model (src/model/)\nSupabaseService · exportUtils · Note/Todo\ncodeHighlight · mermaidService · FileVault"]
    end

    subgraph Ext["저장소 · 클라우드 · 외부 연동"]
        Vault[("로컬 .md 볼트 / 브라우저 저장소")]
        Supabase[("Supabase Cloud\n(Auth + RLS DB)")]
        Google["Google Drive (수동 백업/가져오기)\nCalendar · Tasks (독립 연동)"]
        AI["Gemini API · MCP Server"]
    end

    Desktop --> View
    PWA --> View
    Clipper <-->|GET /health · POST /clip| Bridge
    Bridge -->|IPC clipper:incoming| Ctrl
    View <--> Ctrl
    Ctrl --> Model
    Ctrl -->|Auth/Print IPC| AuthIPC
    Ctrl -->|HTML → PDF/Preview| PrintIPC
    Model --> Vault
    Model --> Supabase
    Model --> Google
    Model --> AI
```

```
src/
  model/        규칙과 저장 — 노트·할일·플래너 규칙, 빠른 입력 해석, Daily Note, 오늘 브리핑,
                SupabaseService(Auth·RLS 클라우드 동기화), exportUtils(단독 노트 HTML·PDF/인쇄),
                Google Drive(수동 백업/가져오기)·Calendar·Tasks, 창 간 동기화(NoteWindowSync),
                미확인 뱃지 추적(UnreadBadgeService), 파일 볼트 형식, 코드 강조(codeHighlight) · Mermaid 다이어그램(mermaidService, mermaidSlashMenu)
    __tests__/  Vitest 단위 테스트
  controller/   NotesController.tsx — 앱 상태·동작, primarySyncEngine('supabase' | 'local') 오케스트레이션
  view/         화면 — LoginView, SupabaseAccountModal, UpdateModal, 오늘, 할일(목록·보드·타임라인),
                노트 에디터(NoteEditorView · EditorToolbar)·댓글(NoteCommentsView), 사이드바, 모바일 화면
electron/       데스크톱 셸 — 메인·독립 창, 트레이, 저장 폴더, PKCE 루프백 인증(google-auth-ipc.js),
                오프스크린 노트 PDF/인쇄(print-ipc.js), 자동 업데이트(updater.js), 앱 뱃지(badge:setCount), MCP 등록, 로컬 클리퍼 브리지(clipper-bridge.js)
  mcp/          MCP 서버 (의존성 없는 stdio 서버)
supabase/
  schema.sql    bullsnote_notes · bullsnote_projects · bullsnote_settings 테이블 및 RLS 정책
extension/      BullsNote Clipper & Sidekick Chrome MV3 확장프로그램 (Popup · SidePanel · AI 요약 · 오프라인 큐)
  CHROMEWEBSTORE.md  Chrome Web Store 등록 정보 및 Local-First 개인정보 처리방침
public/         PWA 매니페스트, 서비스 워커, 아이콘
docs/           설계 스펙(SUPABASE_SETUP.md 포함) 및 README 이미지
DESIGN.md       전체 시스템 아키텍처 및 구성도
```

| 영역 | 사용 기술 |
|---|---|
| 앱 | Electron 44, React 18, TypeScript, Vite 5 |
| UI | Mantine 7, Tabler Icons |
| 에디터 | BlockNote 0.55, Shiki (코드 강조), Mermaid (다이어그램) |
| 테스트 | Vitest |

---

## 문제 해결

- **macOS에서 "손상되었기 때문에 열 수 없습니다"가 뜰 때:** Apple 공증을 받지 않은 앱이라 생기는 경고이고, 파일이 손상된 것은 아닙니다. 앱을 `응용 프로그램` 폴더로 옮긴 뒤 아래 명령을 실행하세요.

  ```bash
  xattr -cr /Applications/BullsNote.app
  ```

- **Windows에서 NSIS 오류가 날 때:** `%LOCALAPPDATA%\electron-builder\Cache\nsis` 폴더를 지우고 다시 빌드하세요.
- **Electron 다운로드가 실패할 때:** `npm install --ignore-scripts`로 설치한 뒤 `node node_modules/electron/install.js`를 따로 실행하세요.
- **AI·Drive 통신이 막힐 때:** `index.html`의 CSP(`connect-src`)에 해당 주소가 허용되어 있는지 확인하세요.

---

## 라이선스

[MIT License](LICENSE) © 2026 bullseye

누구나 자유롭게 쓰고, 고치고, 배포하고, 상업적으로도 이용할 수 있습니다. 단, 저작권 표시와 라이선스 문구를 함께 남겨야 합니다. 소프트웨어는 "있는 그대로" 제공되며 어떠한 보증도 하지 않습니다.

**함께 쓰는 오픈소스**

- 사용한 오픈소스 패키지의 라이선스 고지는 빌드할 때 `dist/THIRD_PARTY_NOTICES.txt`로 자동 생성되며, 웹 앱과 설치 파일에 함께 들어갑니다.
- 대부분 MIT · ISC · BSD · Apache-2.0 라이선스입니다.
- 블록 에디터 [BlockNote](https://github.com/TypeCellOS/BlockNote)(`@blocknote/core`, `@blocknote/react`, `@blocknote/ariakit`)는 **MPL-2.0**입니다. 수정하지 않고 그대로 사용합니다. BlockNote 파일을 고치면 고친 파일의 소스를 MPL-2.0으로 공개해야 합니다.
- `@blocknote/xl-*` 패키지는 GPL 또는 상용 라이선스이므로, 추가하기 전에 라이선스를 확인하세요.

**이름과 아이콘**

MIT 라이선스는 "BullsNote"라는 이름과 아이콘의 사용 권한까지 주지는 않습니다. 이 프로젝트를 고쳐서 따로 배포할 때는 다른 이름과 아이콘을 써 주세요.
