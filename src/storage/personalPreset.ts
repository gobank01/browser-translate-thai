import type { AppData, EngineRoute } from './schema';
import { CLOUD_VOICES } from '~/core/dub/cloudVoice';

/**
 * A Thai-dub build, made by the setup wizard (`node setup.mjs`), which writes
 * `.env.local` (gitignored, never committed):
 *
 *   WXT_THAI_DUB=1          this build is set up for Thai dubbing
 *   WXT_OPENROUTER_KEY      optional: translate with your own model
 *   WXT_ELEVENLABS_KEY      optional: premium ElevenLabs voices (see cloudVoice.ts)
 *
 * The extension then translates and dubs into Thai straight after Load
 * unpacked — with OpenRouter if a key was given, the free Google service if not.
 *
 * ponytail: only fills what is empty — a key, a route or a language the user
 * set by hand is never overwritten. A build without these is the stock
 * extension.
 */
export const PRESET_MODEL = 'google/gemini-3.1-flash-lite';
/** What PRESET_MODEL used to be; OpenRouter stopped serving it (404, December 2026). */
const RETIRED_MODEL = 'google/gemini-2.5-flash';

export interface PresetEnv {
  WXT_THAI_DUB?: string;
  WXT_OPENROUTER_KEY?: string;
  WXT_ELEVENLABS_KEY?: string;
}

const ENV: PresetEnv = import.meta.env;

/** A Thai-dub build shows Thai only: full pages hide the original text. */
export const PERSONAL_BUILD = Boolean(ENV.WXT_THAI_DUB || ENV.WXT_OPENROUTER_KEY);

/**
 * Bumped when the preset's one-time defaults change, so a store that already
 * took an older preset gets the new defaults once — and can change them after.
 */
const PRESET_VERSION = 7;

export function applyPersonalPreset(data: AppData, env: PresetEnv = ENV): AppData {
  const key = env.WXT_OPENROUTER_KEY;
  if (!key && !env.WXT_THAI_DUB) return data;
  if (key) data = withoutRetiredModel(data);
  const engines = data.settings.engines;
  const needsRoutes = !engines.selection || !engines.fullPage || !engines.subtitle;
  const needsDefaults = (data.settings.personalPreset ?? 0) < PRESET_VERSION;

  let providers = data.providers;
  let route: EngineRoute;
  if (key) {
    const row = providers.openrouter;
    route = { provider: 'openrouter', model: PRESET_MODEL };
    // A new preset version also brings the key this build was made with.
    if (!row.apiKey || (needsDefaults && row.apiKey !== key)) {
      providers = {
        ...providers,
        openrouter: {
          ...row,
          apiKey: key,
          model: row.model || PRESET_MODEL,
          models: row.models.includes(PRESET_MODEL) ? row.models : [PRESET_MODEL, ...row.models],
          enabled: true,
        },
      };
    }
  } else {
    // No key: the free Google service, switched on.
    route = { provider: 'google' };
    if (needsRoutes && !providers.google.enabled) {
      providers = { ...providers, google: { ...providers.google, enabled: true } };
    }
  }
  if (providers === data.providers && !needsRoutes && !needsDefaults) return data;

  const firstVoice = CLOUD_VOICES[0];
  return {
    ...data,
    providers,
    settings: {
      ...data.settings,
      engines: {
        selection: engines.selection ?? route,
        fullPage: engines.fullPage ?? route,
        subtitle: engines.subtitle ?? route,
      },
      // Once per preset version: Thai everywhere, Thai-only subtitles, auto dub.
      ...(needsDefaults && {
        targetLanguage: 'th',
        uiLanguage: 'th' as const,
        subtitleStyle: { ...data.settings.subtitleStyle, displayMode: 'translationOnly' as const },
        personalPreset: PRESET_VERSION,
        dub: {
          ...data.settings.dub,
          autoStart: true,
          // The cheapest good voice this build has (GPT Audio Mini when there
          // is an OpenRouter key), else whatever was chosen, else the Mac's.
          voiceURI: firstVoice?.uri ?? data.settings.dub.voiceURI,
        },
      }),
    },
  };
}

/** Nothing translates with a model nobody serves: swap it for its replacement everywhere. */
function withoutRetiredModel(data: AppData): AppData {
  const { openrouter } = data.providers;
  const { engines } = data.settings;
  const retired = (route: EngineRoute | null) => route?.provider === 'openrouter' && route.model === RETIRED_MODEL;
  if (openrouter.model !== RETIRED_MODEL && !openrouter.models.includes(RETIRED_MODEL)
    && ![engines.selection, engines.fullPage, engines.subtitle].some(retired)) return data;
  const swap = (route: EngineRoute | null): EngineRoute | null =>
    route && retired(route) ? { ...route, model: PRESET_MODEL } : route;
  return {
    ...data,
    providers: {
      ...data.providers,
      openrouter: {
        ...openrouter,
        model: openrouter.model === RETIRED_MODEL ? PRESET_MODEL : openrouter.model,
        models: [...new Set([PRESET_MODEL, ...openrouter.models.filter((m) => m !== RETIRED_MODEL)])],
      },
    },
    settings: {
      ...data.settings,
      engines: { selection: swap(engines.selection), fullPage: swap(engines.fullPage), subtitle: swap(engines.subtitle) },
    },
  };
}
