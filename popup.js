// popup.js — 설정 폼을 background.js의 chrome.storage.local 값과 동기화하고
// 시작/중지 버튼으로 자동화를 제어한다. run.js의 설정 변수들이 그대로 폼 항목에 대응한다.

const els = {
  useFollow: document.getElementById('useFollow'),
  useLike: document.getElementById('useLike'),
  useRepost: document.getElementById('useRepost'),
  commentMode: document.getElementById('commentMode'),
  FRIEND_COMMENT: document.getElementById('FRIEND_COMMENT'),
  AI_MODE: document.getElementById('AI_MODE'),
  SECOND_AI_MODE: document.getElementById('SECOND_AI_MODE'),
  GEMINI_API_KEY: document.getElementById('GEMINI_API_KEY'),
  GEMINI_MODEL: document.getElementById('GEMINI_MODEL'),
  OPENAI_API_KEY: document.getElementById('OPENAI_API_KEY'),
  GPT_MODEL: document.getElementById('GPT_MODEL'),
  SPAM_KEYWORDS: document.getElementById('SPAM_KEYWORDS'),
  writePost: document.getElementById('writePost'),
  uploadImage: document.getElementById('uploadImage'),
  POST_BODY: document.getElementById('POST_BODY'),
  POST_TOPIC: document.getElementById('POST_TOPIC'),
  POST_IMAGE_FILE: document.getElementById('POST_IMAGE_FILE'),
  imageFileName: document.getElementById('imageFileName'),
  POST_REPLY: document.getElementById('POST_REPLY'),
  statusBadge: document.getElementById('statusBadge'),
  nickName: document.getElementById('nickName'),
  startBtn: document.getElementById('startBtn'),
  stopBtn: document.getElementById('stopBtn'),
  saveBtn: document.getElementById('saveBtn'),
  logBox: document.getElementById('logBox'),
  resultBox: document.getElementById('resultBox'),
};

// 현재 폼 안에만 보관 (저장 버튼을 눌러야 settings.POST_IMAGE_DATAURL/NAME에 반영)
let pendingImage = { dataUrl: '', name: '' };

const sendMessage = (message) =>
  new Promise((resolve) => chrome.runtime.sendMessage(message, resolve));

const fillForm = (settings) => {
  els.useFollow.checked = settings.useFollow === 1;
  els.useLike.checked = settings.useLike === 1;
  els.useRepost.checked = settings.useRepost === 1;
  els.commentMode.value = String(settings.commentMode);
  els.FRIEND_COMMENT.value = settings.FRIEND_COMMENT;
  els.AI_MODE.value = String(settings.AI_MODE);
  els.SECOND_AI_MODE.value = String(settings.SECOND_AI_MODE);
  els.GEMINI_API_KEY.value = settings.GEMINI_API_KEY;
  els.GEMINI_MODEL.value = settings.GEMINI_MODEL;
  els.OPENAI_API_KEY.value = settings.OPENAI_API_KEY;
  els.GPT_MODEL.value = settings.GPT_MODEL;
  els.SPAM_KEYWORDS.value = (settings.SPAM_KEYWORDS || []).join(',');
  els.writePost.checked = settings.writePost === 1;
  els.uploadImage.checked = settings.uploadImage === 1;
  els.POST_BODY.value = settings.POST_BODY;
  els.POST_TOPIC.value = settings.POST_TOPIC;
  els.POST_REPLY.value = settings.POST_REPLY;
  els.imageFileName.textContent = settings.POST_IMAGE_NAME ? `현재: ${settings.POST_IMAGE_NAME}` : '';
  pendingImage = { dataUrl: settings.POST_IMAGE_DATAURL || '', name: settings.POST_IMAGE_NAME || '' };
};

const readForm = () => ({
  useFollow: els.useFollow.checked ? 1 : 0,
  useLike: els.useLike.checked ? 1 : 0,
  useRepost: els.useRepost.checked ? 1 : 0,
  commentMode: Number(els.commentMode.value),
  FRIEND_COMMENT: els.FRIEND_COMMENT.value,
  AI_MODE: Number(els.AI_MODE.value),
  SECOND_AI_MODE: Number(els.SECOND_AI_MODE.value),
  GEMINI_API_KEY: els.GEMINI_API_KEY.value.trim(),
  GEMINI_MODEL: els.GEMINI_MODEL.value.trim() || 'gemini-2.5-flash',
  OPENAI_API_KEY: els.OPENAI_API_KEY.value.trim(),
  GPT_MODEL: els.GPT_MODEL.value.trim() || 'gpt-4o-mini',
  SPAM_KEYWORDS: els.SPAM_KEYWORDS.value.split(',').map((s) => s.trim()).filter(Boolean),
  writePost: els.writePost.checked ? 1 : 0,
  uploadImage: els.uploadImage.checked ? 1 : 0,
  POST_BODY: els.POST_BODY.value,
  POST_TOPIC: els.POST_TOPIC.value,
  POST_IMAGE_DATAURL: pendingImage.dataUrl,
  POST_IMAGE_NAME: pendingImage.name,
  POST_REPLY: els.POST_REPLY.value,
});

const renderStatus = ({ running, nickName, log = [], lastResult }) => {
  els.statusBadge.textContent = running ? '실행중' : '대기중';
  els.statusBadge.className = `badge ${running ? 'running' : 'idle'}`;
  els.nickName.textContent = nickName ? `@${nickName}` : '';
  els.logBox.textContent = log.join('\n');
  els.logBox.scrollTop = els.logBox.scrollHeight;
  els.resultBox.textContent = lastResult ? JSON.stringify(lastResult, null, 2) : '(없음)';
};

const refreshStatus = async () => {
  const status = await sendMessage({ type: 'GET_STATUS' });
  if (status) renderStatus(status);
};

// 초기 로드
(async () => {
  const settings = await sendMessage({ type: 'GET_SETTINGS' });
  fillForm(settings);
  await refreshStatus();
})();

// storage 변경 시 로그/상태 자동 갱신 (background.js의 appendLog 반영)
chrome.storage.onChanged.addListener((changes) => {
  if (changes.log || changes.running || changes.nickName || changes.lastResult) refreshStatus();
});

els.startBtn.addEventListener('click', async () => {
  await sendMessage({ type: 'SAVE_SETTINGS', settings: readForm() });
  await sendMessage({ type: 'START' });
  await refreshStatus();
});

els.stopBtn.addEventListener('click', async () => {
  await sendMessage({ type: 'STOP' });
});

els.saveBtn.addEventListener('click', async () => {
  await sendMessage({ type: 'SAVE_SETTINGS', settings: readForm() });
  els.saveBtn.textContent = '저장됨!';
  setTimeout(() => { els.saveBtn.textContent = '설정 저장'; }, 1200);
});

els.POST_IMAGE_FILE.addEventListener('change', () => {
  const file = els.POST_IMAGE_FILE.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    pendingImage = { dataUrl: reader.result, name: file.name };
    els.imageFileName.textContent = `선택됨: ${file.name} (저장 버튼을 눌러야 반영됩니다)`;
  };
  reader.readAsDataURL(file);
});
