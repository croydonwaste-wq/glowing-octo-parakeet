import { MemoryRepository, emptyState } from "../src/server/memory-repository.ts";
import { MemoryWaRepository, emptyWaState } from "../src/server/wa-repository.ts";
import { WaPipeline } from "../src/server/wa-pipeline.ts";
import { WaSendEngine } from "../src/server/wa-send-engine.ts";
import { WaActions, MODE_PHRASE, LIVE_PHRASE } from "../src/server/wa-actions.ts";
import { OfflineWaLlm } from "../src/ai/wa-offline.ts";
import type { WaLlm } from "../src/ai/wa-llm.ts";
import type { WaProvider } from "../src/providers/whatsapp-cloud.ts";
import type { WaFinalMessage, WaNumber } from "../src/core/wa/types.ts";
import type { InboundWaMessage } from "../src/providers/whatsapp-cloud.ts";
import { business, wasteRules, T0 } from "./helpers.ts";

export const PN_G = "111000111";
export const PN_B = "222000222";
export const CUSTOMER = "447700900555";

export function number(id: string, businessId: string, phoneNumberId: string, displayPhone: string, over: Partial<WaNumber> = {}): WaNumber {
  return { id, businessId, phoneNumberId, wabaId: `waba-${businessId}`, displayPhone, coexistence: true, authorised: true, sendEnabled: true, status: "connected", qualityRating: "GREEN", connectedAt: T0.toISOString(), ...over };
}

export class FakeWaProvider implements WaProvider {
  sent: { to: string; body: string; kind: string; template?: string }[] = [];
  behaviour: "ok" | "timeout" | "reject" = "ok";
  private seq = 0;
  async send(_n: WaNumber, f: WaFinalMessage) {
    const { ProviderError } = await import("../src/providers/types.ts");
    if (this.behaviour === "reject") throw new ProviderError("rejected", "More than 24 hours since the customer's last message");
    if (this.behaviour === "timeout") throw new ProviderError("timeout", "timed out");
    this.sent.push({ to: f.to, body: f.body, kind: f.kind, template: f.template?.name });
    return { wamid: `wamid.OUT${++this.seq}` };
  }
  async uploadMedia() { return "media-1"; }
  async downloadMedia() { return { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" }; }
  async markRead() {}
  async listTemplates() { return [{ name: "quote_follow_up", language: "en_GB", category: "UTILITY" as const, body: "Hi {{1}}, just following up on the quotation we sent. Reply here with any questions.", metaStatus: "APPROVED" as const, metaTemplateId: "tpl-1" }]; }
  async numberHealth() { return { qualityRating: "GREEN", messagingLimitTier: "TIER_1K", verifiedName: "Guildford Rubbish Removal" }; }
}

export function waSetup(opts: { llm?: WaLlm } = {}) {
  const state = emptyState();
  const g = business("guildford", { reviewLink: "https://g.page/r/guildford-review" });
  const b = business("brighton");
  state.businesses = [g, b];
  state.pricingRules = [...wasteRules("guildford"), ...wasteRules("brighton").map((r) => ({ ...r, bands: r.bands?.map((x) => ({ ...x, pricePence: x.pricePence + 5000 })) }))];
  state.memberships = [
    { userId: "owner", businessId: "*", role: "owner" },
    { userId: "brighton-approver", businessId: "brighton", role: "approver" },
    { userId: "viewer", businessId: "*", role: "viewer" },
  ];
  const repo = new MemoryRepository(state);
  const wstate = emptyWaState();
  wstate.numbers = [number("num-g", "guildford", PN_G, "447700900111"), number("num-b", "brighton", PN_B, "447700900222")];
  const wa = new MemoryWaRepository(wstate);
  const clock = { t: T0.getTime() };
  const now = () => new Date(clock.t);
  const provider = new FakeWaProvider();
  const sender = new WaSendEngine({ repo, wa, provider, now });
  const llm = opts.llm ?? new OfflineWaLlm();
  const pipeline = new WaPipeline({ repo, wa, llm, sender, provider, now, workerId: "test-worker" });
  const actions = new WaActions(repo, wa, pipeline, sender, now, provider);
  let seq = 0;
  const inbound = (text: string, over: Partial<InboundWaMessage> = {}): InboundWaMessage => ({
    phoneNumberId: PN_G, wamid: `wamid.IN${++seq}`, from: CUSTOMER, profileName: "Sam Customer", timestamp: new Date(clock.t).toISOString(), type: "text", text, ...over,
  });
  const batch = (...messages: InboundWaMessage[]) => ({ messages, statuses: [], templateUpdates: [], qualityUpdates: [], ignored: [] });
  const advance = (seconds: number) => { clock.t += seconds * 1000; };
  /** Customer sends messages, the quiet period passes, the batch is processed. */
  const converse = async (...texts: string[]) => {
    for (const t of texts) { await pipeline.handleWebhook(batch(inbound(t))); advance(2); }
    advance(60);
    return pipeline.processReady();
  };
  const enableMode = async (businessId: string, mode: 2 | 3, actionsOn: string[]) => {
    await actions.setMode(businessId, "owner", mode, MODE_PHRASE);
    for (const a of actionsOn) await actions.setPermission(businessId, "owner", a as never, true);
  };
  const conversation = async (businessId = "guildford") => (await wa.listConversations({ businessId }))[0];
  const latestDraft = async (businessId = "guildford") => {
    const ds = wstate.drafts.filter((d) => d.businessId === businessId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const d = ds[ds.length - 1];
    return d ? { draft: d, version: (await wa.getVersion(d.currentVersionId))!, turn: (await wa.getTurn(d.turnId))! } : null;
  };
  return { repo, wa, wstate, state, pipeline, sender, provider, actions, clock, now, inbound, batch, advance, converse, enableMode, conversation, latestDraft, MODE_PHRASE, LIVE_PHRASE };
}
