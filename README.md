# TTJ Threads 자동화 — 크롬 확장 프로그램 (MV3)

`run.js`(Puppeteer 버전)와 같은 아이디어를 **크롬 확장 프로그램** 구조로 옮긴 별도 프로젝트입니다.
`run.js`는 그대로 유지되며 이 폴더와는 독립적으로 동작합니다. 둘은 코드를 공유하지 않습니다.

## run.js와의 차이점 (중요)

확장 프로그램은 사용자의 평소 브라우저 안에서 동작하기 때문에 Puppeteer 버전과 근본적으로 다른 제약이 있습니다.

| 항목 | run.js (Puppeteer) | extension (크롬 확장) |
|---|---|---|
| 실행 위치 | 별도로 띄운 크롬 인스턴스 | 사용자의 기존 브라우저 탭 |
| 로그인 | `waitForManualLogin()`으로 쿠키 폴링 대기 | 불필요 — 이미 로그인된 세션을 그대로 사용 |
| AI 호출 | CLI(Gemini/Codex/Claude) + API 모두 지원 | **API 모드만 지원 (Gemini API / GPT API)**. `child_process`가 없어 CLI 실행 불가 |
| 결과 저장 | `result.json` 파일 | `chrome.storage.local`의 `lastResult` 키 |
| 이미지 업로드 | 로컬 파일 경로(`fileInput.uploadFile`) | 팝업에서 선택한 이미지를 base64로 저장 후 `DataTransfer`로 주입 |
| 다중 계정 / 프로필 | `browser_profile/{id}_browser_profile/` 폴더별 분리 | 미지원 — 브라우저 1개 세션 기준 |
| 네트워크 응답 가로채기 | `page.on('response', ...)` | `inject.js`(MAIN 월드)가 `window.fetch`를 패치해서 동일 효과 구현 |

## 파일 구조

```
extension/
  manifest.json   ← MV3 매니페스트 (권한, content_scripts 등록)
  background.js   ← 서비스 워커: 전체 흐름 조율 + AI API 호출 (run.js의 main/tryNextUser 대응)
  content.js      ← ISOLATED 월드: DOM 스크래핑/클릭/입력 (run.js의 page.evaluate 로직 대응)
  inject.js       ← MAIN 월드: window.fetch 패치로 게시글 코드 캡처 (run.js의 page.on('response') 대응)
  popup.html/js/css ← 설정 UI (run.js 상단의 설정 변수들을 폼으로 대체)
  icons/          ← 128/48/16px 아이콘 (placeholder — 스토어 등록 전 교체 권장)
```

## 동작 흐름

1. 팝업에서 "시작" 클릭 → `background.js`의 `runAutomation()` 실행
2. `https://www.threads.com/` 탭을 찾거나 새로 열고, 같은 출처로 `fetch(credentials:'include')`를 보내 닉네임을 확인
3. `runInteractions()` — 홈 → 검색 탭 클릭 → 스크롤 1회 → 피드에서 미팔로우 유저 수집 → `tryNextUser()` 재귀로 한 명씩:
   - 유저 프로필로 이동해 최신 게시글 URL 수집
   - 게시글로 이동해 본문 스크랩 → AI 안전성 검사(`commentMode=2`일 때) → `lastResult`에 저장
   - 부적합하면 다음 유저로, 적합하면 팔로우 → 좋아요 → 리포스트 → 댓글 게시
4. `runPosting()` — `writePost=1`이면 새 글 작성 (주제 태그 → 본문 → 이미지 → 게시 → 답글)

탭 이동 후에는 `run.js`와 동일한 고정 딜레이(1.5~3초)를 사용합니다. Threads는 SPA라 `chrome.tabs.onUpdated`의 `complete` 이벤트만으로는 React 렌더링 완료를 보장할 수 없기 때문입니다.

## 설치 방법 (개발자 모드)

1. `chrome://extensions` 접속 → 우측 상단 "개발자 모드" 켜기
2. "압축해제된 확장 프로그램을 로드" 클릭 → 이 폴더(`extension/`) 선택
3. 확장 프로그램 아이콘 클릭 → 팝업에서 설정 입력 후 "설정 저장"
4. Threads에 로그인된 상태에서 "시작" 클릭

## 설정 항목 (팝업 UI)

`run.js`의 설정 변수와 1:1로 대응합니다 (CLAUDE.md의 표 참고). 단, `AI_MODE`/`SECOND_AI_MODE`는 `4`(Gemini API) 또는 `5`(GPT API)만 선택 가능합니다.

## 알려진 한계

- **서비스 워커 휴면**: MV3 서비스 워커는 약 30초 유휴 시 종료될 수 있습니다. 실행 중에는 `chrome.alarms`로 24초마다 깨우는 keep-alive를 걸어두지만, 매우 느린 AI 응답이 겹치면 워커가 재시작되어 흐름이 끊길 수 있습니다.
- **선택자 의존성**: Threads가 DOM 구조/클래스명(`x15zctf7`, `x1a6qonq` 등)을 바꾸면 `run.js`와 동일하게 깨집니다. 두 프로젝트는 선택자를 공유하지 않으므로 한쪽을 고치면 다른 쪽도 따로 고쳐야 합니다.
- **이미지 용량**: `chrome.storage.local`에 base64로 저장하므로 너무 큰 이미지는 비효율적입니다 (`unlimitedStorage` 권한으로 용량 제한 자체는 없음).
- **크롬 웹 스토어 등록 시**: `icons/`의 placeholder를 실제 브랜드 아이콘으로 교체하고, "개인정보처리 관행" 탭에 `storage`/`host_permissions` 사용 이유와 데이터 수집 여부를 명시해야 합니다.
