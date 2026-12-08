import { waRuntime } from "../_shared/wa-runtime.ts";
import { handleWhatsAppWebhook } from "../_shared/app/server/wa-http.ts";

// Meta Cloud API webhook. Authenticates by X-Hub-Signature-256 (app secret), not a Supabase JWT.
Deno.serve(async (req) => {
  try {
    return await handleWhatsAppWebhook(req, waRuntime());
  } catch (e) {
    console.error("whatsapp webhook failed", e instanceof Error ? e.message : e);
    // 500 makes Meta retry; messages are de-duplicated by wamid, so retries are safe.
    return new Response("internal error", { status: 500 });
  }
});
