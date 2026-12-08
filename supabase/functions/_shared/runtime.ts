// Wires the engine to Supabase, Claude and the mail providers from environment secrets.
import { createClient } from "@supabase/supabase-js";
import { SupabaseRepository } from "./app/server/supabase-repository.ts";
import { Pipeline } from "./app/server/pipeline.ts";
import { SendEngine } from "./app/server/send-engine.ts";
import { ClaudeLlm } from "./app/ai/claude.ts";
import { OfflineLlm } from "./app/ai/offline.ts";
import { GmailProvider } from "./app/providers/gmail.ts";
import { GraphProvider } from "./app/providers/graph.ts";
import { ImapSmtpProvider } from "./app/providers/imap.ts";
import type { Connector } from "./app/providers/socket.ts";
import { VaultTokenSource, type SecretStore, type OAuthConfig } from "./app/server/oauth.ts";
import { TelegramChannel, type NotificationChannel } from "./app/server/notifier.ts";
import { graphClientState, type HttpDeps } from "./app/server/http.ts";
import type { EmailAccount } from "./app/core/types.ts";

const env = (k: string) => Deno.env.get(k) ?? undefined;
const required = (k: string) => {
  const v = env(k);
  if (!v) throw new Error(`Missing secret ${k}`);
  return v;
};

let cached: HttpDeps | null = null;

export function runtime(): HttpDeps {
  if (cached) return cached;
  const db = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const repo = new SupabaseRepository(db);

  const secretStore: SecretStore = {
    async get(accountId, purpose) {
      const { data, error } = await db.rpc("get_account_secret", { p_account: accountId, p_purpose: purpose });
      if (error) throw new Error(error.message);
      return (data as string | null) ?? null;
    },
    async put(accountId, purpose, refreshToken, scopes, expiresAt) {
      const { error } = await db.rpc("store_account_secret", { p_account: accountId, p_purpose: purpose, p_secret: refreshToken, p_scopes: scopes, p_expires: expiresAt });
      if (error) throw new Error(error.message);
    },
  };
  const oauth: OAuthConfig = {
    googleClientId: env("GOOGLE_CLIENT_ID"),
    googleClientSecret: env("GOOGLE_CLIENT_SECRET"),
    microsoftClientId: env("MICROSOFT_CLIENT_ID"),
    microsoftClientSecret: env("MICROSOFT_CLIENT_SECRET"),
    microsoftTenant: env("MICROSOFT_TENANT") ?? "common",
    redirectUri: env("OAUTH_REDIRECT_URI") ?? `${required("SUPABASE_URL")}/functions/v1/oauth-callback`,
    stateSecret: required("OAUTH_STATE_SECRET"),
  };
  const tokens = new VaultTokenSource(oauth, secretStore);
  const graphKey = env("GRAPH_CLIENT_STATE_KEY");
  const gmail = new GmailProvider(tokens, fetch, 20000, env("GMAIL_PUBSUB_TOPIC"));
  const graph = new GraphProvider(tokens, fetch, 20000, env("GRAPH_NOTIFICATION_URL") ?? `${required("SUPABASE_URL")}/functions/v1/graph-notify`, graphKey ? (a) => graphClientState(graphKey, a.id) : undefined);
  // IMAP/SMTP (e.g. A2 Hosting): implicit TLS with certificate verification. Outbound 25 and 587
  // are blocked on Supabase Edge Functions, so only 993 (IMAP) and 465 (SMTP) are used.
  const mailConnector: Connector = (hostname, port) => Deno.connectTls({ hostname, port });
  const imap = new ImapSmtpProvider({ password: (a, purpose) => secretStore.get(a.id, purpose) }, mailConnector, { maxBatch: 10 });
  const providerFor = (a: EmailAccount) => (a.provider === "gmail" ? gmail : a.provider === "imap" ? imap : graph);

  // Without a Claude key the system still runs, using the clearly-labelled offline demo AI.
  const llm = env("ANTHROPIC_API_KEY")
    ? new ClaudeLlm({ apiKey: env("ANTHROPIC_API_KEY"), classifyModel: env("CLASSIFY_MODEL"), draftModel: env("DRAFT_MODEL") })
    : new OfflineLlm();

  const channels: NotificationChannel[] = [];
  if (env("TELEGRAM_BOT_TOKEN") && env("TELEGRAM_CHAT_ID")) channels.push(new TelegramChannel(env("TELEGRAM_BOT_TOKEN")!, env("TELEGRAM_CHAT_ID")!));

  const pipeline = new Pipeline({ repo, llm, reader: undefined, channels, dashboardUrl: env("DASHBOARD_URL"), usdToGbp: Number(env("USD_TO_GBP") ?? "0.8"), analyseImages: env("ANALYSE_IMAGES") === "true" });
  const sendEngine = new SendEngine({ repo, senderFor: providerFor, messageIdDomain: env("MESSAGE_ID_DOMAIN") ?? "mailroom.local" });

  cached = {
    repo,
    pipeline,
    sendEngine,
    providerFor,
    authenticate: async (req) => {
      const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
      if (!token) return null;
      const { data, error } = await db.auth.getUser(token);
      return error || !data.user ? null : data.user.id;
    },
    secrets: { pushToken: env("GMAIL_PUSH_TOKEN"), graphClientStateKey: graphKey, cronSecret: env("CRON_SECRET") },
    oauth,
    secretStore,
    dashboardUrl: env("DASHBOARD_URL"),
    channels,
    mailConnector,
  };
  return cached;
}

export const cors = {
  "access-control-allow-origin": Deno.env.get("DASHBOARD_ORIGIN") ?? "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};
