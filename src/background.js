// X Stream Saver - Background Script

const CONFIG = {
    TTL_MS: 10 * 60 * 1000, // 10 mins
    MAX_ITEMS: 500,
    STORAGE_KEY: 'feed_log',
    ALARM_NAME: 'cleanup'
};

// Queue to serialize storage operations
let isProcessing = false;
const batchQueue = [];

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'LOG_BATCH') {
        batchQueue.push(message.items);
        processQueue();
    }
    // Return true if async response needed (not used here)
});

async function processQueue() {
    if (isProcessing) return;
    isProcessing = true;

    try {
        while (batchQueue.length > 0) {
            const items = batchQueue.shift();
            await mergeAndSave(items);
        }
    } finally {
        isProcessing = false;
    }
}

async function mergeAndSave(newItems) {
    try {
        const result = await chrome.storage.local.get(CONFIG.STORAGE_KEY);
        let feedLog = result[CONFIG.STORAGE_KEY] || [];

        // Map for fast lookup: key -> index
        const indexMap = new Map();
        feedLog.forEach((item, index) => indexMap.set(item.key, index));

        const now = Date.now();

        for (const newItem of newItems) {
            if (indexMap.has(newItem.key)) {
                // Merge
                const idx = indexMap.get(newItem.key);
                const existing = feedLog[idx];

                // Update fields
                existing.seenAt = Math.max(existing.seenAt, newItem.seenAt);
                // Overwrite other fields if present in new
                if (newItem.author) existing.author = newItem.author;
                if (newItem.text) existing.text = newItem.text;
                if (newItem.timeISO) existing.timeISO = newItem.timeISO;
                if (newItem.tweetUrl) existing.tweetUrl = newItem.tweetUrl;
                if (newItem.url) existing.url = newItem.url;
                if (newItem.type) existing.type = newItem.type;

            } else {
                // Append
                feedLog.push(newItem);
                indexMap.set(newItem.key, feedLog.length - 1);
            }
        }

        // Sort by seenAt desc (newest first)
        // Wait, spec said "newest order" for display, usually that implies storage is sorted or sort on query.
        // Spec: "Value: LogItem[] (sorted by newest)"
        feedLog.sort((a, b) => b.seenAt - a.seenAt);

        // Apply TTL and Cap
        const threshold = now - CONFIG.TTL_MS;
        feedLog = feedLog.filter(item => item.seenAt > threshold);

        if (feedLog.length > CONFIG.MAX_ITEMS) {
            feedLog = feedLog.slice(0, CONFIG.MAX_ITEMS);
        }

        await chrome.storage.local.set({ [CONFIG.STORAGE_KEY]: feedLog });

    } catch (e) {
        console.error('X Stream Saver: Save failed', e);
    }
}

// Alarm for periodic cleanup
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === CONFIG.ALARM_NAME) {
        performCleanup();
    }
});

async function performCleanup() {
    // Push an empty batch to trigger load-clean-save cycle safely through queue
    // or just run logic. To be safe with concurrency, we should use the queue/lock.
    // We'll define a special task or just call mergeAndSave([]) which handles cleanup.
    batchQueue.push([]);
    processQueue();
}

async function ensureCleanupAlarm() {
    const alarm = await chrome.alarms.get(CONFIG.ALARM_NAME);
    if (!alarm) {
        chrome.alarms.create(CONFIG.ALARM_NAME, { periodInMinutes: 1 });
    }
}

chrome.runtime.onStartup.addListener(ensureCleanupAlarm);
chrome.runtime.onInstalled.addListener(ensureCleanupAlarm);

// Open side panel on action click
chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error(error));
