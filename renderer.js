const { ipcRenderer } = require('electron');

const urlInput = document.getElementById('url-input');
const addButton = document.getElementById('add-urls');
const clearButton = document.getElementById('clear-queue');
const startButton = document.getElementById('start-download');
const stopButton = document.getElementById('stop-download');
const mediaTypeSelect = document.getElementById('media-type');
const qualitySelect = document.getElementById('quality');
const urlTypeSelect = document.getElementById('url-type');
const chooseDestinationButton = document.getElementById('choose-destination');
const resetDestinationButton = document.getElementById('reset-destination');
const destinationLabel = document.getElementById('destination-label');
const queueList = document.getElementById('queue-list');
const statusList = document.getElementById('status-list');
const logList = document.getElementById('log-list');
const queueCount = document.getElementById('queue-count');
const statusSummary = document.getElementById('status-summary');

let queue = [];
let logs = [];
let selectedDestinationPath = '';
let defaultDestinationPath = '';

const defaultOptions = {
  mediaType: 'video',
  quality: '720p',
  urlType: 'video',
};

function truncateUrl(url) {
  return url.length > 82 ? `${url.slice(0, 79)}...` : url;
}

function formatTime(isoDate) {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(isoDate));
}

function createEmptyState(message) {
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  empty.textContent = message;
  return empty;
}

function createStatusBadge(status) {
  const badge = document.createElement('span');
  badge.className = `status-badge status-${status}`;
  badge.textContent = status;
  return badge;
}

function getItemOptions(item) {
  return {
    mediaType: item.mediaType || defaultOptions.mediaType,
    quality: item.quality || defaultOptions.quality,
    urlType: item.urlType || defaultOptions.urlType,
    destinationPath: item.destinationPath || '',
  };
}

function createTag(text, title = '') {
  const tag = document.createElement('span');
  tag.className = 'option-tag';
  tag.textContent = text;
  if (title) {
    tag.title = title;
  }
  return tag;
}

function folderName(folderPath) {
  const parts = String(folderPath || '').split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || folderPath;
}

function shortPath(folderPath) {
  if (!folderPath) {
    return '';
  }

  return folderPath.length > 58 ? `...${folderPath.slice(-55)}` : folderPath;
}

function destinationTagText(destinationPath) {
  if (destinationPath) {
    return `to: ${folderName(destinationPath)}`;
  }

  return 'desktop/videos';
}

function createOptionTags(item) {
  const options = getItemOptions(item);
  const tags = document.createElement('div');
  tags.className = 'option-tags';
  tags.append(
    createTag(options.mediaType),
    createTag(options.quality),
    createTag(options.urlType),
    createTag(
      destinationTagText(options.destinationPath),
      options.destinationPath || defaultDestinationPath,
    ),
  );
  return tags;
}

function createQueueCard(item, index, compact = false) {
  const card = document.createElement('article');
  card.className = `queue-card status-border-${item.status}`;

  const meta = document.createElement('div');
  meta.className = 'card-meta';

  const number = document.createElement('span');
  number.className = 'queue-number';
  number.textContent = `#${index + 1}`;

  meta.append(number, createStatusBadge(item.status));

  const url = document.createElement('p');
  url.className = compact ? 'queued-url compact' : 'queued-url';
  url.textContent = truncateUrl(item.url);
  url.title = item.url;

  card.append(meta, url, createOptionTags(item));
  return card;
}

function updateSummary() {
  const total = queue.length;
  const pending = queue.filter((item) => item.status === 'pending').length;
  const downloading = queue.filter((item) => item.status === 'downloading').length;
  const done = queue.filter((item) => item.status === 'done').length;
  const failed = queue.filter((item) => item.status === 'failed').length;

  queueCount.textContent = `${total} item${total === 1 ? '' : 's'}`;
  statusSummary.textContent = `${pending} pending / ${downloading} downloading / ${done} done / ${failed} failed`;
}

function renderQueue() {
  queueList.replaceChildren();
  statusList.replaceChildren();

  if (queue.length === 0) {
    queueList.append(createEmptyState('No URLs queued.'));
    statusList.append(createEmptyState('No download status yet.'));
    updateSummary();
    return;
  }

  queue.forEach((item, index) => {
    queueList.append(createQueueCard(item, index));
    statusList.append(createQueueCard(item, index, true));
  });

  updateSummary();
}

function appendLog(entry) {
  const normalized = typeof entry === 'string'
    ? { message: entry, timestamp: new Date().toISOString() }
    : entry;

  logs.push(normalized);
  logs = logs.slice(-250);

  logList.replaceChildren();

  logs.forEach((logEntry) => {
    const item = document.createElement('div');
    item.className = 'log-line';

    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = formatTime(logEntry.timestamp);

    const message = document.createElement('span');
    message.className = 'log-message';
    message.textContent = logEntry.message;

    item.append(time, message);
    logList.append(item);
  });

  logList.scrollTop = logList.scrollHeight;
}

function parseUrls() {
  return urlInput.value
    .split(/\r?\n/)
    .map((url) => url.trim())
    .filter(Boolean);
}

function selectedDownloadOptions() {
  return {
    mediaType: mediaTypeSelect.value,
    quality: qualitySelect.value,
    urlType: urlTypeSelect.value,
    destinationPath: selectedDestinationPath,
  };
}

function updateDestinationDisplay() {
  const currentPath = selectedDestinationPath || defaultDestinationPath;
  const prefix = selectedDestinationPath ? 'Selected' : 'Default';
  destinationLabel.textContent = `${prefix}: ${shortPath(currentPath)}`;
  destinationLabel.title = currentPath;
}

async function loadQueue() {
  queue = await ipcRenderer.invoke('get-queue');
  renderQueue();
}

async function loadDefaultDestination() {
  defaultDestinationPath = await ipcRenderer.invoke('get-default-destination');
  updateDestinationDisplay();
  renderQueue();
}

addButton.addEventListener('click', async () => {
  const urls = parseUrls();
  if (urls.length === 0) {
    appendLog('Paste at least one URL before adding.');
    return;
  }

  queue = await ipcRenderer.invoke('add-urls', {
    urls,
    options: selectedDownloadOptions(),
  });
  urlInput.value = '';
  renderQueue();
});

clearButton.addEventListener('click', async () => {
  queue = await ipcRenderer.invoke('clear-queue');
  renderQueue();
});

chooseDestinationButton.addEventListener('click', async () => {
  const destinationPath = await ipcRenderer.invoke('select-destination');
  if (!destinationPath) {
    return;
  }

  selectedDestinationPath = destinationPath;
  updateDestinationDisplay();
});

resetDestinationButton.addEventListener('click', () => {
  selectedDestinationPath = '';
  updateDestinationDisplay();
});

startButton.addEventListener('click', () => {
  ipcRenderer.send('start-download');
});

stopButton.addEventListener('click', () => {
  ipcRenderer.send('stop-download');
});

ipcRenderer.on('queue-updated', (_event, updatedQueue) => {
  queue = updatedQueue || [];
  renderQueue();
});

ipcRenderer.on('download-status-update', (_event, update) => {
  if (!update || typeof update.index !== 'number') {
    return;
  }

  if (queue[update.index]) {
    queue[update.index] = {
      ...queue[update.index],
      ...update,
    };
    renderQueue();
  }
});

ipcRenderer.on('download-log', (_event, entry) => {
  appendLog(entry);
});

loadDefaultDestination();
loadQueue();
