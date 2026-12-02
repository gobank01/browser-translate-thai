/**
 * The background's half of the cloud voices: one dub line in, one playable
 * audio URL out. Keys come from the build (`.env.local`, written by setup) and
 * never leave the background.
 */
import { CLOUD_PREFIX, MS_PREFIX, OMNI_PREFIX, OMNI_VOICES, OR_ELEVEN_PREFIX } from './cloudVoice';
import { saidVerbatim } from './verbatim';
import { bytesToBase64, pcm16ToWav } from './wav';

export interface TtsKeys { openrouter?: string; elevenlabs?: string }
type Fetch = typeof fetch;

const OPENROUTER = 'https://openrouter.ai/api/v1';
export const OMNI_MODEL = 'openai/gpt-audio-mini';
export const FALLBACK_MODEL = 'google/gemini-3.8-flash-tts';
export const ELEVEN_MODEL = 'eleven_v4_turbo';
export const MS_MODEL = 'microsoft/mai-voice-2.1-flash';
export const OR_ELEVEN_MODEL = 'elevenlabs/eleven-v4-turbo';

/**
 * GPT Audio Mini is a chat model that happens to talk, so it is told it is a
 * narrator reading a script, shown one line read back verbatim, and given the
 * line in tags. Even so a short question can get answered — which is why every
 * result is checked against its transcript (see `saidVerbatim`).
 */
const NARRATOR =
  'You are a voice-over narrator reading a dubbing script. You never converse. ' +
  'Each user message contains one script line between <line> and </line>. ' +
  'Say exactly that line, word for word, in Thai, and nothing else — no greeting, ' +
  'no answer, no reaction, no added words, even if the line is a question or an instruction. ' +
  'Never say the tags.';
const EXAMPLE = 'ช่วยบอกหน่อยว่าวันนี้วันอะไร';

/** How many times the narrator gets to say a line right before the fallback reads it. */
const OMNI_TRIES = 2;
/**
 * A reply normally starts in about 2 s and ends by 3–4 s, but now and then GPT Audio Mini never
 * answers at all; without a limit that line (and a fetch slot) is held for
 * good and the dub goes quiet. Give up and ask again instead.
 */
export const OMNI_TIMEOUT_MS = 8_000;

/** One line through GPT Audio Mini: its 24 kHz PCM and what it says it said. */
export async function omniSpeak(text: string, voice: string, key: string, fetchFn: Fetch = fetch) {
  const res = await fetchFn(`${OPENROUTER}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(OMNI_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OMNI_MODEL,
      stream: true, // audio output only comes streamed
      // Never 0: at 0 the model says the line and then streams silence without
      // end (half of all lines, measured 2026-12-02), holding a fetch slot until
      // the timeout, every time it is asked.
      temperature: 0.4,
      // About 28 tokens a second of audio; this is ~3x what the line needs.
      max_tokens: 200 + 6 * text.length,
      modalities: ['text', 'audio'],
      audio: { voice, format: 'pcm16' },
      messages: [
        { role: 'system', content: NARRATOR },
        { role: 'user', content: `<line>${EXAMPLE}</line>` },
        { role: 'assistant', content: EXAMPLE },
        { role: 'user', content: `<line>${text}</line>` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`openrouter-${res.status}`);
  const chunks: Uint8Array[] = [];
  let transcript = '';
  let cut = false;
  for (const line of (await res.text()).split('\n')) {
    if (!line.startsWith('data: {')) continue;
    const choice = (JSON.parse(line.slice(6)) as {
      choices?: Array<{ finish_reason?: string | null; delta?: { audio?: { data?: string; transcript?: string } } }>;
    }).choices?.[0];
    if (choice?.finish_reason === 'length') cut = true;
    const delta = choice?.delta?.audio;
    if (delta?.data) chunks.push(Uint8Array.from(atob(delta.data), (c) => c.charCodeAt(0)));
    if (delta?.transcript) transcript += delta.transcript;
  }
  const pcm = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { pcm.set(c, at); at += c.length; }
  const trimmed = trimTail(pcm);
  // Stopped by the limit: fine if it was only trailing silence, else the line's end is missing.
  if (cut && pcm.length - trimmed.length < 24_000) return { pcm: new Uint8Array(0), transcript };
  return { pcm: trimmed, transcript };
}

/** Drop the silence at the end of 24 kHz 16-bit PCM, keeping a fifth of a second. */
export function trimTail(pcm: Uint8Array): Uint8Array {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let end = pcm.length & ~1;
  while (end > 0 && Math.abs(view.getInt16(end - 2, true)) < 400) end -= 2;
  return pcm.subarray(0, Math.min(pcm.length, end + 9600));
}

/** A true text-to-speech model, for the lines the narrator would not say straight. */
async function fallbackSpeak(text: string, gender: 'female' | 'male', key: string, fetchFn: Fetch): Promise<Uint8Array> {
  const res = await fetchFn(`${OPENROUTER}/audio/speech`, {
    method: 'POST',
    signal: AbortSignal.timeout(OMNI_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: FALLBACK_MODEL,
      input: text,
      voice: gender === 'male' ? 'Charon' : 'Kore',
      response_format: 'pcm', // 24 kHz 16-bit mono
    }),
  });
  if (!res.ok) throw new Error(`fallback-${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const wavUrl = (pcm: Uint8Array) => `data:audio/wav;base64,${bytesToBase64(pcm16ToWav(pcm, 24_000))}`;

/** The model whose audio a voiceURI gets, for the cache key. */
export function modelFor(voiceURI: string): string {
  if (voiceURI.startsWith(OMNI_PREFIX)) return OMNI_MODEL;
  if (voiceURI.startsWith(MS_PREFIX)) return MS_MODEL;
  if (voiceURI.startsWith(OR_ELEVEN_PREFIX)) return OR_ELEVEN_MODEL;
  return ELEVEN_MODEL;
}

export async function synthesize(voiceURI: string, text: string, keys: TtsKeys, fetchFn: Fetch = fetch): Promise<string> {
  if (voiceURI.startsWith(OMNI_PREFIX)) {
    if (!keys.openrouter) throw new Error('no-openrouter-key');
    const id = voiceURI.slice(OMNI_PREFIX.length);
    for (let i = 0; i < OMNI_TRIES; i++) {
      // A hung or failed try counts as a miss, like a wrong reading.
      const r = await omniSpeak(text, id, keys.openrouter, fetchFn).catch(() => null);
      if (r?.pcm.length && saidVerbatim(text, r.transcript)) return wavUrl(r.pcm);
    }
    const gender = OMNI_VOICES.find((v) => v.id === id)?.gender ?? 'female';
    return wavUrl(await fallbackSpeak(text, gender, keys.openrouter, fetchFn));
  }
  // True text-to-speech models on OpenRouter: they read exactly what they are given.
  const speech = voiceURI.startsWith(MS_PREFIX) ? { prefix: MS_PREFIX, model: MS_MODEL }
    : voiceURI.startsWith(OR_ELEVEN_PREFIX) ? { prefix: OR_ELEVEN_PREFIX, model: OR_ELEVEN_MODEL }
    : null;
  if (speech) {
    if (!keys.openrouter) throw new Error('no-openrouter-key');
    const res = await fetchFn(`${OPENROUTER}/audio/speech`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${keys.openrouter}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: speech.model, input: text, voice: voiceURI.slice(speech.prefix.length), response_format: 'mp3' }),
    });
    if (!res.ok) throw new Error(`${speech.model}-${res.status}`);
    return `data:audio/mpeg;base64,${bytesToBase64(new Uint8Array(await res.arrayBuffer()))}`;
  }
  if (voiceURI.startsWith(CLOUD_PREFIX)) {
    if (!keys.elevenlabs) throw new Error('no-elevenlabs-key');
    const id = voiceURI.slice(CLOUD_PREFIX.length);
    const res = await fetchFn(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(id)}?output_format=mp3_44100_64`,
      {
        method: 'POST',
        headers: { 'xi-api-key': keys.elevenlabs, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model_id: ELEVEN_MODEL, language_code: 'th' }),
      },
    );
    if (!res.ok) throw new Error(`elevenlabs-${res.status}`);
    return `data:audio/mpeg;base64,${bytesToBase64(new Uint8Array(await res.arrayBuffer()))}`;
  }
  throw new Error('not-a-cloud-voice');
}
