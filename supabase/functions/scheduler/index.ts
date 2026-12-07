import { runtime } from "../_shared/runtime.ts";
import { handleScheduler } from "../_shared/app/server/http.ts";

Deno.serve(async (req) => {
  try {
    return await handleScheduler(req, runtime());
  } catch (e) {
    console.error("scheduler failed", e instanceof Error ? e.message : e);
    return new Response("internal error", { status: 500 });
  }
});
