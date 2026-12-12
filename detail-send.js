(() => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '传到 TikTok';
  button.title = 'FreshDouyin ' + chrome.runtime.getManifest().version + ' · 自动获取最高画质';
  const panel = document.createElement('aside');
  panel.style.cssText = 'position:fixed;right:24px;bottom:24px;z-index:2147483640;max-width:320px;text-align:right;font:14px/1.5 system-ui';
  button.style.cssText = 'background:#212127;color:white;border:1px solid #ffffff50;border-radius:8px;padding:7px 14px;cursor:pointer;font:inherit';
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  status.style.cssText = 'background:#212127;color:white;border-radius:5px;margin-bottom:4px';
  panel.append(status, button);
  document.body.append(panel);

  let currentId;
  function updateVisibility() {
    const next = location.pathname.match(/^\/video\/(\d+)\/?$/)?.[1];
    if (currentId !== next) status.textContent = '';
    currentId = next;
    panel.hidden = !currentId;
  }
  updateVisibility();
  window.navigation?.addEventListener('currententrychange', updateVisibility);
  button.addEventListener('click', async event => {
    if (!event.isTrusted || button.disabled) return;
    const vid = getMatchVideoId({ url: location.href });
    if (!vid || !document.querySelector(`[data-e2e="player-container"].video_${vid} video, [data-e2e="feed-active-video"][data-e2e-vid="${vid}"] video`)) {
      status.textContent = '请等当前作品加载后再点一次';
      return;
    }
    button.disabled = true;
    status.textContent = '正在准备当前视频…';
    try {
      const descriptionText = getVideoDescription().text || document.title.replace(/\s*[-–|]\s*抖音\s*$/, '').trim();
      const result = await chrome.runtime.sendMessage({ type: 'SEND_DETAIL_TO_TIKTOK', item: { vid, descriptionText } });
      if (!result?.ok) throw new Error(result?.error || '扩展未响应');
      if (vid === currentId) status.textContent = `Chrome 已接收 ${result.width}×${result.height} 视频，请在 TikTok Studio 调整封面`;
    } catch (error) {
      if (vid === currentId) status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
})();
