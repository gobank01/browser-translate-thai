import { describe, expect, it } from 'vitest';
import { blurFor, sampleLayout, startAmbientLight } from './ambientLight';

describe('ambient light', () => {
  it('blurs a bigger player more, within limits', () => {
    expect(blurFor(200)).toBe(24);
    expect(blurFor(800)).toBe(44);
    expect(blurFor(4000)).toBe(90);
  });

  it('maps the video into a page-wide sample, leaving room on the right to fill', () => {
    // Default layout: an 815×459 player at x=16 on a 1200 px wide page.
    const out = sampleLayout({ left: 16, width: 815, height: 459 }, 1200);
    expect(out.width).toBe(71);
    expect(out.x).toBe(1);
    expect(out.x + out.w).toBeLessThan(out.width);
    // Theatre: the video spans the page.
    expect(sampleLayout({ left: 0, width: 1200, height: 675 }, 1200)).toEqual({ width: 48, x: 0, w: 48 });
  });

  it('a new copy stops the older one, so the glow is never doubled', () => {
    const stopOld = startAmbientLight(document);
    const stopNew = startAmbientLight(document);
    expect(document.querySelectorAll('#bt-ambient-style')).toHaveLength(1);
    stopOld(); // already stopped by the takeover: a no-op
    expect(document.documentElement.hasAttribute('bt-ambient-on')).toBe(true);
    stopNew();
    expect(document.documentElement.hasAttribute('bt-ambient-on')).toBe(false);
    expect(document.getElementById('bt-ambient-style')).toBeNull();
  });
});
