const studioTransfers = new Map();

function buildStudioCaption(item) {
  const source = String(item.descriptionText || '').trim();
  const body = source.replace(/[#＃]([\p{L}\p{N}\p{M}_]+)/gu, '').trim() ||
    (item.authorName ? `来自 ${item.authorName} 的视频` : '分享这段视频');
  const tags = new Map();
  for (const text of [source, ...(Array.isArray(item.tags) ? item.tags : [])]) {
    for (const [, tag] of String(text).matchAll(/[#＃]([\p{L}\p{N}\p{M}_]+)/gu)) {
      if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), '#' + tag);
    }
  }
  if (!tags.size) {
    const topics = [['舞蹈|跳舞|dance', '#dance'], ['穿搭|outfit', '#outfit'],
      ['美食|食谱|recipe', '#food'], ['旅行|travel', '#travel'], ['宠物|萌宠', '#pets']];
    const topic = topics.find(([pattern]) => new RegExp(pattern, 'i').test(source));
    tags.set('topic', topic?.[1] || '#短视频');
  }
  const suffix = Array.from(tags.values()).filter(tag => tag.length < 100).slice(0, 20).join(' ');
  const available = 4000 - suffix.length - 1;
  const caption = body.slice(0, available).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  return [caption, suffix].filter(Boolean).join(' ');
}

// A live native port also keeps the service worker alive when the popup closes.
function bridgeRequest(port, message) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      port.onMessage.removeListener(receive);
      port.onDisconnect.removeListener(disconnect);
    };
    const receive = reply => {
      cleanup();
      if (reply.error) reject(new Error(reply.error));
      else resolve(reply);
    };
    const disconnect = () => {
      const reason = chrome.runtime.lastError?.message || '';
      cleanup();
      reject(new Error('本机连接中断，请检查 TikTok 连接器安装。' + reason));
    };
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(disconnect);
    try { port.postMessage(message); } catch (error) { cleanup(); reject(error); }
  });
}

async function sendToTikTok(item, sourceTabId) {
  const vid = getMatchVideoId(item);
  if (!vid) throw new Error('这条记录缺少视频 ID');
  if (studioTransfers.has(vid)) return studioTransfers.get(vid);
  const task = prepare();
  studioTransfers.set(vid, task);
  try { return await task; } finally { studioTransfers.delete(vid); }

  async function prepare() {
    const report = message => chrome.storage.session.set({ ['studio-' + vid]: message });
    const port = chrome.runtime.connectNative('com.freshdouyin.studio');
    try {
      const host = await bridgeRequest(port, { op: 'ping' });
      if (host.protocol !== 2) throw new Error('请先更新本机 TikTok 连接器并重载 Chrome 接收扩展');
      await report('正在获取最高分辨率视频…');
      const download = await stageStudioVideo(item, sourceTabId);
      const dimensions = `${download.width}×${download.height}`;
      await report(`已核验 ${dimensions}，正在连接 Chrome 接收端…`);
      const size = download.expectedSize;
      const receipt = await bridgeRequest(port, { op: 'send', vid, path: download.filename,
        blobId: download.blobId || '', size: String(size),
        caption: buildStudioCaption(item) });
      if (!receipt.accepted || receipt.size !== size) throw new Error('Chrome 未确认完整接收视频，请从 Edge 重试');
      await report(`Chrome 已接收 ${dimensions} 视频，请在上传页查看进度`);
      return { width: download.width, height: download.height };
    } catch (error) {
      await report(error.message);
      throw error;
    } finally { port.disconnect(); }
  }
}
