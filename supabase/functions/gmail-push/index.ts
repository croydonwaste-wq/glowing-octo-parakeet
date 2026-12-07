import { runtime } from "../_shared/runtime.ts";
import { handleGmailPush } from "../_shared/app/server/http.ts";

Deno.serve(async (req) => {
  try {
    return await handleGmailPush(req, runtime());
  } catch (e) {
    console.error("gmail-push failed", e instanceof Error ? e.message : e);
    return new Response("internal error", { status: 500 });
  }
});
