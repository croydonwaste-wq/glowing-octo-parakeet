import { runtime, cors } from "../_shared/runtime.ts";
import { handleApi } from "../_shared/app/server/http.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const res = await handleApi(req, runtime());
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  } catch (e) {
    console.error("api failed", e instanceof Error ? e.message : e);
    return new Response(JSON.stringify({ error: "internal error" }), { status: 500, headers: { ...cors, "content-type": "application/json" } });
  }
});
