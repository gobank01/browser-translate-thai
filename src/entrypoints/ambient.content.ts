import { startAmbientLight } from './content/ambient/ambientLight';
import { StorageClient } from '~/storage/client';
import type { AppData } from '~/storage/schema';

/**
 * Ambient light around the YouTube player (Settings › Subtitles › Ambient
 * light). Top frame only: an embedded player has no page around it to light.
 */
export default defineContentScript({
  matches: ['*://www.youtube.com/*'],
  runAt: 'document_idle',
  async main() {
    let stop: (() => void) | null = null;
    const apply = (on: boolean) => {
      if (on && !stop) stop = startAmbientLight();
      else if (!on && stop) { stop(); stop = null; }
    };
    const data = await new StorageClient().loadAppData();
    apply(data.settings.ambientLight !== false);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const next = changes['app:data']?.newValue as AppData | undefined;
      if (next?.settings) apply(next.settings.ambientLight !== false);
    });
  },
});
