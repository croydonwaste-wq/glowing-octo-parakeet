import { ProviderError } from "./types.ts";

/**
 * Voice-note transcription (brief, phase 20). Claude does not accept audio, so a separate,
 * authorised speech-to-text service is used. Audio is held in memory only for the call and is not
 * stored by this system; only the transcript is kept.
 */
export interface Transcript {
  text: string;
  /** Overall confidence 0–1, if the service reports one. */
  confidence: number | null;
  /** Words or numbers the service was unsure about — the owner must check these; prices/postcodes are never assumed. */
  uncertain: string[];
  language?: string;
  provider: string;
}

export interface Transcriber {
  readonly name: string;
  transcribe(audio: Uint8Array, mimeType: string): Promise<Transcript>;
}

/**
 * Deepgram pre-recorded transcription, EU endpoint by default (data processed in the EU).
 * Untested against the live service — needs a Deepgram account and API key (DEEPGRAM_API_KEY).
 */
export class DeepgramTranscriber implements Transcriber {
  readonly name = "deepgram";
  constructor(private apiKey: string, private fetchImpl: typeof fetch = fetch, private base = "https://api.eu.deepgram.com", private model = "nova-3", private language = "en-GB") {}

  async transcribe(audio: Uint8Array, mimeType: string): Promise<Transcript> {
    const url = `${this.base}/v1/listen?model=${encodeURIComponent(this.model)}&language=${encodeURIComponent(this.language)}&smart_format=true&punctuate=true`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method: "POST", headers: { authorization: `Token ${this.apiKey}`, "content-type": mimeType.split(";")[0] }, body: audio as BodyInit });
    } catch (e) {
      throw new ProviderError("network", `Transcription service unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.status === 401 || res.status === 403) throw new ProviderError("auth", "Transcription API key rejected", res.status);
    if (!res.ok) throw new ProviderError(res.status === 429 ? "rate_limited" : "unavailable", `Transcription failed (${res.status})`, res.status);
    // deno-lint-ignore no-explicit-any
    const data = (await res.json()) as any;
    const alt = data?.results?.channels?.[0]?.alternatives?.[0] ?? {};
    const words: { word: string; confidence: number }[] = alt.words ?? [];
    return {
      text: String(alt.transcript ?? "").trim(),
      confidence: typeof alt.confidence === "number" ? alt.confidence : null,
      uncertain: uncertainWords(words),
      language: data?.results?.channels?.[0]?.detected_language ?? this.language,
      provider: this.name,
    };
  }
}

/** Low-confidence words, and every number/postcode-like token below a stricter threshold. */
export function uncertainWords(words: { word: string; confidence: number }[], threshold = 0.75, numericThreshold = 0.9): string[] {
  const out: string[] = [];
  for (const w of words) {
    const numeric = /\d/.test(w.word) || /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred|thousand|pound|pounds|quid)$/i.test(w.word);
    if (w.confidence < (numeric ? numericThreshold : threshold)) out.push(w.word);
  }
  return [...new Set(out)];
}

/** Offline stand-in: never invents a transcript. */
export class NoTranscriber implements Transcriber {
  readonly name = "none";
  async transcribe(): Promise<Transcript> {
    throw new ProviderError("unavailable", "No transcription service configured — listen to the voice note in the dashboard");
  }
}
