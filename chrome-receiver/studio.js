(() => {
  const token = /^#freshdouyin=([a-f0-9]{32})$/.exec(location.hash)?.[1];
  if (!token || !/^\/tiktokstudio\/upload\/?$/.test(location.pathname)) return;
  history.replaceState(history.state, '', location.pathname + location.search);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function waitFor(read, message, timeout = 120000) {
    const end = Date.now() + timeout;
    do {
      const value = read();
      if (value) return value;
      await sleep(300);
    } while (Date.now() < end);
    throw new Error(message);
  }

  function request(port, message) {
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
        cleanup();
        reject(new Error(chrome.runtime.lastError?.message || '视频传输中断，请从 Edge 重试'));
      };
      port.onMessage.addListener(receive);
      port.onDisconnect.addListener(disconnect);
      try { port.postMessage(message); } catch (error) { cleanup(); reject(error); }
    });
  }

  function findEditor() {
    const edit = '[contenteditable="true"], textarea';
    const selectors = [
      '[data-e2e*="caption"]', '[data-testid*="caption"]',
      '[aria-label*="caption" i]', '[aria-label*="description" i]', '[aria-label*="描述"]',
      '.public-DraftEditor-content[contenteditable="true"]'
    ];
    for (const wrapper of document.querySelectorAll(selectors.join(','))) {
      const editor = wrapper.matches(edit) ? wrapper : wrapper.querySelector(edit);
      if (editor?.getClientRects().length) return editor;
    }
    return null;
  }

  function readText(editor) {
    return (editor.value ?? editor.innerText).replace(/\u00a0/g, ' ').trim();
  }

  async function fillCaption(editor, caption) {
    editor.focus();
    if (editor instanceof HTMLTextAreaElement) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(editor, caption);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (editor.classList.contains('public-DraftEditor-content')) {
      // Draft.js builds hashtag entities from paste. Direct DOM insertion can
      // leave an extra text node alongside the model-rendered hashtag spans.
      document.execCommand('selectAll');
      await sleep(40);
      const selection = window.getSelection();
      if (!selection.rangeCount || !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) {
        throw new Error('未能选中视频描述，请复制文案粘贴到描述栏');
      }
      const clipboard = new DataTransfer();
      clipboard.setData('text/plain', caption);
      editor.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true, cancelable: true, clipboardData: clipboard
      }));
      await sleep(100);
    } else {
      const range = document.createRange();
      range.selectNodeContents(editor);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      // Use the editor's normal input pipeline so its framework updates its model.
      document.execCommand('insertText', false, caption);
    }
    editor.blur();
  }

  async function receive(status) {
    const port = chrome.runtime.connect({ name: 'freshdouyin-upload' });
    try {
      const info = await request(port, { op: 'open', token });
      if (info.protocol !== 2) throw new Error('请更新本机 TikTok 连接器后重新发送');
      if (!Number.isSafeInteger(info.size) || info.size <= 0) throw new Error('待传视频大小无效');
      const parts = [];
      let read = 0;
      while (read < info.size) {
        const reply = await request(port, { op: 'next' });
        const bytes = Uint8Array.from(atob(reply.bytes), char => char.charCodeAt(0));
        if (!bytes.length || read + bytes.length > info.size) throw new Error('视频大小校验失败');
        parts.push(new Blob([bytes]));
        read += bytes.length;
        status.textContent = `正在从 Edge 接收视频 · ${Math.floor(100 * read / info.size)}%`;
      }
      const mime = { mov: 'video/quicktime', mp4: 'video/mp4', webm: 'video/webm' };
      const file = new File(parts, info.name, { type: mime[info.name.split('.').pop().toLowerCase()] });
      if (file.size !== info.size) throw new Error('视频大小校验失败');
      const receipt = await request(port, { op: 'received', size: String(file.size) });
      if (!receipt.accepted) throw new Error('本机连接器未确认接收，请重新发送');
      return { file, caption: info.caption };
    } finally { port.disconnect(); }
  }

  async function prepare() {
    await waitFor(() => document.body, '上传页面加载超时');
    const panel = document.createElement('aside');
    panel.style.cssText = 'position:fixed;bottom:18px;left:18px;z-index:2147483647;max-width:min(440px,85vw);padding:12px 16px;background:#202126;color:white;border-radius:10px;font:14px/1.5 system-ui;box-shadow:0 3px 14px #0003';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    panel.append(status);
    document.body.append(panel);
    let caption;
    try {
      status.textContent = '正在接收 Edge 中选定的视频…';
      const transfer = await receive(status);
      caption = transfer.caption;
      status.textContent = '正在等待 Studio 上传控件…';
      const input = await waitFor(() => {
        if (findEditor()) throw new Error('此页已有正在编辑的视频。请先处理这份草稿，再从 Edge 发送');
        return Array.from(document.querySelectorAll('input[type="file"]')).find(el =>
          !el.disabled && /video|\.mp4/i.test(el.accept));
      }, '未找到视频上传控件。请确认已登录 TikTok Studio');
      const data = new DataTransfer();
      data.items.add(transfer.file);
      input.files = data.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      status.textContent = '视频已交给 Studio，正在等待描述栏…';
      const editor = await waitFor(findEditor, 'Studio 未显示描述栏，请查看页面上的上传提示', 600000);
      const previous = readText(editor);
      if (previous && ![transfer.file.name, transfer.file.name.replace(/\.[^.]+$/, ''), caption].includes(previous)) {
        throw new Error('描述栏已有其他内容，已保留。可复制本次文案后自行合并');
      }
      await fillCaption(editor, caption);
      await sleep(650);
      if (readText(findEditor() || editor) !== caption.trim()) throw new Error('描述写入后未能核对一致，请复制文案并检查描述栏');
      status.textContent = '描述和标签已填好。请在 Studio 确认上传进度，调整封面后发布。';
    } catch (error) {
      status.textContent = error.message;
      if (caption) {
        const copy = document.createElement('button');
        copy.textContent = '复制描述和标签';
        copy.onclick = async () => {
          try { await navigator.clipboard.writeText(caption); copy.textContent = '已复制'; }
          catch { status.textContent = caption; }
        };
        panel.append(' ', copy);
      }
    }
    const close = document.createElement('button');
    close.textContent = '关闭提示';
    close.onclick = () => panel.remove();
    panel.append(' ', close);
  }
  prepare().catch(console.warn);
})();
