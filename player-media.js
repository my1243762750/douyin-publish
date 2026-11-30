// Read only the video details the player already requests on the original video page.
(() => {
  const detailPath = '/aweme/v1/web/aweme/detail/';
  const getPageId = () => location.pathname.match(/^\/video\/(\d+)\/?$/)?.[1];
  let media;

  function getRequestedId(input, method = 'GET') {
    if (String(method).toUpperCase() !== 'GET') return null;
    try {
      const url = new URL(input?.url || input, location.href);
      if (url.origin !== location.origin || url.pathname !== detailPath) return null;
      const vid = url.searchParams.get('aweme_id');
      return vid && vid === getPageId() ? vid : null;
    } catch {
      return null;
    }
  }

  function rememberMedia(vid, data) {
    const detail = data?.aweme_detail || data?.awemeDetail;
    if (vid !== getPageId() || (detail?.aweme_id ?? detail?.awemeId) !== vid || !detail.video) return;

    const video = detail.video;
    const addresses = [video.play_addr, video.playAddr, video.play_addr_h264, video.download_addr, video.downloadAddr];
    const urls = addresses.flatMap((address) => address?.url_list || address?.urlList || [])
      .filter((url) => typeof url === 'string' && url.startsWith('https://'));
    if (urls.length) media = { vid, urls: [...new Set(urls)] };
  }

  document.addEventListener('freshdouyin:request-media', (event) => {
    if (event.detail !== getPageId() || media?.vid !== event.detail) return;
    document.dispatchEvent(new CustomEvent('freshdouyin:media', { detail: media }));
  });

  const fetch = window.fetch;
  window.fetch = function (input, options) {
    const result = fetch.apply(this, arguments);
    const vid = getRequestedId(input, options?.method || input?.method);
    if (vid) {
      result.then(async (response) => {
        if (response.ok) rememberMedia(vid, await response.clone().json());
      }).catch(() => {});
    }
    return result;
  };

  const xhr = XMLHttpRequest.prototype;
  const open = xhr.open;
  const send = xhr.send;
  const requests = new WeakMap();
  xhr.open = function (method, url) {
    const result = open.apply(this, arguments);
    requests.set(this, { vid: getRequestedId(url, method) });
    return result;
  };
  xhr.send = function () {
    const request = requests.get(this);
    if (request?.vid) {
      this.addEventListener('load', () => {
        if (requests.get(this) !== request || this.status < 200 || this.status >= 300) return;
        try {
          if (this.responseType === 'json') rememberMedia(request.vid, this.response);
          else if (!this.responseType || this.responseType === 'text') {
            rememberMedia(request.vid, JSON.parse(this.responseText));
          }
        } catch {
          // A response without video details should leave the player unaffected.
        }
      }, { once: true });
    }
    return send.apply(this, arguments);
  };
})();
