import { MemoryRepository, emptyState } from "../src/server/memory-repository.ts";
import { Pipeline } from "../src/server/pipeline.ts";
import { SendEngine } from "../src/server/send-engine.ts";
import { OwnerActions } from "../src/server/actions.ts";
import { OfflineLlm } from "../src/ai/offline.ts";
import type { Llm } from "../src/ai/llm.ts";
import type { Business, EmailAccount } from "../src/core/types.ts";
import type { PricingRule } from "../src/core/quotation.ts";
import type { MailSender, ParsedMessage } from "../src/providers/types.ts";

export const T0 = new Date("2026-12-01T09:00:00Z");

export function business(id: string, overrides: Partial<Business["profile"]> = {}, vertical: Business["vertical"] = "waste_collection"): Business {
  return {
    id,
    slug: id,
    name: id === "guildford" ? "Guildford Rubbish Removal" : id === "brighton" ? "Brighton Waste Clearance" : id,
    vertical,
    active: true,
    identityMarkers: [],
    updatedAt: T0.toISOString(),
    profile: {
      tradingName: id === "guildford" ? "Guildford Rubbish Removal" : id === "brighton" ? "Brighton Waste Clearance" : id,
      vatStatus: "registered",
      vatRateBp: 2000,
      email: `hello@${id}.example`,
      phone: id === "guildford" ? "01483 000111" : id === "brighton" ? "01273 000222" : "0000 000000",
      servicesOffered: ["Household clearance"],
      servicesNotOffered: [],
      accreditations: [],
      licences: [],
      signature: `Kind regards,\nThe ${id} team`,
      ...overrides,
    },
  };
}

export function wasteRules(businessId: string): PricingRule[] {
  const base = { businessId, version: 1, active: true, approved: true, vatTreatment: "inclusive" as const };
  return [
    { ...base, id: `${businessId}-load`, serviceKey: "household_clearance", label: "Household clearance", kind: "load_band", minimumChargePence: 9000, bands: [{ code: "min", label: "Minimum load", pricePence: 9000 }, { code: "quarter", label: "Quarter load", pricePence: 14000 }, { code: "half", label: "Half load", pricePence: 18000 }, { code: "full", label: "Full load", pricePence: 32000 }] },
    { ...base, id: `${businessId}-mattress`, serviceKey: "*", label: "Mattress", kind: "item_surcharge", key: "mattress", amountPence: 2000 },
    { ...base, id: `${businessId}-sofa`, serviceKey: "*", label: "Sofa", kind: "item_surcharge", key: "sofa", amountPence: 2500 },
    { ...base, id: `${businessId}-stairs`, serviceKey: "*", label: "Carrying from upper floors (per floor)", kind: "surcharge", key: "stairs_per_floor", amountPence: 1000 },
  ];
}

export function account(id: string, businessId: string, address: string): EmailAccount {
  return { id, businessId, provider: "gmail", address, displayName: businessId, authorised: true, status: "connected", connectedAt: "2026-11-01T00:00:00Z" };
}

let msgSeq = 0;
export function msg(over: Partial<ParsedMessage> = {}): ParsedMessage {
  msgSeq++;
  return {
    providerMessageId: `m${msgSeq}`,
    providerThreadId: over.providerThreadId ?? `t${msgSeq}`,
    rfcMessageId: `<m${msgSeq}@customer.example>`,
    from: { name: "Sam Customer", address: "sam@customer.example" },
    to: ["hello@guildford.example"],
    cc: [],
    subject: "Rubbish collection quote",
    bodyText: "Hi, could you give me a price to collect a half load of household rubbish and a mattress from GU1 1AA? Thanks",
    receivedAt: new Date(T0.getTime() + msgSeq * 1000).toISOString(),
    headers: {},
    attachments: [],
    ...over,
  };
}

export class RecordingSender implements MailSender {
  sent: { rfc: string; to: string[]; body: string }[] = [];
  behaviour: "ok" | "timeout_then_present" | "timeout_absent" | "reject" = "ok";
  inSent = new Set<string>();
  findCalls = 0;
  async send(_a: EmailAccount, final: import("../src/core/types.ts").FinalEmail, opts: import("../src/providers/types.ts").SendOptions) {
    const { ProviderError } = await import("../src/providers/types.ts");
    if (this.behaviour === "reject") throw new ProviderError("rejected", "550 mailbox unavailable");
    this.sent.push({ rfc: opts.rfcMessageId, to: final.to, body: final.bodyText });
    if (this.behaviour === "timeout_then_present") {
      this.inSent.add(opts.rfcMessageId);
      throw new ProviderError("timeout", "Request timed out");
    }
    if (this.behaviour === "timeout_absent") throw new ProviderError("timeout", "Request timed out");
    this.inSent.add(opts.rfcMessageId);
    return { providerMessageId: `prov-${this.sent.length}` };
  }
  async findSent(_a: EmailAccount, opts: { rfcMessageId: string }) {
    this.findCalls++;
    return this.inSent.has(opts.rfcMessageId) ? { providerMessageId: "found-in-sent" } : null;
  }
}

export function setup(opts: { llm?: Llm; now?: () => Date } = {}) {
  const state = emptyState();
  const g = business("guildford");
  const b = business("brighton");
  state.businesses = [g, b];
  state.pricingRules = [...wasteRules("guildford"), ...wasteRules("brighton").map((r) => ({ ...r, bands: r.bands?.map((x) => ({ ...x, pricePence: x.pricePence + 5000 })) }))];
  state.accounts = [account("acc-g", "guildford", "hello@guildford.example"), account("acc-b", "brighton", "hello@brighton.example")];
  state.memberships = [
    { userId: "owner", businessId: "*", role: "owner" },
    { userId: "brighton-approver", businessId: "brighton", role: "approver" },
    { userId: "viewer", businessId: "*", role: "viewer" },
  ];
  const repo = new MemoryRepository(state);
  const now = opts.now ?? (() => T0);
  const llm = opts.llm ?? new OfflineLlm();
  const pipeline = new Pipeline({ repo, llm, now });
  const sender = new RecordingSender();
  const engine = new SendEngine({ repo, senderFor: () => sender, now });
  const actions = new OwnerActions(repo, pipeline, engine, now);
  return { repo, pipeline, engine, actions, sender, llm, state };
}

export async function ingestAndProcess(ctx: ReturnType<typeof setup>, m = msg(), accountId = "acc-g") {
  const r = await ctx.pipeline.ingest(accountId, m);
  if (r.status !== "queued") return { ingest: r };
  const p = await ctx.pipeline.process(r.emailId!);
  const draft = await ctx.repo.getDraftForEmail(r.emailId!);
  const version = draft ? await ctx.repo.getDraftVersion(draft.currentVersionId) : null;
  return { ingest: r, process: p, draft, version, email: await ctx.repo.getEmail(r.emailId!) };
}
