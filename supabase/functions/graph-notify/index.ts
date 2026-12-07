import { runtime } from "../_shared/runtime.ts";
import { handleGraphNotify } from "../_shared/app/server/http.ts";

Deno.serve(async (req) => {
  try {
    return await handleGraphNotify(req, runtime());
  } catch (e) {
    console.error("graph-notify failed", e instanceof Error ? e.message : e);
    return new Response("internal error", { status: 500 });
  }
});
