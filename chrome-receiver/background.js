chrome.runtime.onConnect.addListener(port => {
  const url = new URL(port.sender.url);
  if (port.name !== 'freshdouyin-upload' || port.sender.frameId !== 0 ||
      !['https://www.tiktok.com', 'https://tiktok.com'].includes(url.origin) ||
      !/^\/tiktokstudio\/upload\/?$/.test(url.pathname)) {
    port.disconnect();
    return;
  }
  const host = chrome.runtime.connectNative('com.freshdouyin.studio');
  port.onMessage.addListener(message => host.postMessage(message));
  host.onMessage.addListener(reply => port.postMessage(reply));
  host.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message;
    if (error) {
      try { port.postMessage({ error: '连接器不可用：' + error }); } catch {}
    }
    port.disconnect();
  });
  port.onDisconnect.addListener(() => host.disconnect());
});
