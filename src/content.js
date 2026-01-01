// X Stream Saver - Content Script

const CONFIG = {
    IO_THRESHOLD: 0.25,
    MIN_VISIBLE_MS: 250,
    FLUSH_INTERVAL_MS: 2000,
    FLUSH_MAX_ITEMS: 10,
    KEY_COOLDOWN_MS: 30000
};

const SELECTORS = {
    TWEET: '[data-testid="tweet"]',
    TWEET_TEXT: '[data-testid="tweetText"]',
    PHOTO: '[data-testid="tweetPhoto"]',
    VIDEO: '[data-testid="videoPlayer"]', // or videoComponent
    USER_NAME: '[data-testid="User-Name"]',
    TIME: 'time'
};

let buffer = [];
let seenKeys = new Map(); // key -> timestamp of last sending
let flushTimer = null;
const visibleTimers = new WeakMap(); // element -> timeoutId
const processedTweetElements = new WeakSet(); // Track processed elements

// Utility to generate unique keys
function generateKey(type, idUrl) {
    // Simple dedupe key generation
    return `${type}:${idUrl}`;
}

// Queue item for buffer
function enqueueItem(item) {
    const now = Date.now();

    // Cooldown check
    if (seenKeys.has(item.key)) {
        const lastSeen = seenKeys.get(item.key);
        if (now - lastSeen < CONFIG.KEY_COOLDOWN_MS) {
            return; // Skip if seen recently
        }
    }

    seenKeys.set(item.key, now);
    buffer.push(item);

    if (buffer.length >= CONFIG.FLUSH_MAX_ITEMS) {
        flushBuffer();
    } else if (!flushTimer) {
        flushTimer = setTimeout(flushBuffer, CONFIG.FLUSH_INTERVAL_MS);
    }
}

function flushBuffer() {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }

    if (buffer.length === 0) return;

    const batch = [...buffer];
    buffer = [];

    // Cleanup seenKeys to prevent memory leak (remove very old keys)
    const now = Date.now();
    for (const [key, time] of seenKeys) {
        if (now - time > CONFIG.KEY_COOLDOWN_MS * 2) {
            seenKeys.delete(key);
        }
    }

    // Send to background
    try {
        chrome.runtime.sendMessage({
            type: 'LOG_BATCH',
            items: batch
        });
    } catch (e) {
        console.warn('X Stream Saver: Failed to send batch', e);
    }
}

// Data Extraction
function extractTweetData(tweetNode) {
    try {
        // 1. Get Tweet URL and Author
        // The timestamp (time element) usually has the direct permalink in its parent anchor or itself
        const timeEl = tweetNode.querySelector(SELECTORS.TIME);
        let tweetUrl = '';
        let timeISO = '';

        if (timeEl) {
            timeISO = timeEl.getAttribute('datetime');
            const linkEl = timeEl.closest('a');
            if (linkEl) {
                tweetUrl = linkEl.href;
            }
        }

        // Fallback for tweetUrl if not found (ad or promoted might differ, but we want user content)
        if (!tweetUrl) return [];

        const authorEl = tweetNode.querySelector(SELECTORS.USER_NAME);
        const author = authorEl ? authorEl.textContent : '';
        const textEl = tweetNode.querySelector(SELECTORS.TWEET_TEXT);
        const text = textEl ? textEl.innerText : '';

        const results = [];
        const seenAt = Date.now();

        // 1. Add Tweet Text Item
        results.push({
            key: generateKey('tweet', tweetUrl),
            type: 'tweet',
            url: tweetUrl,
            tweetUrl: tweetUrl,
            text: text,
            author: author,
            timeISO: timeISO,
            seenAt: seenAt,
            source: { pageUrl: window.location.href }
        });

        // 2. Check for Images
        const photos = tweetNode.querySelectorAll(SELECTORS.PHOTO);
        photos.forEach(photo => {
            const img = photo.querySelector('img');
            if (img && img.src) {
                try {
                    // Normalize image URL logic if needed, for now use raw
                    // Removing query params for the key to avoid dupes on different sizes
                    const urlObj = new URL(img.src);
                    const baseUrl = `${urlObj.origin}${urlObj.pathname}`; // Key without query params

                    results.push({
                        key: generateKey('image', baseUrl),
                        type: 'image',
                        url: img.src, // Keep original src for display
                        tweetUrl: tweetUrl,
                        seenAt: seenAt,
                        source: { pageUrl: window.location.href }
                    });
                } catch (e) {
                    console.warn('X Stream Saver: Skipped invalid image URL', img.src);
                }
            }
        });

        // 3. Check for Video (Presence only for MVP)
        const video = tweetNode.querySelector(SELECTORS.VIDEO);
        if (video) {
            results.push({
                key: generateKey('video', tweetUrl), // Use tweet URL for video key for now since we don't have extraction
                type: 'video',
                url: tweetUrl, // Point to tweet
                tweetUrl: tweetUrl,
                seenAt: seenAt,
                source: { pageUrl: window.location.href }
            });
        }

        return results;

    } catch (e) {
        console.error('X Stream Saver: Extraction error', e);
        return [];
    }
}

// Intersection Observer Setup
const observerOptions = {
    root: null, // viewport
    rootMargin: '0px',
    threshold: CONFIG.IO_THRESHOLD
};

const intersectionObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
        const el = e.target;

        // Not visible or below threshold -> cancel timer
        if (!e.isIntersecting || e.intersectionRatio < CONFIG.IO_THRESHOLD) {
            const t = visibleTimers.get(el);
            if (t) clearTimeout(t);
            visibleTimers.delete(el);
            continue;
        }

        // Already processed -> ignore
        if (processedTweetElements.has(el)) continue;

        // If visible and not already timing -> start timer
        if (!visibleTimers.has(el)) {
            const timerId = setTimeout(() => {
                // Timer fired: still unprocessed? then save it
                if (!processedTweetElements.has(el)) {
                    processedTweetElements.add(el);
                    const items = extractTweetData(el);
                    items.forEach(item => enqueueItem(item));

                    // Stop observing to save performance once captured
                    intersectionObserver.unobserve(el);
                }
                visibleTimers.delete(el);
            }, CONFIG.MIN_VISIBLE_MS);

            visibleTimers.set(el, timerId);
        }
    }
}, observerOptions);

// Mutation Observer to find new tweets
const mutationObserver = new MutationObserver((mutations) => {
    let shouldScan = false;
    for (const mutation of mutations) {
        if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
            // Check if any added node is likely to contain tweets
            for (const node of mutation.addedNodes) {
                if (node.nodeType === 1) {
                    // Optimization: Check for specific containers or if node itself is a tweet
                    // X usually adds 'div' elements.
                    if (node.tagName === 'DIV' || node.tagName === 'ARTICLE') { // Common tweet containers
                        shouldScan = true;
                        break;
                    }
                }
            }
        }
        if (shouldScan) break;
    }

    if (shouldScan) {
        // Find new tweets in document (or we could limit scope, but document query is fast enough if throttled)
        // Better: Query within added items if possible, but X structure is complex.
        // Let's use specific selector on added nodes to be safe and efficient.
        mutations.forEach(mutation => {
            mutation.addedNodes.forEach(node => {
                if (node.nodeType === 1) {
                    if (node.matches && node.matches(SELECTORS.TWEET)) {
                        intersectionObserver.observe(node);
                    }
                    const tweets = node.querySelectorAll && node.querySelectorAll(SELECTORS.TWEET);
                    if (tweets) {
                        tweets.forEach(tweet => intersectionObserver.observe(tweet));
                    }
                }
            });
        });
    }
});

// Start observing
mutationObserver.observe(document.body, { childList: true, subtree: true });

// Initial scan
document.querySelectorAll(SELECTORS.TWEET).forEach(tweet => intersectionObserver.observe(tweet));
