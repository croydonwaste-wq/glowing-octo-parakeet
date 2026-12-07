// Copies the shared TypeScript engine into supabase/functions/_shared/app so Edge Functions can
// import it (Supabase bundles only files inside supabase/functions). Run before `supabase functions deploy`.
import { cpSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dest = join(root, "supabase", "functions", "_shared", "app");
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
for (const dir of ["core", "ai", "providers", "server"]) cpSync(join(root, "src", dir), join(dest, dir), { recursive: true });
console.log(`Synced engine into ${dest}`);
