// 存储视频资源URL的Map
const videoResources = new Map();

// 监听所有网络请求
chrome.webRequest.onCompleted.addListener(
    function(details) {
        const url = details.url;
        if (url.includes('mp4')) {
            videoResources.set(url, {
                timestamp: Date.now(),
                url: url,
                tabId: details.tabId
            });
            
            // 发送消息到content script
            chrome.tabs.sendMessage(details.tabId, {
                type: 'NEW_VIDEO_RESOURCE',
                url: url
            });
        }
    },
    { urls: ["<all_urls>"] }
);

// 监听来自content script的消息
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.type === 'GET_VIDEO_RESOURCES') {
        // 获取当前标签页的视频资源
        const tabResources = Array.from(videoResources.values())
            .filter(resource => resource.tabId === sender.tab.id)
            .map(resource => resource.url);
        sendResponse(tabResources);
    }
});

// 监听插件图标的点击事件
chrome.action.onClicked.addListener((tab) => {
    // 确保当前 tab 存在且有 ID
    if (tab.id) {
        // 直接发送下载命令到当前页面的 content script
        chrome.tabs.sendMessage(tab.id, {
            action: 'download'
        }).catch(err => {
            console.log("消息发送失败，可能是当前页面没有加载 content script", err);
        });
    }
});
