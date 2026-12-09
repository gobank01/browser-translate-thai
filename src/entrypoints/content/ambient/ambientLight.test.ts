import { describe, expect, it } from 'vitest';
import { blurFor, boxWithin } from './ambientLight';

describe('ambient light', () => {
  it('blurs a bigger player more, within limits', () => {
    expect(blurFor(200)).toBe(24);
    expect(blurFor(800)).toBe(44);
    expect(blurFor(4000)).toBe(90);
  });

  it('places the glow over the video, relative to its container', () => {
    const video = new DOMRect(116, 168.4, 815.25, 458.6);
    const parent = new DOMRect(100, 100, 1000, 600);
    expect(boxWithin(video, parent)).toEqual({ left: 16, top: 68, width: 815, height: 459 });
  });
});
