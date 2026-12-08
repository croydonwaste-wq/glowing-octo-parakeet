// Wires the WhatsApp channel to Supabase, Claude, Meta's Cloud API and (optionally) Deepgram.
import { createClient } from "@supabase/supabase-js";
import { SupabaseRepository } from "./app/server/supabase-repository.ts";
import { SupabaseWaRepository } from "./app/server/supabase-wa-repository.ts";
import { WaPipeline } from "./app/server/wa-pipeline.ts";
import { WaSendEngine } from "./app/server/wa-send-engine.ts";
import { ClaudeWaLlm } from "./app/ai/wa-llm.ts";
import { OfflineWaLlm } from "./app/ai/wa-offline.ts";
import { CloudApiProvider, DEFAULT_GRAPH_VERSION, type WaTokenSource } from "./app/providers/whatsapp-cloud.ts";
import { DeepgramTranscriber } from "./app/providers/transcription.ts";
import { TelegramChannel, type NotificationChannel } from "./app/server/notifier.ts";
import type { WaHttpDeps } from "./app/server/wa-http.ts";

const env = (k: string) => Deno.env.get(k) ?? undefined;
const required = (k: string) => {
  const v = env(k);
  if (!v) throw new Error(`Missing secret ${k}`);
  return v;
};

let cached: WaHttpDeps | null = null;

export function waRuntime(): WaHttpDeps {
  if (cached) return cached;
  const db = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const repo = new SupabaseRepository(db);
  const wa = new SupabaseWaRepository(db);

  // Each number's system-user token is held in Vault; it never appears in env vars or logs.
  const tokens: WaTokenSource = {
    async token(number) {
      const { data, error } = await db.rpc("get_wa_token", { p_number: number.id });
      if (error) throw new Error(error.message);
      if (!data) throw new Error("No WhatsApp access token stored for this number");
      return data as string;
    },
  };
  const provider = new CloudApiProvider(tokens, fetch, env("META_GRAPH_VERSION") ?? DEFAULT_GRAPH_VERSION);
  const sender = new WaSendEngine({ repo, wa, provider });
  const llm = env("ANTHROPIC_API_KEY")
    ? new ClaudeWaLlm({ apiKey: env("ANTHROPIC_API_KEY"), classifyModel: env("CLASSIFY_MODEL"), draftModel: env("WA_DRAFT_MODEL") ?? env("DRAFT_MODEL") })
    : new OfflineWaLlm();
  const channels: NotificationChannel[] = [];
  if (env("TELEGRAM_BOT_TOKEN") && env("TELEGRAM_CHAT_ID")) channels.push(new TelegramChannel(env("TELEGRAM_BOT_TOKEN")!, env("TELEGRAM_CHAT_ID")!));
  const transcriber = env("DEEPGRAM_API_KEY") ? new DeepgramTranscriber(env("DEEPGRAM_API_KEY")!) : undefined;

  const pipeline = new WaPipeline({ repo, wa, llm, sender, provider, transcriber, channels, dashboardUrl: env("DASHBOARD_URL"), usdToGbp: Number(env("USD_TO_GBP") ?? "0.8"), workerId: crypto.randomUUID() });
  // deno-lint-ignore no-explicit-any
  const edge = (globalThis as any).EdgeRuntime as { waitUntil?: (p: Promise<unknown>) => void } | undefined;

  cached = {
    repo, wa, pipeline, sender, provider,
    authenticate: async (req) => {
      const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
      if (!token) return null;
      const { data, error } = await db.auth.getUser(token);
      return error || !data.user ? null : data.user.id;
    },
    secrets: { appSecret: env("WHATSAPP_APP_SECRET"), verifyToken: env("WHATSAPP_VERIFY_TOKEN"), cronSecret: env("CRON_SECRET") },
    waitUntil: edge?.waitUntil ? (p) => edge.waitUntil!(p) : undefined,
  };
  return cached;
}
