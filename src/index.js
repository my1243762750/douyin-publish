/**
 * 获取当前视频的根容器（限定在 data-e2e="feed-active-video" 内）
 */
function getVideoRootContainer() {
    return document.querySelector('[data-e2e="feed-active-video"]');
}

/**
 * 获取视频作者信息（仅去除最前面的第一个@，保留其余字符）
 */
function getAuthorInfo() {
    const videoContainer = getVideoRootContainer();
    if (!videoContainer) return { authorName: null, authorUrl: null };

    // 作者名称：容器内的[data-e2e="feed-video-nickname"]
    const nameElement = videoContainer.querySelector('[data-e2e="feed-video-nickname"]');
    if (!nameElement) return { authorName: null, authorUrl: null };

    // 名称可能由文本与<img alt>组成（例如纯表情作为名字），需递归拼接子节点文本与图片alt
    function gatherNameFromNode(root) {
        let result = '';
        const nodes = Array.from(root.childNodes || []);
        for (const node of nodes) {
            if (node.nodeType === Node.TEXT_NODE) {
                result += node.nodeValue || '';
            } else if (node.nodeType === Node.ELEMENT_NODE) {
                const el = node;
                if (el.tagName === 'IMG') {
                    const alt = el.getAttribute('alt') || '';
                    result += alt;
                } else {
                    result += gatherNameFromNode(el);
                }
            }
        }
        return result;
    }

    let combined = gatherNameFromNode(nameElement).replace(/\s+/g, ' ').trim();
    if (combined.startsWith('@')) combined = combined.slice(1).trim();
    const processedName = combined;

    // 作者主页链接：容器内的头像链接
    const avatarContainer = videoContainer.querySelector('[data-e2e="video-avatar"]');
    const avatarLink = avatarContainer ? avatarContainer.querySelector('a') : null;

    return {
        authorName: processedName || null, // 处理后的名称
        authorUrl: avatarLink ? avatarLink.href : null
    };
}

/**
 * 获取视频发布时间（保留原始格式，如"14小时前"）
 */
function getPublishTime() {
    const videoContainer = getVideoRootContainer();
    if (!videoContainer) return null;

    const timeElement = videoContainer.querySelector('.video-create-time');
    return timeElement ? timeElement.textContent.trim().replace('·', '').trim() : null;
}

/**
 * 获取视频描述及话题标签（保留原始文本和标签格式）
 */
function getVideoDescription() {
    const videoContainer = getVideoRootContainer(); // 依赖根容器方法
    if (!videoContainer) return { text: null, tags: [] };

    // 1. 定位描述容器（仅在当前视频根容器内查找）
    // 优先使用 data-e2e 属性，若不存在则降级使用语义化容器
    const descContainer = videoContainer.querySelector('[data-e2e="video-desc"]') ||
        videoContainer.querySelector('.video-description'); // 备选容器

    if (!descContainer) return { text: null, tags: [] };

    // 2. 获取完整描述文本（包括所有子元素内的文本，保留原始格式）
    // 使用 textContent 而非仅提取文本节点，确保不遗漏嵌套内容
    const fullText = descContainer.textContent.trim() || null;

    // 3. 提取话题标签（#开头的标签，保留原始格式）
    const tagElements = descContainer.querySelectorAll('a');
    const tags = Array.from(tagElements)
        .filter(tag => tag.textContent.trim().startsWith('#')) // 严格匹配#开头的标签
        .map(tag => tag.textContent.trim());

    return {
        text: fullText,       // 完整描述文本（含所有嵌套内容）
        tags: tags            // 提取的话题标签数组
    };
}

/**
 * 获取点赞数（保留原始显示，如"1.0万"）
 */
function getLikeCount() {
    const videoContainer = getVideoRootContainer();
    if (!videoContainer) return null;

    const likeContainer = videoContainer.querySelector('[data-e2e="video-player-digg"]');
    return likeContainer ? likeContainer.textContent.trim() : null;
}

/**
 * 获取评论数（保留原始显示，如"256"）
 */
function getCommentCount() {
    const videoContainer = getVideoRootContainer();
    if (!videoContainer) return null;

    const commentContainer = videoContainer.querySelector('[data-e2e="feed-comment-icon"]');
    return commentContainer ? commentContainer.textContent.trim() : null;
}

/**
 * 获取收藏数（保留原始显示，如"1639"）
 */
function getFavoriteCount() {
    const videoContainer = getVideoRootContainer();
    if (!videoContainer) return null;

    const favoriteContainer = videoContainer.querySelector('[data-e2e="video-player-collect"]');
    return favoriteContainer ? favoriteContainer.textContent.trim() : null;
}

/**
 * 获取分享数（保留原始显示，如"182"）
 */
function getShareCount() {
    const videoContainer = getVideoRootContainer();
    if (!videoContainer) return null;

    const shareContainer = videoContainer.querySelector('[data-e2e="video-player-share"]');
    return shareContainer ? shareContainer.textContent.trim() : null;
}

/**
 * 汇总当前视频所有信息
 */
function getVideoAllInfo() {
    const videoContainer = getVideoRootContainer();
    if (!videoContainer) return null;

    return {
        author: getAuthorInfo(),
        publishTime: getPublishTime(),
        description: getVideoDescription(),
        interactions: {
            likeCount: getLikeCount(),
            commentCount: getCommentCount(),
            favoriteCount: getFavoriteCount(),
            shareCount: getShareCount()
        }
    };
}



// 使用示例
const currentVideoInfo = getVideoAllInfo();
console.log('处理后视频信息:', currentVideoInfo);


// 获取有效容器及箭头元素
const validContainer = Array.from(document.querySelectorAll('.route-scroll-container'))
    .find(container => container.style.display !== 'none');
const prevArrow = validContainer
    ? validContainer.querySelector('[data-e2e="video-switch-prev-arrow"]')
    : null;
const nextArrow = validContainer
    ? validContainer.querySelector('[data-e2e="video-switch-next-arrow"]')
    : null;

// 切换到上一个视频
function switchToPrevVideo() {
    if (!prevArrow) {
        console.warn('未找到上一个视频切换箭头');
        return false;
    }
    prevArrow.click();
    return true;
}

// 切换到下一个视频
function switchToNextVideo() {
    if (!nextArrow) {
        console.warn('未找到下一个视频切换箭头');
        return false;
    }
    nextArrow.click();
    return true;
}

// 使用示例：
// switchToPrevVideo(); // 切换上一个视频
// switchToNextVideo(); // 切换下一个视频


/**
 * 判断视频发布时间是否在指定范围内
 * @param {number} num - 时间数值（如1、2、3）
 * @param {string} unit - 时间单位（支持'minute'分钟/'hour'小时/'day'天/'week'周）
 * @returns {boolean|null} - 是否在范围内（null表示无法解析时间）
 */
function isPublishedWithin(num, unit) {
    // 1. 获取发布时间文本（依赖之前的getPublishTime方法）
    const publishTimeText = getPublishTime();
    if (!publishTimeText) return null;

    // 2. 解析发布时间，转换为「距离现在的分钟数」
    let minutesAgo = null;
    const now = new Date(); // 当前时间
    const currentYear = now.getFullYear(); // 当前年份（用于解析具体日期）

    // 匹配「具体日期」（如7月31日、6月25日）
    const dateMatch = publishTimeText.match(/^(\d+)月(\d+)日$/);
    if (dateMatch) {
        const month = parseInt(dateMatch[1], 10) - 1; // 月份转数字（Date月份从0开始）
        const day = parseInt(dateMatch[2], 10);
        // 构建日期对象（默认当前年份）
        const publishDate = new Date(currentYear, month, day);
        // 计算与当前时间的天数差（毫秒转天数）
        const timeDiff = now - publishDate;
        const dayDiff = Math.floor(timeDiff / (1000 * 60 * 60 * 24));
        minutesAgo = dayDiff * 1440; // 转换为分钟（1天=1440分钟）
    }

    // 匹配「相对时间」（如2天前、1周前、4小时前、15分钟前）
    const relativeMatch = publishTimeText.match(/^(\d+)\s*(分钟前|小时前|天前|周前)$/);
    if (relativeMatch) {
        const value = parseInt(relativeMatch[1], 10);
        const timeUnit = relativeMatch[2];
        const unitMap = {
            '分钟前': 1,
            '小时前': 60,
            '天前': 1440, // 24*60
            '周前': 10080 // 7*24*60
        };
        minutesAgo = value * unitMap[timeUnit];
    }

    // 匹配「刚刚」（视为1分钟内）
    if (publishTimeText === '刚刚') {
        minutesAgo = 1;
    }

    // 无法解析的时间格式
    if (minutesAgo === null) return null;

    // 3. 转换用户指定的时间范围为分钟
    const targetUnitMap = {
        'minute': 1,
        'hour': 60,
        'day': 1440,
        'week': 10080
    };
    if (!targetUnitMap[unit]) return null; // 不支持的单位
    const targetMinutes = num * targetUnitMap[unit];

    // 4. 判断是否在范围内（发布时间 <= 指定时间）
    return minutesAgo <= targetMinutes;
}

// 示例1：判断是否是最近3天内发布（支持具体日期和相对时间）
console.log(isPublishedWithin(3, 'day'));
// 若发布时间是“2天前”→true；“7月31日”（假设今天8月9日，差9天）→false

// 示例2：判断是否是最近12小时内发布
console.log(isPublishedWithin(12, 'hour'));
// 若发布时间是“4小时前”→true；“15小时前”→false

// 示例3：判断是否是最近1周内发布
console.log(isPublishedWithin(1, 'week'));
// 若发布时间是“1周前”→true；“2周前”→false

// 示例4：判断是否是最近30分钟内发布
console.log(isPublishedWithin(30, 'minute'));
// 若发布时间是“15分钟前”→true；“1小时前”→false