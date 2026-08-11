console.log("APP STARTED");
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const dataDir = path.join(__dirname, 'data');
const queueFile = path.join(dataDir, 'queue.json');
const historyFile = path.join(dataDir, 'history.json');

const validStatuses = new Set(['pending', 'downloading', 'done', 'failed']);
const validMediaTypes = new Set(['video', 'audio']);
const validQualities = new Set(['480p', '720p', '1080p']);
const validUrlTypes = new Set(['video', 'playlist', 'channel']);
const maxConcurrentDownloads = 3;
const defaultDownloadOptions = {
  mediaType: 'video',
  quality: '720p',
  urlType: 'video',
};

let mainWindow;
let queue = [];
let history = [];
let activeDownloads = new Map();
let isRunning = false;
let stopRequested = false;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#000000',
    show: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile('index.html');

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

}

function ensureJsonFile(filePath) {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, '[]\n', 'utf8');
  }
}

function readJsonFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    return raw ? JSON.parse(raw) : [];
  } catch (error) {
    logToRenderer(`Could not read ${path.basename(filePath)}. Recreating it.`);
    return [];
  }
}

function writeJsonFile(filePath, data) {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function defaultOutputDir() {
  return path.join(app.getPath('desktop'), 'videos');
}

function normalizeDestinationPath(destinationPath) {
  if (typeof destinationPath !== 'string') {
    return '';
  }

  return destinationPath.trim();
}

function normalizeDownloadOptions(options = {}) {
  const mediaType = String(options.mediaType || defaultDownloadOptions.mediaType).toLowerCase();
  const quality = String(options.quality || defaultDownloadOptions.quality).toLowerCase();
  const urlType = String(options.urlType || defaultDownloadOptions.urlType).toLowerCase();

  return {
    mediaType: validMediaTypes.has(mediaType) ? mediaType : defaultDownloadOptions.mediaType,
    quality: validQualities.has(quality) ? quality : defaultDownloadOptions.quality,
    urlType: validUrlTypes.has(urlType) ? urlType : defaultDownloadOptions.urlType,
    destinationPath: normalizeDestinationPath(options.destinationPath),
  };
}

function normalizeQueueItem(item) {
  if (!item || typeof item.url !== 'string') {
    return null;
  }

  const status = validStatuses.has(item.status) ? item.status : 'pending';
  const options = normalizeDownloadOptions(item);

  return {
    url: item.url.trim(),
    status: status === 'downloading' ? 'pending' : status,
    mediaType: options.mediaType,
    quality: options.quality,
    urlType: options.urlType,
    destinationPath: options.destinationPath,
  };
}

function ensureStorage() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(defaultOutputDir(), { recursive: true });
  ensureJsonFile(queueFile);
  ensureJsonFile(historyFile);

  const storedQueue = readJsonFile(queueFile);
  const storedHistory = readJsonFile(historyFile);

  queue = (Array.isArray(storedQueue) ? storedQueue : [])
    .map(normalizeQueueItem)
    .filter((item) => item && item.url);
  history = Array.isArray(storedHistory) ? storedHistory : [];

  saveQueue();
  saveHistory();
}

function saveQueue() {
  writeJsonFile(queueFile, queue);
}

function saveHistory() {
  writeJsonFile(historyFile, history);
}

function queueSnapshot() {
  return queue.map((item) => ({
    url: item.url,
    status: item.status,
    mediaType: item.mediaType,
    quality: item.quality,
    urlType: item.urlType,
    destinationPath: item.destinationPath,
  }));
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function sendQueueUpdate() {
  sendToRenderer('queue-updated', queueSnapshot());
}

function sendStatusUpdate(index, item) {
  if (!item) {
    return;
  }

  sendToRenderer('download-status-update', {
    index,
    url: item.url,
    status: item.status,
    mediaType: item.mediaType,
    quality: item.quality,
    urlType: item.urlType,
    destinationPath: item.destinationPath,
  });
}

function logToRenderer(message) {
  sendToRenderer('download-log', {
    message,
    timestamp: new Date().toISOString(),
  });
}

function appendHistory(item) {
  history.push({
    url: item.url,
    status: 'done',
    mediaType: item.mediaType,
    quality: item.quality,
    urlType: item.urlType,
    destinationPath: item.destinationPath,
    completedAt: new Date().toISOString(),
  });
  saveHistory();
}

function addUrls(payload) {
  const incoming = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.urls)
      ? payload.urls
      : String(payload || '').split(/\r?\n/);
  const options = normalizeDownloadOptions(payload?.options || payload);
  let added = 0;

  incoming
    .map((url) => url.trim())
    .filter(Boolean)
    .forEach((url) => {
      const alreadyQueued = queue.some((item) => (
        item.url === url
        && item.mediaType === options.mediaType
        && item.quality === options.quality
        && item.urlType === options.urlType
        && normalizeDestinationPath(item.destinationPath) === options.destinationPath
      ));

      if (!alreadyQueued) {
        queue.push({
          url,
          status: 'pending',
          mediaType: options.mediaType,
          quality: options.quality,
          urlType: options.urlType,
          destinationPath: options.destinationPath,
        });
        added += 1;
      }
    });

  if (added > 0) {
    saveQueue();
    logToRenderer(`Added ${added} URL${added === 1 ? '' : 's'} to the queue.`);
    sendQueueUpdate();
  }

  return queueSnapshot();
}

function clearQueue() {
  if (activeDownloads.size > 0) {
    stopRequested = true;
    stopActiveDownloads();
  }

  queue = [];
  isRunning = false;
  saveQueue();
  logToRenderer('Queue cleared.');
  sendQueueUpdate();

  return queueSnapshot();
}

function handleYtdlpOutput(chunk, label) {
  String(chunk)
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => logToRenderer(`${label} ${line}`));
}

function stopProcess(childProcess) {
  if (!childProcess) {
    return false;
  }

  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(childProcess.pid), '/T', '/F'], {
      windowsHide: true,
    });

    killer.on('error', () => {
      if (!childProcess.killed) {
        childProcess.kill();
      }
    });
  } else {
    childProcess.kill('SIGTERM');
  }

  return true;
}

function stopActiveDownloads() {
  activeDownloads.forEach((childProcess) => stopProcess(childProcess));
}

function finalizeCurrentItem(index, status, message) {
  const item = queue[index];
  if (!item) {
    return;
  }

  item.status = status;
  saveQueue();
  sendStatusUpdate(index, item);
  sendQueueUpdate();

  if (message) {
    logToRenderer(message);
  }

  if (status === 'done') {
    appendHistory(item);
  }
}

function qualityHeight(quality) {
  return Number.parseInt(quality, 10);
}

function buildOutputTemplate(item) {
  const selectedDestination = normalizeDestinationPath(item.destinationPath);
  const outputDir = selectedDestination || defaultOutputDir();

  fs.mkdirSync(outputDir, { recursive: true });

  if (selectedDestination || item.urlType === 'video') {
    return path.join(outputDir, '%(title)s.%(ext)s');
  }

  const folderName = item.urlType === 'channel' ? '%(channel)s' : '%(playlist_title)s';
  return path.join(outputDir, folderName, '%(title)s.%(ext)s');
}

function buildYtdlpArgs(item, outputTemplate = buildOutputTemplate(item)) {
  const args = ['--newline'];

  if (item.mediaType === 'audio') {
    args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else {
    const height = qualityHeight(item.quality);
    args.push(
      '-f',
      `bestvideo[height<=${height}]+bestaudio/best[height<=${height}]/best`,
      '--merge-output-format',
      'mp4',
    );
  }

  args.push('-o', outputTemplate);

  if (item.urlType === 'video') {
    args.push('--no-playlist');
  } else {
    args.push('--yes-playlist');
  }

  args.push(item.url);
  return args;
}

function startQueueItem(index) {
  const item = queue[index];
  if (!item) {
    return;
  }

  item.status = 'downloading';
  saveQueue();
  sendStatusUpdate(index, item);
  sendQueueUpdate();

  const label = `#${index + 1}`;
  const outputTemplate = buildOutputTemplate(item);
  const args = buildYtdlpArgs(item, outputTemplate);
  logToRenderer(
    `${label} Starting ${item.mediaType} download (${item.quality}, ${item.urlType}): ${item.url}`,
  );
  logToRenderer(`${label} Saving to: ${outputTemplate}`);

  let childProcess;
  let finalized = false;

  function finalizeOnce(status, message, shouldContinue) {
    if (finalized) {
      return;
    }

    finalized = true;
    activeDownloads.delete(index);
    finalizeCurrentItem(index, status, message);

    if (shouldContinue && !stopRequested) {
      processQueue();
      return;
    }

    if (activeDownloads.size === 0) {
      isRunning = false;
      stopRequested = false;
      sendQueueUpdate();
    }
  }

  try {
    childProcess = spawn('yt-dlp', args, {
      cwd: __dirname,
      windowsHide: true,
    });
  } catch (error) {
    finalizeOnce('failed', `${label} Could not start yt-dlp: ${error.message}`, false);
    return;
  }

  activeDownloads.set(index, childProcess);

  childProcess.stdout.on('data', (chunk) => handleYtdlpOutput(chunk, label));
  childProcess.stderr.on('data', (chunk) => handleYtdlpOutput(chunk, label));

  childProcess.on('error', (error) => {
    if (error.code === 'ENOENT') {
      finalizeOnce(
        'failed',
        `${label} yt-dlp was not found in PATH. Install it or add it to PATH, then restart the app.`,
        false,
      );
      return;
    }

    finalizeOnce('failed', `${label} yt-dlp failed to start: ${error.message}`, true);
  });

  childProcess.on('close', (code, signal) => {
    if (finalized) {
      return;
    }

    if (stopRequested) {
      finalizeOnce('pending', `${label} Download stopped. Item returned to pending.`, false);
      return;
    }

    if (code === 0) {
      finalizeOnce('done', `${label} Finished download: ${item.url}`, true);
      return;
    }

    const exitDetail = signal ? `signal ${signal}` : `exit code ${code}`;
    finalizeOnce('failed', `${label} Download failed (${exitDetail}): ${item.url}`, true);
  });
}

function processQueue() {
  if (!isRunning || stopRequested) {
    return;
  }

  while (activeDownloads.size < maxConcurrentDownloads) {
    const index = queue.findIndex((item) => item.status === 'pending');
    if (index === -1) {
      break;
    }

    startQueueItem(index);
  }

  const hasPending = queue.some((item) => item.status === 'pending');
  if (!hasPending && activeDownloads.size === 0) {
    isRunning = false;
    logToRenderer('Queue complete.');
    sendQueueUpdate();
  }
}

function startDownloads() {
  if (isRunning) {
    logToRenderer('A download is already running.');
    return;
  }

  const hasPending = queue.some((item) => item.status === 'pending');
  if (!hasPending) {
    logToRenderer('No pending URLs in the queue.');
    return;
  }

  isRunning = true;
  stopRequested = false;
  logToRenderer(`Starting queue with up to ${maxConcurrentDownloads} downloads at once.`);
  processQueue();
}

function stopDownloads() {
  if (activeDownloads.size === 0) {
    isRunning = false;
    stopRequested = false;
    logToRenderer('No active download to stop.');
    return;
  }

  stopRequested = true;
  logToRenderer(`Stopping ${activeDownloads.size} active download${activeDownloads.size === 1 ? '' : 's'}...`);
  stopActiveDownloads();
}

async function selectDestination() {
  fs.mkdirSync(defaultOutputDir(), { recursive: true });

  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose download destination',
    defaultPath: defaultOutputDir(),
    properties: ['openDirectory', 'createDirectory'],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  return result.filePaths[0];
}

app.whenReady().then(() => {
  ensureStorage();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (activeDownloads.size > 0) {
    stopRequested = true;
    stopActiveDownloads();
  }
});

ipcMain.handle('get-queue', () => queueSnapshot());
ipcMain.handle('add-urls', (_event, urls) => addUrls(urls));
ipcMain.handle('clear-queue', () => clearQueue());
ipcMain.handle('get-default-destination', () => defaultOutputDir());
ipcMain.handle('select-destination', selectDestination);
ipcMain.on('start-download', startDownloads);
ipcMain.on('stop-download', stopDownloads);
