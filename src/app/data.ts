import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Repository } from "../server/repository.ts";
import { MemoryRepository, emptyState, type MemoryState } from "../server/memory-repository.ts";
import { SupabaseRepository } from "../server/supabase-repository.ts";
import { Pipeline } from "../server/pipeline.ts";
import { SendEngine, type SendOutcome } from "../server/send-engine.ts";
import { OwnerActions } from "../server/actions.ts";
import { OfflineLlm } from "../ai/offline.ts";
import type { Approval, DraftVersion, FinalEmail, Id, MailServerSettings, Pence } from "../core/types.ts";
import type { ToneInstruction } from "../ai/llm.ts";
import { demoState, sampleEmails } from "./demo.ts";
import { createDemoWa, createSupabaseWa, type WaPort } from "./wa-data.ts";

/** What the UI can ask for. Same shape whether actions run locally (demo) or via the Edge Function API. */
export interface ActionsPort {
  edit(draftId: Id, changes: Partial<FinalEmail>): Promise<DraftVersion>;
  approve(draftId: Id, versionId: Id, hash: string): Promise<Approval>;
  approveAndSend(draftId: Id, versionId: Id, hash: string): Promise<SendOutcome>;
  send(draftId: Id): Promise<SendOutcome>;
  reject(draftId: Id, reason: string): Promise<void>;
  regenerate(draftId: Id, opts: { tone?: ToneInstruction | null; instructions?: string | null; availability?: string | null; quotePence?: Pence | null }): Promise<unknown>;
  noReply(emailId: Id): Promise<void>;
  snooze(emailId: Id, until: string): Promise<void>;
  close(emailId: Id): Promise<void>;
  process(emailId: Id): Promise<unknown>;
  stopFollowUps(threadKey: string, reason: "owner_closed" | "do_not_contact" | "customer_declined" | "booking_confirmed" | "invoice_paid"): Promise<void>;
  connectAccount?(accountId: Id, purpose: "read" | "send"): Promise<string>;
  /** IMAP/SMTP mailboxes: the password is sent once to the server API, checked, and stored in Vault. */
  connectImap?(accountId: Id, password: string, server?: Partial<MailServerSettings>): Promise<string>;
  enableImapSend?(accountId: Id, password: string): Promise<string>;
  imapFolders?(accountId: Id): Promise<{ folders: string[]; watching: string[] }>;
  setImapFolders?(accountId: Id, folders: string[]): Promise<string>;
  resendUnconfirmed?(draftId: Id): Promise<SendOutcome>;
  authoriseLive?(phrase: string): Promise<void>;
}

export interface DataSource {
  mode: "demo" | "supabase";
  userId: Id;
  repo: Repository;
  actions: ActionsPort;
  /** WhatsApp channel (reads under RLS; actions through the wa-api Edge Function). */
  wa: WaPort;
  simulateIncoming?(kind: string): Promise<void>;
  /** Demo only: load the sample inbox the first time. */
  seed?(): Promise<void>;
  reset?(): void;
  signOut?(): Promise<void>;
}

const idem = () => crypto.randomUUID();
const DEMO_KEY = "mailroom-demo-state-v1";

export function createDemoSource(): DataSource {
  let state: MemoryState;
  try {
    state = JSON.parse(localStorage.getItem(DEMO_KEY) ?? "null") ?? demoState();
  } catch {
    state = demoState();
  }
  const repo = new MemoryRepository({ ...emptyState(), ...state }, (s) => localStorage.setItem(DEMO_KEY, JSON.stringify(s)));
  const pipeline = new Pipeline({ repo, llm: new OfflineLlm() });
  // Demo never has a real provider: sending mode is locked to sandbox.
  const engine = new SendEngine({ repo, senderFor: () => { throw new Error("Demo mode cannot send real email"); } });
  const owner = new OwnerActions(repo, pipeline, engine);
  const userId = "demo-owner";
  return {
    mode: "demo",
    userId,
    repo,
    wa: createDemoWa(repo, userId),
    actions: {
      edit: (d, c) => owner.edit(d, userId, c),
      approve: (d, v, h) => owner.approve(d, userId, v, h),
      approveAndSend: (d, v, h) => owner.approveAndSend(d, userId, v, h, idem()),
      send: (d) => owner.send(d, userId, idem()),
      reject: (d, r) => owner.reject(d, userId, r),
      regenerate: (d, o) => owner.regenerate(d, userId, o),
      noReply: (e) => owner.markNoReply(e, userId),
      snooze: (e, u) => owner.snooze(e, userId, u),
      close: (e) => owner.close(e, userId),
      process: (e) => pipeline.process(e, { actor: userId }),
      stopFollowUps: (k, r) => owner.stopFollowUps(k, userId, r),
    },
    async simulateIncoming(kind: string) {
      const sample = sampleEmails().find((s) => s.kind === kind);
      if (!sample) return;
      const r = await pipeline.ingest(sample.accountId, { ...sample.message, providerMessageId: crypto.randomUUID(), providerThreadId: crypto.randomUUID(), receivedAt: new Date().toISOString() });
      if (r.status === "queued" && r.emailId) await pipeline.process(r.emailId);
    },
    async seed() {
      if ((await repo.listEmails()).length) return;
      for (const s of sampleEmails()) await this.simulateIncoming!(s.kind);
    },
    reset() {
      localStorage.removeItem(DEMO_KEY);
      localStorage.removeItem("mailroom-demo-wa-v1");
      location.reload();
    },
  };
}

export function supabaseClient(): SupabaseClient | null {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  return url && key ? createClient(url, key) : null;
}

export function createSupabaseSource(db: SupabaseClient, userId: Id): DataSource {
  const call = async <T>(body: Record<string, unknown>): Promise<T> => {
    const { data, error } = await db.functions.invoke("api", { body });
    if (error) {
      const ctx = (error as { context?: Response }).context;
      const detail = ctx ? await ctx.json().catch(() => null) : null;
      throw new Error(detail?.reasons?.join(" ") ?? detail?.error ?? error.message);
    }
    return data as T;
  };
  return {
    mode: "supabase",
    userId,
    // Reads and owner config edits go straight to Postgres under RLS; workflow actions go through the API.
    repo: new SupabaseRepository(db),
    wa: createSupabaseWa(db),
    actions: {
      edit: (draftId, changes) => call({ action: "edit", draftId, changes }),
      approve: (draftId, versionId, contentHash) => call({ action: "approve", draftId, versionId, contentHash }),
      approveAndSend: (draftId, versionId, contentHash) => call({ action: "approve_and_send", draftId, versionId, contentHash, idempotencyKey: idem() }),
      send: (draftId) => call({ action: "send", draftId, idempotencyKey: idem() }),
      reject: (draftId, reason) => call({ action: "reject", draftId, reason }),
      regenerate: (draftId, o) => call({ action: "regenerate", draftId, ...o, instructions: o.instructions }),
      noReply: (emailId) => call({ action: "no_reply", emailId }),
      snooze: (emailId, until) => call({ action: "snooze", emailId, until }),
      close: (emailId) => call({ action: "close", emailId }),
      process: (emailId) => call({ action: "process", emailId }),
      stopFollowUps: (threadKey, reason) => call({ action: "stop_follow_up", threadKey, reason }),
      connectAccount: async (accountId, purpose) => (await call<{ url: string }>({ action: "connect_account", accountId, purpose })).url,
      connectImap: async (accountId, password, server) => (await call<{ message: string }>({ action: "connect_imap", accountId, password, server })).message,
      imapFolders: (accountId) => call({ action: "imap_folders", accountId }),
      setImapFolders: async (accountId, folders) => (await call<{ message: string }>({ action: "set_imap_folders", accountId, folders })).message,
      enableImapSend: async (accountId, password) => (await call<{ message: string }>({ action: "enable_imap_send", accountId, password })).message,
      resendUnconfirmed: (draftId) => call({ action: "resend_unconfirmed", draftId, idempotencyKey: idem() }),
      authoriseLive: async (phrase) => {
        const { error } = await db.rpc("authorise_live_sending", { confirm: phrase });
        if (error) throw new Error(error.message);
      },
    },
    signOut: async () => {
      await db.auth.signOut();
      location.reload();
    },
  };
}
