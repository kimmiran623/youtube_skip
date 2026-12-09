export const MAX_RANGES = 50;
export const validId = id => typeof id === 'string' && /^[\w-]{11}$/.test(id);

export function videoId(value) {
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  let id;
  if (url.hostname === 'youtu.be' && parts.length === 1) {
    [id] = parts;
  } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
    'youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(url.hostname)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else if (parts.length === 2 && ['embed', 'shorts', 'live', 'v'].includes(parts[0])) id = parts[1];
  }
  return validId(id) ? id : null;
}

export function parseTime(value) {
  const input = value.trim();
  if (!/^(?:\d{1,6}:)?[0-5]?\d:[0-5]\d$/.test(input)) return null;
  return input.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

export function formatTime(value) {
  const seconds = Math.floor(value);
  const pair = n => String(n).padStart(2, '0');
  const minutes = pair(Math.floor(seconds / 60) % 60);
  const rest = pair(seconds % 60);
  return seconds >= 3600 ? pair(Math.floor(seconds / 3600)) + ':' + minutes + ':' + rest : minutes + ':' + rest;
}

export function mergeRanges(ranges) {
  const merged = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const previous = merged.at(-1);
    if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

export function readShare(href) {
  const { searchParams: params } = new URL(href);
  if (!params.has('v') && !params.has('skip')) return null;
  const id = params.get('v');
  if (!validId(id) || params.getAll('v').length !== 1 || params.getAll('skip').length > 1) throw new Error();
  const encoded = params.get('skip') || '';
  if (!encoded) return { id, ranges: [] };
  if (encoded.length > MAX_RANGES * 21) throw new Error();
  const parts = encoded.split(',');
  if (parts.length > MAX_RANGES) throw new Error();
  const ranges = parts.map(part => {
    if (!/^\d{1,10}-\d{1,10}$/.test(part)) throw new Error();
    const [start, end] = part.split('-').map(Number);
    if (end <= start) throw new Error();
    return [start, end];
  });
  return { id, ranges: mergeRanges(ranges) };
}

export function shareLink(href, id, ranges) {
  const url = new URL(href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('v', id);
  if (ranges.length) url.searchParams.set('skip', ranges.map(range => range.join('-')).join(','));
  return url.href;
}

export function skipTarget(ranges, current) {
  return ranges.find(([start, end]) => start <= current && current < end)?.[1] ?? null;
}

