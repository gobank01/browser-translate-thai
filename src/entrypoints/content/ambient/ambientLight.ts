/**
 * Ambient light for YouTube: a soft glow around the player in the colours at
 * the edge of the picture, the way a TV with back-lighting looks.
 *
 * How it works, and why it stays cheap:
 * - Each new video frame (requestVideoFrameCallback, so nothing runs while the
 *   video is paused or the tab is hidden) is drawn into a tiny canvas, 27 px
 *   high and as wide as the page at that scale, at most ~20 times a second. Shrinking a frame that far is a single GPU copy;
 *   no pixel is ever read back, so a cross-origin video works too.
 *   The video lands where it sits on the page; the space beside it (the
 *   recommendations column) is filled by stretching the picture's edge colours.
 * - The browser scales that canvas to the page width and blurs it with a CSS
 *   filter, which the compositor does on the GPU.
 * - The glow sits behind the whole page, so the player (with our subtitles and
 *   dub controls), titles and thumbnails all paint on top of it, and it takes
 *   no clicks (`pointer-events: none`).
 * - Fullscreen, the miniplayer and pages that are not a watch page get no glow.
 *   YouTube's built-in "Ambient mode" is hidden while ours runs so the two do
 *   not stack.
 */

const ROOT_ID = 'bt-ambient';
const STYLE_ID = 'bt-ambient-style';
const ON_ATTR = 'bt-ambient-on';
/** Sample height: enough for the colours at each edge, nothing to compute. */
export const SAMPLE_H = 27;
/** About 20 redraws a second: a glow needs no more, and it halves the work at 60 fps. */
export const MIN_FRAME_GAP_MS = 50;
const LAYOUT_EVERY_MS = 700;

/*
 * The glow lives at the very back of the page (z-index -1 in the root stacking
 * context), so every piece of YouTube, text included, sits on top of it. That
 * needs the opaque page backgrounds between it and the viewer made clear; the
 * page colour moves to <html> so nothing else changes.
 */
const CSS = `
html[${ON_ATTR}]{background:var(--yt-spec-base-background,#0f0f0f)!important}
html[${ON_ATTR}] body,html[${ON_ATTR}] ytd-app,html[${ON_ATTR}] #full-bleed-container{background:transparent!important}
html[${ON_ATTR}] #cinematics{display:none!important}
#${ROOT_ID}{position:absolute;left:0;pointer-events:none;z-index:-1;opacity:0;transition:opacity .8s ease}
#${ROOT_ID}[data-live]{opacity:1}
#${ROOT_ID} canvas{display:block;width:100%;height:100%;transform:scale(1,1.4);
  filter:blur(var(--bt-ambient-blur,48px)) saturate(1.4) brightness(.78)}
html:not([dark]) #${ROOT_ID} canvas{opacity:.5}
`;

/** Blur grows with the player so a big theatre view gets a wide, even glow. */
export function blurFor(width: number): number {
  return Math.round(Math.min(90, Math.max(24, width * 0.055)));
}

/**
 * The sample canvas spans the page width at the video's aspect, and the video
 * lands in it where it sits on the page; the rest is filled from its edges.
 */
export function sampleLayout(video: { left: number; width: number; height: number }, pageWidth: number) {
  const width = Math.min(240, Math.max(48, Math.round(SAMPLE_H * pageWidth / Math.max(1, video.height))));
  const x = Math.max(0, Math.round(video.left / pageWidth * width));
  const w = Math.max(1, Math.min(width - x, Math.round(video.width / pageWidth * width)));
  return { width, x, w };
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
  canvas.width = 48;
  canvas.height = SAMPLE_H;
  let slot = { width: 48, x: 0, w: 48 };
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
      const { width, x, w } = slot;
      ctx.drawImage(video, x, 0, w, SAMPLE_H);
      // Beside the video: stretch its outermost columns to the page edges.
      if (x > 0) ctx.drawImage(canvas, x, 0, 1, SAMPLE_H, 0, 0, x, SAMPLE_H);
      if (x + w < width) ctx.drawImage(canvas, x + w - 1, 0, 1, SAMPLE_H, x + w, 0, width - x - w, SAMPLE_H);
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
    const vr = found?.video.getBoundingClientRect();
    if (!found || !vr || vr.width < 50 || vr.height < 50 || !doc.body) { hide(); return; }
    if (root.parentElement !== doc.body) doc.body.append(root);
    const pageWidth = doc.documentElement.clientWidth || win.innerWidth;
    const next = sampleLayout(vr, pageWidth);
    if (next.width !== slot.width || next.x !== slot.x || next.w !== slot.w) {
      slot = next;
      canvas.width = next.width; // clears it: draw the frame on screen again
      draw();
    }
    root.style.top = `${Math.round(vr.top + win.scrollY)}px`;
    root.style.width = `${pageWidth}px`;
    root.style.height = `${Math.round(vr.height)}px`;
    root.style.setProperty('--bt-ambient-blur', `${blurFor(vr.width)}px`);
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
