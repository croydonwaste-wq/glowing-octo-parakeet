import { runtime } from "../_shared/runtime.ts";
import { handleOAuthCallback } from "../_shared/app/server/http.ts";

Deno.serve(async (req) => {
  try {
    return await handleOAuthCallback(req, runtime());
  } catch (e) {
    console.error("oauth-callback failed", e instanceof Error ? e.message : e);
    return new Response("internal error", { status: 500 });
  }
});
