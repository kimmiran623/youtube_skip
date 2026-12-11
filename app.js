import { MAX_RANGES, videoId, parseTime, formatTime, mergeRanges, readShare, shareLink } from './core.mjs';

const el = id => document.getElementById(id);
const tell = (id, message = '', error = false) => {
  const node = el(id);
  node.textContent = message;
  node.hidden = !message;
  node.dataset.error = String(error);
};

let player;
let api;
let ready = false;
let generation = 0;
let currentId;
let duration = 0;
let ranges = [];
let editing = null;
let viewer = false;
let pendingSkip;
let skipStatus;
let playerTimeout;
const libraryKey = 'youtube-skip.library.v1';
let savedId = null;
let savedVideos = [];

function getApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (api) return api;
  api = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(fail, 12000);
    function fail() {
      clearTimeout(timer);
      script.remove();
      reject(new Error('YouTube 플레이어에 연결할 수 없습니다. 인터넷 연결을 확인하고 다시 시도하세요.'));
    }
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      resolve(window.YT);
    };
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = fail;
    document.head.append(script);
  }).catch(error => {
    api = undefined;
    throw error;
  });
  return api;
}

function updateTimeline() {
  const timeline = el('timeline');
  timeline.hidden = !duration;
  if (!duration) return;
  const track = el('track');
  el('total').textContent = '전체 ' + formatTime(duration);
  el('end-label').textContent = formatTime(duration);
  const description = ranges.map(([start, end]) => formatTime(start) + '부터 ' + formatTime(end) + '까지');
  track.setAttribute('aria-label', description.length ? '제외 구간 ' + description.join(', ') : '영상 전체 유지');
  track.replaceChildren(...ranges.map(([start, end]) => {
    const segment = document.createElement('span');
    segment.style.left = (start / duration * 100) + '%';
    segment.style.width = ((end - start) / duration * 100) + '%';
    segment.title = formatTime(start) + ' – ' + formatTime(end);
    return segment;
  }));
}

function resetRangeForm() {
  editing = null;
  el('range-form').reset();
  el('save-range').textContent = '구간 추가';
  el('cancel').hidden = true;
  tell('range-error');
}

function beginEdit(index) {
  editing = index;
  const [start, end] = ranges[index];
  el('start').value = formatTime(start);
  el('end').value = formatTime(end);
  el('save-range').textContent = '수정 저장';
  el('cancel').hidden = false;
  tell('range-error');
  el('start').focus();
}

function updateSettings() {
  updateTimeline();
  if (viewer) return;
  el('count').textContent = ranges.length + '개';
  el('empty-ranges').hidden = ranges.length > 0;
  el('ranges').replaceChildren(...ranges.map(([start, end], index) => {
    const item = document.createElement('li');
    const label = document.createElement('span');
    const buttons = document.createElement('div');
    label.textContent = formatTime(start) + ' – ' + formatTime(end);
    buttons.className = 'row';
    for (const [name, action] of [
      ['수정', () => beginEdit(index)],
      ['삭제', () => {
        ranges.splice(index, 1);
        resetRangeForm();
        updateSettings();
        (el('ranges').children[index]?.querySelector('button') ?? el('start')).focus();
      }]
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = name;
      button.setAttribute('aria-label', label.textContent + ' ' + name);
      button.onclick = action;
      buttons.append(button);
    }
    item.append(label, buttons);
    return item;
  }));
  el('save-range').disabled = !duration;
  el('copy').disabled = !duration;
  el('save-video').disabled = !duration;
  el('save-new').disabled = !duration;
  el('share-url').value = duration ? shareLink(location.href, currentId, ranges) : '';
  tell('copy-status');
}

function syncPlayback() {
  if (!ready) return;
  const state = player.getPlayerState();
  const length = player.getDuration();
  if (!duration && Number.isFinite(length) && length > 0) {
    duration = length;
    const fits = ranges.filter(([, end]) => end <= duration);
    if (fits.length !== ranges.length) {
      ranges = fits;
      tell('player-message', '영상 길이를 초과한 공유 구간을 제외했습니다.', true);
    } else {
      tell('player-message');
    }
    updateSettings();
  }
  // The public player reports no seek event. Sample both playing and paused positions.
  if (!duration || length !== duration || ![1, 2].includes(state)) return;
  const current = player.getCurrentTime();
  if (!Number.isFinite(current)) return;
  if (pendingSkip) {
    const { range, from, previousTime, previousSample, jumped } = pendingSkip;
    const [start, end] = range;
    if (!ranges.includes(range) || current < start - 0.25) {
      pendingSkip = undefined;
    } else {
      const now = performance.now();
      const playbackAdvance = (now - previousSample) / 1000 * player.getPlaybackRate();
      pendingSkip.jumped = jumped || current - previousTime > playbackAdvance + 0.25;
      pendingSkip.previousTime = current;
      pendingSkip.previousSample = now;
      // While the player seeks or plays from an earlier keyframe, keep this request active.
      if (current < end) return;
      if (pendingSkip.jumped) showSkipStatus(Math.max(1, Math.round(end - from)));
      pendingSkip = undefined;
    }
  }
  const range = ranges.find(([start, end]) => start <= current && current < end);
  if (!range) return;
  pendingSkip = {
    range, from: current, previousTime: current, previousSample: performance.now(), jumped: false,
  };
  player.seekTo(range[1], true);
}

function showSkipStatus(seconds) {
  if (!skipStatus) {
    skipStatus = document.createElement('p');
    skipStatus.setAttribute('role', 'status');
    el('stage').after(skipStatus);
  }
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  const parts = [];
  if (minutes) parts.push(minutes + '분');
  if (remainder) parts.push(remainder + '초');
  skipStatus.textContent = parts.join(' ') + ' 건너뜀';
}

const playerErrors = {
  2: '영상 ID가 올바르지 않습니다. 유튜브 링크를 확인하세요.',
  5: '이 브라우저에서 영상을 재생할 수 없습니다. YouTube에서 열어보세요.',
  100: '삭제되었거나 비공개인 영상입니다.',
  101: '영상 제공자가 외부 사이트 재생을 제한했습니다. YouTube에서 열어보세요.',
  150: '영상 제공자가 외부 사이트 재생을 제한했습니다. YouTube에서 열어보세요.',
  153: 'YouTube가 이 페이지를 식별하지 못했습니다. HTTP 서버 또는 GitHub Pages에서 열고 브라우저의 추적 차단 설정을 확인하세요.'
};

async function loadVideo(id, sharedRanges = [], saved = null) {
  const request = ++generation;
  ready = false;
  clearTimeout(playerTimeout);
  player?.destroy();
  player = undefined;
  currentId = id;
  duration = 0;
  pendingSkip = undefined;
  if (skipStatus) skipStatus.textContent = '';
  ranges = sharedRanges;
  savedId = saved?.key ?? null;
  el('saved-name').value = saved?.name ?? '';
  updateSaveLabel();
  resetRangeForm();
  updateSettings();
  el('youtube-link').href = 'https://www.youtube.com/watch?v=' + id;
  el('youtube-link').hidden = false;
  const mount = document.createElement('div');
  el('stage').replaceChildren(mount);
  tell('player-message', 'YouTube 플레이어를 불러오는 중…');
  try {
    const yt = await getApi();
    if (request !== generation) return;
    playerTimeout = setTimeout(() => {
      if (request === generation && !ready) tell('player-message', '플레이어 응답이 지연되고 있습니다. 페이지를 새로고침하거나 YouTube에서 열어보세요.', true);
    }, 12000);
    player = new yt.Player(mount, {
      videoId: id,
      playerVars: { origin: location.origin, playsinline: 1, hl: 'ko' },
      events: {
        onReady(event) {
          if (request !== generation) return;
          clearTimeout(playerTimeout);
          event.target.getIframe().title = '유튜브 영상 플레이어';
          ready = true;
          tell('player-message', '재생을 시작하면 영상 길이를 확인할 수 있습니다.');
          syncPlayback();
        },
        onStateChange() { if (request === generation) syncPlayback(); },
        onError(event) {
          if (request !== generation) return;
          clearTimeout(playerTimeout);
          ready = false;
          duration = 0;
          updateSettings();
          tell('player-message', playerErrors[event.data] || '영상을 재생할 수 없습니다. YouTube에서 열어보세요.', true);
        }
      }
    });
  } catch (error) {
    if (request === generation) {
      clearTimeout(playerTimeout);
      tell('player-message', error.message || '플레이어를 불러오지 못했습니다.', true);
    }
  }
}

el('video-form').addEventListener('submit', event => {
  event.preventDefault();
  const id = videoId(el('video-url').value);
  if (!id) {
    tell('video-error', '올바른 유튜브 영상 URL을 입력하세요.');
    el('video-url').focus();
    return;
  }
  tell('video-error');
  if (id === currentId && ready) return;
  const sameVideo = id === currentId;
  const draft = el('saved-name').value;
  const previousEntry = sameVideo ? savedVideos.find(entry => entry.key === savedId) : null;
  const keepTitle = !savedId || sameVideo;
  tell('library-status');
  loadVideo(id, sameVideo ? ranges : [], previousEntry);
  if (keepTitle) el('saved-name').value = draft;
});
el('video-url').addEventListener('input', () => tell('video-error'));

el('range-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!duration) return;
  const start = parseTime(el('start').value);
  const end = parseTime(el('end').value);
  if (start === null || end === null) return tell('range-error', '시간을 00:30 또는 01:02:30처럼 입력하세요.');
  if (start >= end) return tell('range-error', '종료 시간은 시작 시간보다 나중이어야 합니다.');
  if (end > duration) return tell('range-error', '종료 시간이 영상 길이를 초과합니다.');
  const next = mergeRanges([...ranges.filter((_, index) => index !== editing), [start, end]]);
  if (next.length > MAX_RANGES) return tell('range-error', '제외 구간은 최대 ' + MAX_RANGES + '개까지 추가할 수 있습니다.');
  ranges = next;
  resetRangeForm();
  updateSettings();
  syncPlayback();
  el('start').focus();
});
el('cancel').onclick = () => { resetRangeForm(); el('start').focus(); };

el('copy').onclick = async () => {
  const input = el('share-url');
  const link = input.value;
  try {
    await navigator.clipboard.writeText(link);
    if (input.value === link) tell('copy-status', '공유 링크를 복사했습니다.');
  } catch {
    if (input.value !== link) return;
    input.focus();
    input.select();
    tell('copy-status', '자동 복사가 제한되었습니다. 선택된 링크를 직접 복사하세요.');
  }
};

function updateSaveLabel() {
  el('save-video').title = savedId ? '저장한 항목 업데이트' : '목록에 저장';
  el('save-new').hidden = !savedId;
}

function renderLibrary() {
  el('library-empty').hidden = savedVideos.length > 0;
  el('saved-videos').replaceChildren(...savedVideos.map(entry => {
    const item = document.createElement('li');
    const label = document.createElement('span');
    const details = document.createElement('small');
    const buttons = document.createElement('div');
    label.textContent = entry.name;
    details.textContent = entry.id + ' · 제외 구간 ' + entry.ranges.length + '개';
    label.append(details);
    buttons.className = 'row';
    for (const [name, action] of [
      ['편집', () => openSettings(entry, entry)],
      ['삭제', () => {
        if (!persistLibrary(savedVideos.filter(video => video.key !== entry.key))) return;
        if (savedId === entry.key) {
          savedId = null;
          updateSaveLabel();
        }
        tell('library-status', '목록에서 삭제했습니다.');
        el('saved-name').focus();
      }]
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = name;
      button.setAttribute('aria-label', entry.name + ' ' + name);
      button.onclick = action;
      buttons.append(button);
    }
    item.append(label, buttons);
    return item;
  }));
}

function persistLibrary(next) {
  try {
    localStorage.setItem(libraryKey, JSON.stringify(next));
  } catch {
    tell('library-status', '이 브라우저에 저장할 수 없습니다. 브라우저 설정이나 저장 공간을 확인하세요.', true);
    return false;
  }
  savedVideos = next;
  renderLibrary();
  return true;
}

function saveSettings(asNew = false) {
  if (!duration || viewer) return;
  const key = (!asNew && savedId) || crypto.randomUUID();
  const name = el('saved-name').value.trim() || '유튜브 영상 ' + currentId;
  const entry = { key, name, id: currentId, ranges };
  if (!persistLibrary([entry, ...savedVideos.filter(video => video.key !== key)])) return;
  savedId = key;
  el('saved-name').value = name;
  updateSaveLabel();
  tell('library-status', '영상과 제외 구간을 저장했습니다.');
}

function openSettings(settings, saved = null) {
  el('video-url').value = 'https://www.youtube.com/watch?v=' + settings.id;
  tell('video-error');
  tell('library-status');
  loadVideo(settings.id, settings.ranges.map(range => [...range]), saved);
  el('video-url').focus();
}

el('save-form').addEventListener('submit', event => {
  event.preventDefault();
  saveSettings();
});
el('save-new').onclick = () => saveSettings(true);
el('import-form').addEventListener('submit', event => {
  event.preventDefault();
  let settings;
  try {
    const url = new URL(el('import-url').value.trim());
    if (['https:', 'http:'].includes(url.protocol) && !videoId(url.href)) {
      settings = readShare(url.href);
    }
  } catch {
    // Show the same validation feedback for missing and malformed parameters.
  }
  if (!settings) return tell('import-error', '올바른 구간컷 공유 링크를 입력하세요.');
  tell('import-error');
  openSettings(settings);
  el('import-form').reset();
});

function loadLibrary() {
  try {
    const stored = JSON.parse(localStorage.getItem(libraryKey) ?? '[]');
    if (Array.isArray(stored)) {
      savedVideos = stored.flatMap(entry => {
        try {
          if (typeof entry.key !== 'string' || typeof entry.name !== 'string') return [];
          const settings = readShare(shareLink(location.href, entry.id, entry.ranges));
          return [{ key: entry.key, name: entry.name, ...settings }];
        } catch {
          return [];
        }
      });
    }
  } catch {
    tell('library-status', '저장한 영상 목록을 읽을 수 없습니다.', true);
  }
  renderLibrary();
}

function showViewer(id) {
  viewer = true;
  document.body.classList.add('viewer');
  el('video-form').hidden = true;
  el('video-controls').hidden = true;
  el('editor').hidden = true;
  el('library').hidden = true;
  el('edit-link').hidden = false;
  if (id) el('edit-link').textContent = '내 구간 만들기';
  el('title').textContent = '공유 영상';
  el('subtitle').hidden = true;
  el('preview-title').textContent = '영상 시청';
}

try {
  const shared = readShare(location.href);
  if (shared) {
    showViewer(shared.id);
    loadVideo(shared.id, shared.ranges);
  }
} catch {
  showViewer();
  el('stage').hidden = true;
  tell('player-message', '공유 링크가 올바르지 않습니다. 보낸 사람에게 링크를 다시 요청하세요.', true);
}
setInterval(syncPlayback, 125);
if (!viewer) {
  loadLibrary();
  window.addEventListener('storage', event => {
    if (event.key !== libraryKey && event.key !== null) return;
    loadLibrary();
    if (!savedVideos.some(entry => entry.key === savedId)) {
      savedId = null;
      updateSaveLabel();
    }
  });
}

