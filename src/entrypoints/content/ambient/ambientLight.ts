/**
 * Ambient light for YouTube: a soft glow around the player in the colours at
 * the edge of the picture, the way a TV with back-lighting looks.
 *
 * How it works, and why it stays cheap:
 * - Each new video frame (requestVideoFrameCallback, so nothing runs while the
 *   video is paused or the tab is hidden) is drawn into a tiny 48×27 canvas, at
 *   most ~20 times a second. Shrinking a frame that far is a single GPU copy;
 *   no pixel is ever read back, so a cross-origin video works too.
 * - The browser scales that canvas up to the player's size and blurs it with a
 *   CSS filter, which the compositor does on the GPU. The glow is the blurred
 *   picture showing past the player's edges.
 * - The glow sits right before the player in YouTube's own layout, so the
 *   player (and our subtitles and dub controls inside it) always paints on top,
 *   and it takes no clicks (`pointer-events: none`).
 * - Fullscreen, the miniplayer and pages that are not a watch page get no glow.
 *   YouTube's built-in "Ambient mode" is hidden while ours runs so the two do
 *   not stack.
 */

const ROOT_ID = 'bt-ambient';
const STYLE_ID = 'bt-ambient-style';
const ON_ATTR = 'bt-ambient-on';
/** Sample size: enough for the colours at each edge, nothing to compute. */
export const SAMPLE_W = 48;
export const SAMPLE_H = 27;
/** About 20 redraws a second: a glow needs no more, and it halves the work at 60 fps. */
export const MIN_FRAME_GAP_MS = 50;
const LAYOUT_EVERY_MS = 700;

const CSS = `
#${ROOT_ID}{position:absolute;pointer-events:none;z-index:auto;opacity:0;transition:opacity .8s ease}
#${ROOT_ID}[data-live]{opacity:1}
#${ROOT_ID} canvas{display:block;width:100%;height:100%;transform:scale(1.3,1.35);
  filter:blur(var(--bt-ambient-blur,48px)) saturate(1.35) brightness(1.15);opacity:1}
html:not([dark]) #${ROOT_ID} canvas{opacity:.55}
html[${ON_ATTR}] #cinematics{display:none!important}
`;

/** Blur grows with the player so a big theatre view gets a wide, even glow. */
export function blurFor(width: number): number {
  return Math.round(Math.min(90, Math.max(24, width * 0.055)));
}

/** Where to draw the glow: the video's box, relative to the element it is placed in. */
export function boxWithin(video: DOMRectReadOnly, parent: DOMRectReadOnly) {
  return {
    left: Math.round(video.left - parent.left),
    top: Math.round(video.top - parent.top),
    width: Math.round(video.width),
    height: Math.round(video.height),
  };
}

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

/** The main watch-page video and the player box it lives in, or null. */
function findPlayer(doc: Document): { video: FrameVideo; host: HTMLElement } | null {
  const flexy = doc.querySelector('ytd-watch-flexy');
  if (!flexy || flexy.hasAttribute('hidden')) return null;
  const video = flexy.querySelector<FrameVideo>('#movie_player video.html5-main-video');
  const host = video?.closest<HTMLElement>('#player-container');
  if (!video || !host?.parentElement) return null;
  return { video, host };
}

/** Fired by each new copy so an older one (left by a reload or update) stops. */
const TAKEOVER_EVENT = 'bt-ambient-takeover';

export function startAmbientLight(doc: Document = document): () => void {
  const win = doc.defaultView ?? window;
  win.dispatchEvent(new Event(TAKEOVER_EVENT));
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  (doc.head ?? doc.documentElement).append(style);
  doc.documentElement.setAttribute(ON_ATTR, '');

  const root = doc.createElement('div');
  root.id = ROOT_ID;
  root.setAttribute('aria-hidden', 'true');
  const canvas = doc.createElement('canvas');
  canvas.width = SAMPLE_W;
  canvas.height = SAMPLE_H;
  root.append(canvas);
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true } as CanvasRenderingContext2DSettings);

  let video: FrameVideo | null = null;
  let frameId: number | null = null;
  let lastDraw = 0;
  let stopped = false;
  let drewOnce = false;

  const draw = () => {
    if (!video || !ctx || video.readyState < 2) return;
    try {
      ctx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
      lastDraw = performance.now();
      if (!drewOnce) { drewOnce = true; root.toggleAttribute('data-live', true); }
    } catch {
      // A frame that cannot be drawn (switching sources) just keeps the last glow.
    }
  };

  const onFrame = () => {
    frameId = null;
    if (stopped || !video) return;
    if (performance.now() - lastDraw >= MIN_FRAME_GAP_MS) draw();
    listen();
  };

  const listen = () => {
    if (!video || frameId !== null) return;
    if (video.requestVideoFrameCallback) frameId = video.requestVideoFrameCallback(onFrame);
    else frameId = win.requestAnimationFrame(onFrame) as number; // fallback, still throttled above
  };

  const unlisten = () => {
    if (frameId === null || !video) return;
    if (video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(frameId);
    else win.cancelAnimationFrame(frameId);
    frameId = null;
  };

  // Paused or seeked: no new frames arrive, so draw the one on screen.
  const redraw = () => draw();
  const bind = (next: FrameVideo | null) => {
    if (next === video) return;
    unlisten();
    video?.removeEventListener('seeked', redraw);
    video?.removeEventListener('loadeddata', redraw);
    video = next;
    drewOnce = false;
    root.toggleAttribute('data-live', false);
    if (!video) return;
    video.addEventListener('seeked', redraw);
    video.addEventListener('loadeddata', redraw);
    draw();
    listen();
  };

  const hide = () => {
    bind(null);
    root.remove();
  };

  const layout = () => {
    if (stopped) return;
    const found = doc.fullscreenElement ? null : findPlayer(doc);
    if (!found) { hide(); return; }
    const parent = found.host.parentElement!;
    if (root.parentElement !== parent || root.nextElementSibling !== found.host) {
      parent.insertBefore(root, found.host);
    }
    const vr = found.video.getBoundingClientRect();
    if (vr.width < 50 || vr.height < 50) { hide(); return; }
    const box = boxWithin(vr, parent.getBoundingClientRect());
    root.style.left = `${box.left}px`;
    root.style.top = `${box.top}px`;
    root.style.width = `${box.width}px`;
    root.style.height = `${box.height}px`;
    root.style.setProperty('--bt-ambient-blur', `${blurFor(box.width)}px`);
    bind(found.video);
  };

  const timer = win.setInterval(layout, LAYOUT_EVERY_MS);
  const onChange = () => win.setTimeout(layout, 50);
  win.addEventListener('resize', onChange);
  win.addEventListener('yt-navigate-finish', onChange);
  doc.addEventListener('fullscreenchange', onChange);
  layout();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    win.removeEventListener(TAKEOVER_EVENT, stop);
    win.clearInterval(timer);
    win.removeEventListener('resize', onChange);
    win.removeEventListener('yt-navigate-finish', onChange);
    doc.removeEventListener('fullscreenchange', onChange);
    hide();
    style.remove();
    doc.documentElement.removeAttribute(ON_ATTR);
  };
  // Registered after our own takeover event, so only a later copy stops this one.
  win.addEventListener(TAKEOVER_EVENT, stop);
  return stop;
}
