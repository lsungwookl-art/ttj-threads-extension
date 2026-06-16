// inject.js — 페이지의 MAIN 월드(실제 페이지 컨텍스트)에서 실행된다.
// content.js(ISOLATED 월드)는 페이지의 진짜 window.fetch에 접근할 수 없으므로,
// run.js의 page.on('response', ...) (게시글 코드 가로채기)를 대체하려면
// 페이지 컨텍스트에서 직접 fetch를 패치해야 한다.
(() => {
  if (window.__ttjFetchPatched) return;
  window.__ttjFetchPatched = true;

  const originalFetch = window.fetch;
  window.fetch = async function patchedFetch(...args) {
    const response = await originalFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      if (url.includes('/api/v1/media/configure_text')) {
        response
          .clone()
          .json()
          .then((json) => {
            const code = json?.media?.code;
            if (code) window.dispatchEvent(new CustomEvent('__ttj_post_code__', { detail: code }));
          })
          .catch(() => {});
      }
    } catch (e) {
      /* noop */
    }
    return response;
  };
})();
