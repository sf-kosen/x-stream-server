// X Stream Saver - Feed UI Script

const ELEMENTS = {
    container: document.getElementById('feed-container'),
    emptyState: document.getElementById('empty-state'),
    filters: document.querySelectorAll('.filter-btn')
};

let currentFilter = 'all';
let allItems = [];

// Initialize
init();

async function init() {
    setupFilters();
    setupStorageListener();
    await loadData();
}

function setupFilters() {
    ELEMENTS.filters.forEach(btn => {
        btn.addEventListener('click', () => {
            // Update UI
            ELEMENTS.filters.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            // Update Logic
            currentFilter = btn.dataset.filter;
            render();
        });
    });
}

function setupStorageListener() {
    let debounceTimer;
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.feed_log) {
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                loadData();
                debounceTimer = null;
            }, 200); // 200ms debounce
        }
    });
}

async function loadData() {
    try {
        const result = await chrome.storage.local.get('feed_log');
        allItems = result.feed_log || [];
        render();
    } catch (e) {
        console.error('Failed to load feed data', e);
    }
}

function render() {
    const container = ELEMENTS.container;
    container.textContent = ''; // Clear safely

    const filtered = allItems.filter(item => {
        if (currentFilter === 'all') return true;
        if (currentFilter === 'tweet') return item.type === 'tweet'; // Only pure tweets? Spec says 'Tweets' button.
        // Spec: Tweets: type === 'tweet', Media: type === 'image' || type === 'video'
        if (currentFilter === 'media') return item.type === 'image' || item.type === 'video';
        return true;
    });

    if (filtered.length === 0) {
        ELEMENTS.emptyState.classList.remove('hidden');
        return;
    } else {
        ELEMENTS.emptyState.classList.add('hidden');
    }

    const fragment = document.createDocumentFragment();

    filtered.forEach(item => {
        const card = createCard(item);
        fragment.appendChild(card);
    });

    container.appendChild(fragment);
}

function createCard(item) {
    const card = document.createElement('div');
    card.className = 'card';

    // Header: Author + Time
    const header = document.createElement('div');
    header.className = 'card-header';

    if (item.author) {
        const author = document.createElement('span');
        author.className = 'author';
        author.textContent = item.author;
        header.appendChild(author);
    }

    // Link to original tweet
    const link = document.createElement('a');
    link.className = 'time-link';
    link.href = item.tweetUrl || '#';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = formatTime(item.timeISO || item.seenAt);
    header.appendChild(link);

    card.appendChild(header);

    // Content based on type
    const content = document.createElement('div');
    content.className = 'card-content';

    if (item.text) {
        const textP = document.createElement('p');
        textP.className = 'tweet-text';
        textP.textContent = item.text;
        content.appendChild(textP);
    }

    if (item.type === 'image') {
        const imgContainer = document.createElement('div');
        imgContainer.className = 'media-container';

        const img = document.createElement('img');
        img.src = item.url;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.alt = 'Tweet Image';

        // Open image in new tab on click
        const imgLink = document.createElement('a');
        imgLink.href = item.tweetUrl; // Link to tweet instead of image
        imgLink.target = '_blank';
        imgLink.rel = 'noopener noreferrer';
        imgLink.appendChild(img);

        imgContainer.appendChild(imgLink);
        content.appendChild(imgContainer);
    } else if (item.type === 'video') {
        const vidInfo = document.createElement('div');
        vidInfo.className = 'video-placeholder';
        vidInfo.textContent = '[Video] ' + (item.tweetUrl ? 'Open Tweet to watch' : '');
        content.appendChild(vidInfo);
    }

    card.appendChild(content);

    // Footer / Source (if needed, mostly redundant if we have tweet link)
    // Spec doesn't strictly require extra footer.

    return card;
}

function formatTime(isoOrMs) {
    if (!isoOrMs) return '';
    const date = new Date(isoOrMs);
    // Simple time format: HH:mm
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
