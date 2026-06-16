// content.js — Threads 페이지(ISOLATED 월드)에서 DOM을 직접 조작하는 실행기.
// run.js가 puppeteer의 page.evaluate(...) 안에서 하던 일을 그대로 옮겨왔다 (선택자 동일).
// background.js가 chrome.tabs.sendMessage로 보낸 명령(type)을 받아 실행하고 결과를 돌려준다.

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomDelay = (min, max) => delay(Math.random() * (max - min) + min);

// 게시 버튼 탐색 — 클래스 'x15zctf7'를 가진 부모 컨테이너 내부의 '게시' 버튼 (run.js findPostButtonInPage 동일)
const findPostButton = () =>
  Array.from(document.querySelectorAll('[role="button"]')).find(
    (b) => b.textContent.trim() === '게시' && b.parentElement?.parentElement?.className?.includes('x15zctf7')
  );

// 홈 화면의 "검색" 탭 클릭 (run.js: page.click('a[href="/search"]'))
const clickSearchNav = () => {
  const el = document.querySelector('a[href="/search"]');
  if (!el) return false;
  el.click();
  return true;
};

// run.js scrollDown() 동일 로직
const scrollDownOnce = async (times = 1) => {
  for (let i = 0; i < times; i += 1) {
    window.scrollBy(0, window.innerHeight);
    await delay(2000);
  }
  return true;
};

// 탐색 피드에서 아직 팔로우하지 않은 유저 목록을 수집한다 (run.js scrapeThreadsFeed 동일 로직)
const scrapeFeed = (myNickName) => {
  const cards = Array.from(document.querySelectorAll('div[data-pressable-container="true"]'));

  // 팔로우 버튼에서 출발해 조상 8단계 내에서 유저 링크를 찾는다
  const findUserForButton = (btn) => {
    let el = btn.parentElement;
    for (let i = 0; i < 8; i += 1) {
      if (!el) return null;
      const link = Array.from(el.querySelectorAll('a[href^="/@"]')).find(
        (a) => !a.getAttribute('href').includes('/post/')
      );
      if (link) return link.getAttribute('href').replace(/^\/@/, '');
      el = el.parentElement;
    }
    return null;
  };

  return cards.reduce((results, card) => {
    const followBtns = Array.from(card.querySelectorAll('[role="button"], button')).filter((b) =>
      ['팔로우', '팔로잉'].includes(b.textContent.trim())
    );

    return followBtns.reduce((acc, btn) => {
      if (btn.textContent.trim() === '팔로잉') return acc;

      const userName = findUserForButton(btn);
      if (!userName) return acc;
      if (myNickName && userName === myNickName) return acc;
      if (acc.some((r) => r.userName === userName)) return acc;

      return [...acc, { userName, userUrl: `${location.origin}/@${userName}` }];
    }, results);
  }, []);
};

// 유저 프로필 페이지에서 최신 게시글 URL 목록 수집 (run.js scrapeUserPosts 동일 로직 — goto는 background가 담당)
const scrapeUserPosts = () =>
  [
    ...new Set(
      Array.from(document.querySelectorAll('a[href]'))
        .map((a) => a.getAttribute('href'))
        .filter((href) => href && href.includes('/post/') && !href.includes('/media'))
    ),
  ].map((href) => `${location.origin}${href}`);

// 게시글 본문 텍스트 수집 (run.js scrapePostContentInPlace 동일 로직)
const scrapePostContent = () => {
  const container = document.querySelector('div[class*="x1a6qonq"]');
  if (!container) return '';
  const spans = Array.from(container.querySelectorAll('span[dir="auto"] > span'));
  return spans
    .map((el) => el.innerText.trim())
    .filter((t) => t)
    .join('\n');
};

// 현재 유저 프로필 페이지에서 팔로우 버튼 클릭 (run.js followOnProfile 동일 로직)
const followOnProfile = async () => {
  const alreadyFollowing = Array.from(document.querySelectorAll('[role="button"]')).some((b) =>
    ['팔로잉', '팔로잉 중', 'Following'].includes(b.textContent.trim())
  );
  if (alreadyFollowing) return { followed: false, reason: '이미 팔로우 중 — 건너뜀' };

  const followBtn = Array.from(document.querySelectorAll('[role="button"]')).find(
    (b) => b.textContent.trim() === '팔로우'
  );
  if (!followBtn) return { followed: false, reason: '버튼 없음' };
  followBtn.click();
  await delay(1500);

  const mutualBtn = Array.from(document.querySelectorAll('[role="button"]')).find(
    (b) => b.textContent.trim() === '맞팔로우'
  );
  if (mutualBtn) {
    mutualBtn.click();
    await delay(1000);
    return { followed: true, mutual: true };
  }
  return { followed: true, mutual: false };
};

// 좋아요 클릭 (run.js clickLike 동일 로직)
const clickLike = async () => {
  const el =
    document.querySelector('svg[aria-label="좋아요"]')?.closest('[role="button"]') ||
    document.querySelector('svg[aria-label="좋아요"]')?.closest('div');
  if (!el) {
    await delay(1000);
    return false;
  }
  el.click();
  await delay(1000);
  return true;
};

// 리포스트 클릭 (run.js clickRepost 동일 로직)
const clickRepost = async () => {
  const el = document.querySelector('[aria-haspopup="dialog"][role="button"]');
  if (!el) {
    await delay(1000);
    return false;
  }
  el.click();
  await delay(800);

  const menuBtn = Array.from(document.querySelectorAll('[role="menuitem"]')).find((m) =>
    m.textContent.includes('리포스트')
  );
  if (!menuBtn) {
    await delay(1000);
    return false;
  }
  menuBtn.click();
  await delay(1000);
  return true;
};

// 댓글 게시 (run.js postComment 동일 로직 — keyboard.type 대신 execCommand insertText 사용)
const postComment = async (comment) => {
  const replyBtn =
    document.querySelector('svg[aria-label="답글"]')?.closest('[role="button"]') ||
    document.querySelector('svg[aria-label="답글"]')?.closest('div');
  if (replyBtn) replyBtn.click();
  await delay(1500);

  const input = document.querySelector('div[contenteditable="true"]');
  if (!input) return { posted: false, reason: '입력창 없음' };

  input.focus();
  await delay(300);
  document.execCommand('insertText', false, comment);
  await delay(500);
  await randomDelay(3000, 5000);

  const postBtn = Array.from(document.querySelectorAll('[role="button"]')).find(
    (b) => b.textContent.trim() === '게시'
  );
  if (!postBtn) return { posted: false, reason: '게시 버튼 없음' };
  postBtn.click();
  await delay(1500);
  return { posted: true };
};

// "만들기" 버튼 클릭 + 글쓰기 모달 대기 (run.js openComposeModal 동일 로직)
const openCompose = async () => {
  const el = document.querySelector('svg[aria-label="만들기"]')?.closest('[role="button"]');
  if (!el) return false;
  el.click();

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (document.querySelector('div[contenteditable="true"][data-lexical-editor="true"]')) break;
    await delay(200);
  }
  await delay(500);
  return true;
};

// 주제 추가 (run.js setPostTopic 동일 로직)
const setPostTopic = async (topic) => {
  const topicInput = document.querySelector('input[placeholder="주제 추가"]');
  if (!topicInput) {
    await delay(300);
    return false;
  }
  topicInput.focus();
  await delay(300);
  document.execCommand('insertText', false, topic);

  const deadline = Date.now() + 5000;
  let firstOption = null;
  while (Date.now() < deadline) {
    firstOption = document.querySelector('li[role="option"] div[role="none"]');
    if (firstOption) break;
    await delay(200);
  }
  if (firstOption) firstOption.click();
  await delay(300);
  return !!firstOption;
};

// URL이 포함된 본문/답글 입력 시 OG 카드가 뜨는지 대기 (run.js waitForSelector 부분 대체)
const waitForOgCard = async (timeout = 10000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (document.querySelector('a[rel="nofollow noreferrer"] img')) return true;
    await delay(200);
  }
  return false;
};

// 본문 입력 (run.js setPostBody 동일 로직)
const setPostBody = async (body) => {
  const editor = document.querySelector('div[contenteditable="true"][data-lexical-editor="true"]');
  if (!editor) return false;
  editor.focus();
  document.execCommand('insertText', false, body);
  if (/https?:\/\//.test(body)) await waitForOgCard();
  return true;
};

// data URL(base64) 이미지를 파일 input에 주입한다 (puppeteer의 fileInput.uploadFile 대체)
const attachPostImage = async (dataUrl, fileName) => {
  const fileInput = document.querySelector('input[type="file"][accept*="image"]');
  if (!fileInput || !dataUrl) return false;
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const file = new File([blob], fileName || 'image.jpg', { type: blob.type || 'image/jpeg' });
  const dt = new DataTransfer();
  dt.items.add(file);
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
};

// 게시 버튼 클릭 — 응답 가로채기는 inject.js(MAIN 월드)가 담당, 여기선 클릭만 수행
const clickSubmitPost = () => {
  const btn = findPostButton();
  if (!btn) return false;
  btn.click();
  return true;
};

// 답글 게시 (run.js submitReply 동일 로직)
const submitReply = async (replyText) => {
  const replyBtn = document.querySelector('svg[aria-label="답글"]')?.closest('[role="button"]');
  if (!replyBtn) return { posted: false, reason: '버튼 없음' };
  replyBtn.click();
  await delay(1500);

  const input = document.querySelector('div[contenteditable="true"][data-lexical-editor="true"]');
  if (!input) return { posted: false, reason: '입력창 없음' };
  input.focus();
  document.execCommand('insertText', false, replyText);

  if (/https?:\/\//.test(replyText)) await waitForOgCard();
  await delay(500);
  await randomDelay(3000, 5000);

  const btn = findPostButton();
  if (!btn) return { posted: false, reason: '게시 버튼 없음' };
  btn.click();
  await randomDelay(3000, 5000);
  return { posted: true };
};

// inject.js(MAIN 월드)가 잡아낸 게시글 코드 캡처 이벤트를 background로 중계한다
window.addEventListener('__ttj_post_code__', (e) => {
  chrome.runtime.sendMessage({ type: 'POST_CODE_CAPTURED', code: e.detail });
});

// ── background.js 명령 처리 디스패치 테이블 ──────────────────────────
const handlers = {
  CLICK_SEARCH_NAV: () => clickSearchNav(),
  SCROLL_DOWN: ({ times }) => scrollDownOnce(times),
  SCRAPE_FEED: ({ myNickName }) => scrapeFeed(myNickName),
  SCRAPE_USER_POSTS: () => scrapeUserPosts(),
  SCRAPE_POST_CONTENT: () => scrapePostContent(),
  FOLLOW_ON_PROFILE: () => followOnProfile(),
  CLICK_LIKE: () => clickLike(),
  CLICK_REPOST: () => clickRepost(),
  POST_COMMENT: ({ comment }) => postComment(comment),
  OPEN_COMPOSE: () => openCompose(),
  SET_POST_TOPIC: ({ topic }) => setPostTopic(topic),
  SET_POST_BODY: ({ body }) => setPostBody(body),
  ATTACH_POST_IMAGE: ({ dataUrl, fileName }) => attachPostImage(dataUrl, fileName),
  SUBMIT_POST: () => clickSubmitPost(),
  SUBMIT_REPLY: ({ replyText }) => submitReply(replyText),
  PING: () => true,
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message?.type];
  if (!handler) return false;
  Promise.resolve(handler(message))
    .then(sendResponse)
    .catch((err) => sendResponse({ error: err.message }));
  return true; // 비동기 응답을 사용함을 명시
});
