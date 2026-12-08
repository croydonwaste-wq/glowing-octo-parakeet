import { runtime } from "../_shared/runtime.ts";
import { waRuntime } from "../_shared/wa-runtime.ts";
import { handleScheduler } from "../_shared/app/server/http.ts";
import { waTick } from "../_shared/app/server/wa-http.ts";

Deno.serve(async (req) => {
  try {
    const res = await handleScheduler(req, runtime());
    if (res.status !== 200) return res;
    // WhatsApp: the safety net for batched turns, plus follow-ups and reminders. Only runs when
    // WhatsApp is configured, and never stops the email tick from reporting.
    const report = await res.json();
    if (Deno.env.get("WHATSAPP_APP_SECRET")) {
      try {
        report.whatsapp = await waTick(waRuntime());
      } catch (e) {
        report.whatsapp = { error: e instanceof Error ? e.message : String(e) };
      }
    }
    return new Response(JSON.stringify(report), { headers: { "content-type": "application/json" } });
  } catch (e) {
    console.error("scheduler failed", e instanceof Error ? e.message : e);
    return new Response("internal error", { status: 500 });
  }
});
