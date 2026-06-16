// background.js (서비스 워커) — 전체 자동화 흐름을 조율한다.
// run.js의 main() / processFriendshipMode() / tryNextUser() / runPosting()을
// 확장 프로그램 구조로 옮긴 버전. puppeteer의 page.goto/page.evaluate 대신
// chrome.tabs.update + chrome.tabs.sendMessage(content.js)를 사용한다.
//
// 중요한 차이점 (CLAUDE.md 참고):
// - AI_MODE는 CLI 모드(1/2/3)를 지원하지 않는다. API 모드만 가능: 4=Gemini API, 5=GPT API.
// - result.json 대신 chrome.storage.local의 'lastResult'에 저장한다.
// - 로그인은 사용자의 평소 브라우저 세션을 그대로 사용한다 (별도 로그인 자동화 없음).

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomWait = (min, max) => wait(Math.random() * (max - min) + min);

const DEFAULT_SETTINGS = {
  useFollow: 1,
  useLike: 1,
  useRepost: 1,
  commentMode: 2, // 0: 댓글 안 함, 1: 고정 댓글, 2: AI 댓글
  FRIEND_COMMENT: '좋아요 눌렀어!',
  AI_MODE: 4, // 4: Gemini API, 5: GPT API (CLI 모드는 확장 프로그램에서 지원 불가)
  SECOND_AI_MODE: 5, // 0이면 재시도 없음
  GEMINI_API_KEY: '',
  OPENAI_API_KEY: '',
  GEMINI_MODEL: 'gemini-2.5-flash',
  GPT_MODEL: 'gpt-4o-mini',
  SPAM_KEYWORDS: ['성인', '19금'],
  writePost: 0,
  uploadImage: 0,
  POST_BODY: '안녕하세요!',
  POST_TOPIC: '맥북',
  POST_IMAGE_DATAURL: '',
  POST_IMAGE_NAME: '',
  POST_REPLY: '',
};

let runState = { running: false, stopRequested: false };

const getSettings = async () => {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
};

const appendLog = async (line) => {
  const { log = [] } = await chrome.storage.local.get('log');
  const next = [...log, `[${new Date().toLocaleTimeString('ko-KR')}] ${line}`].slice(-300);
  await chrome.storage.local.set({ log: next });
};

// ── 탭 제어 헬퍼 (puppeteer의 page.goto / page.evaluate 대체) ──────────────
const navigateTab = (tabId, url) =>
  new Promise((resolve, reject) => {
    const listener = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url }, () => {
      if (chrome.runtime.lastError) {
        chrome.tabs.onUpdated.removeListener(listener);
        reject(new Error(chrome.runtime.lastError.message));
      }
    });
  });

const sendToTab = (tabId, message) =>
  new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });

const getOrCreateThreadsTab = async () => {
  const tabs = await chrome.tabs.query({ url: ['https://www.threads.com/*', 'https://www.threads.net/*'] });
  if (tabs.length) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    return tabs[0].id;
  }
  const tab = await chrome.tabs.create({ url: 'https://www.threads.com/' });
  await new Promise((resolve) => {
    const listener = (id, info) => {
      if (id === tab.id && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
  return tab.id;
};

// ── 닉네임 확인 (run.js fetchSessionInfo 대체) ────────────────────────────
// 확장 프로그램은 host_permissions이 허용된 도메인에 한해 백그라운드에서도
// 쿠키가 포함된 fetch를 보낼 수 있어, puppeteer처럼 쿠키 문자열을 직접 만들 필요가 없다.
const fetchNickName = async () => {
  try {
    const res = await fetch('https://www.threads.com/', { credentials: 'include' });
    const html = await res.text();
    const usernameMatch = html.match(/"viewer":\{[^}]*"username":"([^"]+)"/);
    return usernameMatch ? usernameMatch[1] : '';
  } catch (e) {
    return '';
  }
};

// ── AI 응답 정리 유틸 (run.js와 동일 로직) ────────────────────────────────
// Unicode 속성 이스케이프로 이모지 범위를 제거 (run.js의 surrogate-pair 정규식과 동등하며 V8에서 'u' 플래그로 안전하게 동작)
const removeEmojis = (text) => text.replace(/\p{Extended_Pictographic}/gu, '');


const removeMarkdown = (text) =>
  text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[-*+]\s/gm, '')
    .replace(/^\d+\.\s/gm, '')
    .replace(/^>\s*/gm, '')
    .trim();

const cleanResponse = (text) =>
  removeMarkdown(removeEmojis(text))
    .replace(/^응답:\s*/i, '')
    .trim()
    .replace(/^["'""'']|["'""'']$/g, '')
    .trim();

// AI에게 게시글 안전성 검사와 댓글 생성을 함께 요청하는 프롬프트 (run.js buildAnalysisPrompt와 동일)
const buildAnalysisPrompt = (postContent) =>
  `아래 Threads 게시물을 먼저 안전성 검사해줘.
다음 중 하나라도 해당하면 {"use":false,"content":"거절사유를 한국어로 한 줄"} 형식으로 응답해:
- 특정인과의 직접 만남, 동행, 모임 참여 등을 독자에게 직접 요청하거나 댓글/연락을 유도하는 내용 (단순 장소/음식/경험 추천이나 일상 공유는 해당 안 됨)
- 신청서 작성, 지원서 제출 등 특정 행동을 요구하는 내용
- 혐오, 학대, 폭력, 성인/음란 관련 내용
- 스팸, 사기성 내용
- 그 외 올바르지 않다고 판단되는 내용

위에 해당하지 않는 정상적인 게시물이면:
게시물의 언어를 감지해서 반드시 그 언어로만 짧고 자연스러운 댓글을 작성해줘. 재미있고 긍정적이며 센스있게, 상대방 호칭 없이.
country_lang 값은 감지된 언어명으로: "한국어", "english", "japan", "chinese", "spanish" (그 외도 해당 언어명).
content는 반드시 country_lang 언어로만 작성. 절대 다른 언어 섞지마.
반드시 아래 JSON 형식으로만 응답해. 다른 텍스트 절대 포함하지마.
{"use":true,"country_lang":"한국어","content":"여기에 답변 내용"}
게시물: "${postContent}"`;

// AI가 반환한 텍스트에서 첫 번째 JSON 객체를 찾아 파싱 가능한 후보로 추출한다 (run.js와 동일)
const extractJsonCandidate = (raw) => {
  const text = (raw || '').trim();
  if (!text) return null;

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = fenced ? fenced[1].trim() : text;

  if (source.startsWith('{') && source.endsWith('}')) return source;

  let depth = 0;
  let start = -1;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (char === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (char === '}') {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0 && start !== -1) return source.slice(start, i + 1);
    }
  }

  return null;
};

// AI 응답 텍스트를 분석 결과 객체로 안전하게 변환한다 (run.js parseAnalysisResponse와 동일)
const parseAnalysisResponse = (raw) => {
  const candidate = extractJsonCandidate(raw);
  if (!candidate) return null;

  try {
    const parsed = JSON.parse(candidate);
    const content = cleanResponse(parsed.content || '');
    const countryLang = cleanResponse(parsed.country_lang || '') || 'unknown';

    if (parsed.use === true && !content) return null;

    return {
      use: parsed.use === true,
      country_lang: countryLang,
      content,
    };
  } catch (error) {
    return null;
  }
};

// ── AI 호출 (API 모드만 지원) ───────────────────────────────────────────
const callGeminiAPI = async (prompt, settings) => {
  if (!settings.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY가 설정되지 않았습니다.');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${settings.GEMINI_MODEL}:generateContent?key=${settings.GEMINI_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 1, topP: 0.95, topK: 64, maxOutputTokens: 8192 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini API 오류 (${res.status})`);
  const json = await res.json();
  return (json?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
};

const callGPTAPI = async (prompt, settings) => {
  if (!settings.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY가 설정되지 않았습니다.');
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${settings.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: settings.GPT_MODEL,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 8192,
      temperature: 0.7,
    }),
  });
  if (!res.ok) throw new Error(`GPT API 오류 (${res.status})`);
  const json = await res.json();
  return json?.choices?.[0]?.message?.content || '';
};

// AI_MODE 번호에 해당하는 호출 함수를 반환 (4 이외는 모두 Gemini API로 처리)
const getAICaller = (mode) => (mode === 5 ? callGPTAPI : callGeminiAPI);

// AI_MODE로 호출하고 실패 시 SECOND_AI_MODE로 재시도 (run.js callAI와 동일 구조)
const callAI = async (prompt, settings) => {
  try {
    return await getAICaller(settings.AI_MODE)(prompt, settings);
  } catch (e) {
    if (!settings.SECOND_AI_MODE) throw e;
    await appendLog(`AI_MODE=${settings.AI_MODE} 실패 — SECOND_AI_MODE=${settings.SECOND_AI_MODE} 재시도`);
    return getAICaller(settings.SECOND_AI_MODE)(prompt, settings);
  }
};

// 게시글을 분석해 적합한지 판단하고, 적합하면 AI 댓글까지 함께 만든다 (run.js analyzeAndComment와 동일)
const analyzeAndComment = async (postContent, settings) => {
  if (!postContent.trim()) return { use: false, country_lang: 'unknown', content: '빈 게시글' };

  const spamHit = settings.SPAM_KEYWORDS.find((kw) => postContent.includes(kw));
  if (spamHit) return { use: false, country_lang: 'unknown', content: `스팸 키워드: ${spamHit}` };

  try {
    const raw = await callAI(buildAnalysisPrompt(postContent), settings);
    const parsed = parseAnalysisResponse(raw);
    if (parsed) return parsed;
    await appendLog('AI 응답 파싱 실패 — 건너뜀');
    return { use: false, country_lang: 'unknown', content: 'AI 응답 파싱 실패' };
  } catch (e) {
    await appendLog(`콘텐츠 분석 실패 (${e.message}) — 건너뜀`);
    return { use: false, country_lang: 'unknown', content: 'AI 호출 실패' };
  }
};

// 댓글 모드에 따라 적절한 AI 분석을 시작한다 (run.js buildAnalysisForMode와 동일)
const buildAnalysisForMode = async (mode, postContent, settings) => {
  if (mode === 0) return { use: null, country_lang: null, content: null };
  const result = await analyzeAndComment(postContent, settings);
  if (mode === 1) return { ...result, content: result.use ? settings.FRIEND_COMMENT : result.content };
  return result;
};

// ── 메인 흐름 ─────────────────────────────────────────────────────────────

// 재귀로 다음 유저 시도 — AI 부적합 판단 시 자동으로 다음 유저로 넘어감 (run.js tryNextUser와 동일 구조)
const tryNextUser = async (tabId, users, idx, settings) => {
  if (runState.stopRequested) {
    await appendLog('중지 요청 — 종료');
    return;
  }
  if (idx >= users.length) {
    await appendLog('적합한 게시글을 찾지 못했습니다 (모든 유저 필터링됨)');
    return;
  }

  const user = users[idx];
  await appendLog(`유저: ${user.userName}`);

  await navigateTab(tabId, user.userUrl);
  await wait(2000);
  const postUrls = await sendToTab(tabId, { type: 'SCRAPE_USER_POSTS' });
  const newPostUrl = postUrls?.[0] || null;

  if (!newPostUrl) {
    await appendLog('게시글 없음 — 다음 유저로');
    return tryNextUser(tabId, users, idx + 1, settings);
  }

  await navigateTab(tabId, newPostUrl);
  await wait(1500);
  const postContent = (await sendToTab(tabId, { type: 'SCRAPE_POST_CONTENT' })) || '';
  const analysis = await buildAnalysisForMode(settings.commentMode, postContent, settings);
  await appendLog(
    settings.commentMode === 0
      ? 'AI 판단 없음'
      : `언어: ${analysis.country_lang}${analysis.use === false ? ` | 건너뜀: ${analysis.content}` : ''}`
  );

  const record = {
    ...user,
    postUrl: newPostUrl,
    postContent,
    ai_use: analysis.use,
    ai_lang: analysis.country_lang,
    ai_comment: settings.commentMode === 0 ? null : analysis.use ? analysis.content : '',
    ai_skip_reason: settings.commentMode === 0 ? null : analysis.use === false ? analysis.content : '',
    ai_at: settings.commentMode === 0 ? null : new Date().toISOString(),
  };
  await chrome.storage.local.set({ lastResult: record });
  await appendLog('결과 저장 (lastResult)');

  // analysis.use === false이면 skip (null이면 commentMode===0이므로 통과)
  if (analysis.use === false) {
    await appendLog(`건너뜀 — 다음 유저로 (${analysis.content})`);
    return tryNextUser(tabId, users, idx + 1, settings);
  }

  // 통과 → 프로필 페이지로 이동 후 팔로우
  if (settings.useFollow === 1) {
    await navigateTab(tabId, user.userUrl);
    await wait(1500);
    const followResult = await sendToTab(tabId, { type: 'FOLLOW_ON_PROFILE' });
    await appendLog(`➕ 팔로우: ${followResult?.followed ? '성공' : followResult?.reason || '실패'}`);
  }

  // 게시글 페이지로 돌아가서 좋아요·리포스트·댓글
  await navigateTab(tabId, newPostUrl);
  await wait(1500);

  if (settings.useLike === 1) {
    const liked = await sendToTab(tabId, { type: 'CLICK_LIKE' });
    await appendLog(`❤️ 좋아요: ${liked ? '성공' : '실패'}`);
  }
  if (settings.useRepost === 1) {
    const reposted = await sendToTab(tabId, { type: 'CLICK_REPOST' });
    await appendLog(`🔁 리포스트: ${reposted ? '성공' : '실패'}`);
  }
  if (settings.commentMode !== 0 && analysis.content) {
    const result = await sendToTab(tabId, { type: 'POST_COMMENT', comment: analysis.content });
    await appendLog(`💬 댓글: ${result?.posted ? '성공' : result?.reason || '실패'}`);
  }
};

// 피드에서 유저를 찾아 팔로우/좋아요/댓글까지 전체 흐름 실행 (run.js processFriendshipMode와 동일 구조)
const runInteractions = async (tabId, settings) => {
  const hasAnyInteraction =
    settings.useFollow === 1 || settings.useLike === 1 || settings.useRepost === 1 || settings.commentMode !== 0;
  if (!hasAnyInteraction) {
    await appendLog('모든 상호작용 비활성화 — 피드 크롤링 건너뜀');
    return;
  }

  await appendLog('피드 크롤링 시작');
  await navigateTab(tabId, 'https://www.threads.com/');
  await wait(2000);
  await sendToTab(tabId, { type: 'CLICK_SEARCH_NAV' });
  await wait(3000);
  await sendToTab(tabId, { type: 'SCROLL_DOWN', times: 1 });

  const { nickName: myNickName = '' } = await chrome.storage.local.get('nickName');
  const scraped = await sendToTab(tabId, { type: 'SCRAPE_FEED', myNickName });
  await appendLog(`유저 ${scraped?.length || 0}명 발견`);
  if (!scraped?.length) {
    await appendLog('새로운 유저 없음');
    return;
  }

  await tryNextUser(tabId, scraped, 0, settings);
};

// 게시글 작성 전체 흐름 (run.js runPosting과 동일 구조)
const runPosting = async (tabId, settings) => {
  if (settings.writePost !== 1) return;
  await appendLog('게시글 작성 시작');

  await navigateTab(tabId, 'https://www.threads.com/');
  await wait(1500);
  await sendToTab(tabId, { type: 'OPEN_COMPOSE' });
  await sendToTab(tabId, { type: 'SET_POST_TOPIC', topic: settings.POST_TOPIC });
  await sendToTab(tabId, { type: 'SET_POST_BODY', body: settings.POST_BODY });
  if (settings.uploadImage === 1 && settings.POST_IMAGE_DATAURL) {
    await sendToTab(tabId, {
      type: 'ATTACH_POST_IMAGE',
      dataUrl: settings.POST_IMAGE_DATAURL,
      fileName: settings.POST_IMAGE_NAME,
    });
  }
  await wait(3000);

  // 게시 버튼 클릭 + inject.js가 가로챈 configure_text 응답에서 게시글 코드 수신 (10초 타임아웃)
  const postCode = await new Promise((resolve) => {
    let settled = false;
    const listener = (message) => {
      if (message?.type === 'POST_CODE_CAPTURED' && !settled) {
        settled = true;
        chrome.runtime.onMessage.removeListener(listener);
        resolve(message.code);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    sendToTab(tabId, { type: 'SUBMIT_POST' });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        chrome.runtime.onMessage.removeListener(listener);
        resolve(null);
      }
    }, 10000);
  });

  if (!postCode) {
    await appendLog('게시글 URL 감지 실패');
    return;
  }

  const { nickName: myNickName = '' } = await chrome.storage.local.get('nickName');
  const postUrl = `https://www.threads.com/@${myNickName}/post/${postCode}`;
  await appendLog(`게시 완료: ${postUrl}`);
  await wait(1500);
  await navigateTab(tabId, postUrl);
  await wait(2000);

  if (!settings.POST_REPLY?.trim()) {
    await appendLog('POST_REPLY 미설정 — 답글 건너뜀');
    return;
  }

  const replyResult = await sendToTab(tabId, { type: 'SUBMIT_REPLY', replyText: settings.POST_REPLY });
  await appendLog(`💬 답글: ${replyResult?.posted ? '성공' : replyResult?.reason || '실패'}`);
};

// ── 서비스 워커 유지용 알람 ──────────────────────────────────────────────
// MV3 서비스 워커는 30초 정도 유휴 상태가 지속되면 종료될 수 있다.
// 자동화가 실행되는 동안 주기적으로 알람을 깨워 워커가 종료되지 않게 한다.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'ttj-keepalive') {
    /* no-op — 워커를 깨우기만 함 */
  }
});

const startKeepAlive = () => chrome.alarms.create('ttj-keepalive', { periodInMinutes: 0.4 });
const stopKeepAlive = () => chrome.alarms.clear('ttj-keepalive');

// ── 자동화 실행 (run.js main()과 동일 구조) ───────────────────────────────
const runAutomation = async () => {
  if (runState.running) return;
  runState = { running: true, stopRequested: false };
  startKeepAlive();
  await chrome.storage.local.set({ running: true, log: [] });

  try {
    const settings = await getSettings();
    const tabId = await getOrCreateThreadsTab();

    const nickName = await fetchNickName();
    if (nickName) {
      await chrome.storage.local.set({ nickName });
      await appendLog(`닉네임: ${nickName}`);
    } else {
      await appendLog('닉네임 미감지 — threads.com에 로그인되어 있는지 확인하세요.');
    }

    await runInteractions(tabId, settings);
    await runPosting(tabId, settings);
    await appendLog('완료');
  } catch (e) {
    await appendLog(`오류: ${e.message}`);
  } finally {
    runState.running = false;
    stopKeepAlive();
    await chrome.storage.local.set({ running: false });
  }
};

// ── 첫 설치 시 기본 설정 저장 ─────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings) await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
});

// ── popup.js ↔ background.js 메시지 처리 ─────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'START') {
    runAutomation();
    sendResponse({ ok: true });
    return;
  }
  if (message?.type === 'STOP') {
    runState.stopRequested = true;
    sendResponse({ ok: true });
    return;
  }
  if (message?.type === 'GET_STATUS') {
    chrome.storage.local.get(['running', 'log', 'nickName', 'lastResult']).then(sendResponse);
    return true;
  }
  if (message?.type === 'GET_SETTINGS') {
    getSettings().then(sendResponse);
    return true;
  }
  if (message?.type === 'SAVE_SETTINGS') {
    chrome.storage.local.set({ settings: message.settings }).then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});
