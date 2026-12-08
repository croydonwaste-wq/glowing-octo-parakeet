import type { WaFinalMessage, WaMessageType, WaNumber, WaTemplate, TemplateCategory, TemplateStatus } from "../core/wa/types.ts";
import { ProviderError } from "./types.ts";

/**
 * Official Meta WhatsApp Cloud API client (Graph API). No unofficial libraries, no WhatsApp Web.
 * Docs: https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/
 * The Graph version is configurable; v26.0 was current when this was written (December 2026).
 */
export const DEFAULT_GRAPH_VERSION = "v26.0";

// ---------------------------------------------------------------------------------------------
// Webhook verification and parsing
// ---------------------------------------------------------------------------------------------

/** GET handshake when the webhook URL is registered in the Meta app dashboard. */
export function verifyHandshake(url: URL, verifyToken: string): string | null {
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token") ?? "";
  const challenge = url.searchParams.get("hub.challenge");
  if (mode !== "subscribe" || !challenge || !verifyToken) return null;
  return timingSafeEqual(token, verifyToken) ? challenge : null;
}

/** Verify X-Hub-Signature-256 (HMAC-SHA256 of the raw body with the Meta app secret). */
export async function verifySignature(rawBody: string, header: string | null, appSecret: string): Promise<boolean> {
  if (!header || !appSecret || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(header.slice(7).toLowerCase(), hex);
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export interface InboundWaMessage {
  phoneNumberId: string;
  wamid: string;
  from: string; // customer wa_id
  profileName?: string;
  timestamp: string; // ISO
  type: WaMessageType;
  text: string;
  media?: { mediaId: string; mimeType: string; sha256?: string; filename?: string; caption?: string; voice?: boolean };
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  contacts?: { name: string; phones: string[] }[];
  reply?: { id: string; title: string };
  contextWamid?: string;
  /** Sent by the business by hand from the WhatsApp Business app (coexistence echo). */
  echo?: { to: string };
}

export interface WaStatusEvent {
  phoneNumberId: string;
  wamid: string;
  status: "sent" | "delivered" | "read" | "failed";
  timestamp: string;
  recipient: string;
  errors: { code: number; title: string; detail?: string }[];
  billable?: boolean;
  pricingCategory?: string;
  pricingType?: string;
}

export interface WaWebhookBatch {
  messages: InboundWaMessage[];
  statuses: WaStatusEvent[];
  templateUpdates: { templateId: string; name: string; language: string; status?: TemplateStatus; reason?: string; category?: TemplateCategory }[];
  qualityUpdates: { displayPhone: string; event: string; limit?: string }[];
  ignored: string[];
}

const iso = (ts: unknown) => {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
};

// deno-lint-ignore no-explicit-any
type Any = any;

function parseMessage(m: Any, phoneNumberId: string, names: Map<string, string>, echo: boolean): InboundWaMessage {
  const type: WaMessageType = (["text", "image", "audio", "video", "document", "sticker", "location", "contacts", "interactive", "button", "reaction"] as const).includes(m.type) ? m.type : "unsupported";
  const base: InboundWaMessage = {
    phoneNumberId,
    wamid: String(m.id ?? ""),
    from: String(m.from ?? ""),
    profileName: names.get(String(m.from)),
    timestamp: iso(m.timestamp),
    type,
    text: "",
    contextWamid: m.context?.id,
    ...(echo ? { echo: { to: String(m.to ?? "") } } : {}),
  };
  const media = (x: Any, voice = false) => x?.id ? { mediaId: String(x.id), mimeType: String(x.mime_type ?? "application/octet-stream"), sha256: x.sha256, filename: x.filename, caption: x.caption, voice: voice || !!x.voice } : undefined;
  switch (type) {
    case "text": base.text = String(m.text?.body ?? ""); break;
    case "image": case "video": case "sticker": base.media = media(m[type]); base.text = String(m[type]?.caption ?? ""); break;
    case "audio": base.media = media(m.audio, true); break;
    case "document": base.media = media(m.document); base.text = String(m.document?.caption ?? ""); break;
    case "location": base.location = { latitude: Number(m.location?.latitude), longitude: Number(m.location?.longitude), name: m.location?.name, address: m.location?.address }; break;
    case "contacts": base.contacts = (m.contacts ?? []).map((c: Any) => ({ name: String(c.name?.formatted_name ?? ""), phones: (c.phones ?? []).map((p: Any) => String(p.wa_id ?? p.phone ?? "")) })); break;
    case "interactive": {
      const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
      base.reply = r ? { id: String(r.id), title: String(r.title) } : undefined;
      base.text = r?.title ?? "";
      break;
    }
    case "button": base.reply = { id: String(m.button?.payload ?? ""), title: String(m.button?.text ?? "") }; base.text = base.reply.title; break;
    case "reaction": base.text = String(m.reaction?.emoji ?? ""); base.contextWamid = m.reaction?.message_id; break;
    default: base.text = "";
  }
  return base;
}

/** Parse a Cloud API webhook body. Unknown fields are listed in `ignored`, never processed. */
export function parseWebhook(body: unknown): WaWebhookBatch {
  const out: WaWebhookBatch = { messages: [], statuses: [], templateUpdates: [], qualityUpdates: [], ignored: [] };
  const b = body as Any;
  if (b?.object !== "whatsapp_business_account") { out.ignored.push(`object:${b?.object}`); return out; }
  for (const entry of b.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      const pnid = String(v.metadata?.phone_number_id ?? "");
      switch (change.field) {
        case "messages": {
          const names = new Map<string, string>((v.contacts ?? []).map((c: Any) => [String(c.wa_id), String(c.profile?.name ?? "")]));
          for (const m of v.messages ?? []) out.messages.push(parseMessage(m, pnid, names, false));
          for (const s of v.statuses ?? [])
            out.statuses.push({
              phoneNumberId: pnid, wamid: String(s.id), status: s.status, timestamp: iso(s.timestamp), recipient: String(s.recipient_id ?? ""),
              errors: (s.errors ?? []).map((e: Any) => ({ code: Number(e.code), title: String(e.title ?? e.message ?? ""), detail: e.error_data?.details })),
              billable: s.pricing?.billable, pricingCategory: s.pricing?.category, pricingType: s.pricing?.type,
            });
          break;
        }
        case "smb_message_echoes":
          for (const m of v.message_echoes ?? []) out.messages.push(parseMessage(m, pnid, new Map(), true));
          break;
        case "message_template_status_update":
          out.templateUpdates.push({ templateId: String(v.message_template_id), name: String(v.message_template_name), language: String(v.message_template_language), status: String(v.event).toUpperCase() as TemplateStatus, reason: v.reason ?? undefined });
          break;
        case "template_category_update":
          out.templateUpdates.push({ templateId: String(v.message_template_id), name: String(v.message_template_name), language: String(v.message_template_language), category: (v.new_category ?? v.correct_category) as TemplateCategory, reason: "Category changed by Meta" });
          break;
        case "phone_number_quality_update":
          out.qualityUpdates.push({ displayPhone: String(v.display_phone_number), event: String(v.event), limit: v.current_limit });
          break;
        default:
          out.ignored.push(String(change.field));
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Graph API client
// ---------------------------------------------------------------------------------------------

export interface WaTokenSource {
  /** System-user access token for the WABA (stored in Supabase Vault). */
  token(number: WaNumber): Promise<string>;
}

export interface WaSendOptions {
  /** Media ids already uploaded for attachments, in the same order as final.attachments. */
  mediaIds?: string[];
}

export interface WaProvider {
  send(number: WaNumber, final: WaFinalMessage, opts?: WaSendOptions): Promise<{ wamid: string; raw?: string }>;
  uploadMedia(number: WaNumber, file: { filename: string; mimeType: string; content: Uint8Array }): Promise<string>;
  downloadMedia(number: WaNumber, mediaId: string, maxBytes?: number): Promise<{ bytes: Uint8Array; mimeType: string; sha256?: string }>;
  markRead(number: WaNumber, wamid: string): Promise<void>;
  listTemplates(number: WaNumber): Promise<Omit<WaTemplate, "id" | "businessId" | "purpose" | "ownerApproved" | "active" | "updatedAt" | "variables">[]>;
  numberHealth(number: WaNumber): Promise<{ qualityRating?: string; messagingLimitTier?: string; verifiedName?: string; displayPhone?: string; codeVerification?: string; nameStatus?: string }>;
}

/** Meta error codes we treat specially. */
export function classifyWaError(status: number, code: number | undefined, message: string): ProviderError {
  if (status === 401 || code === 190) return new ProviderError("auth", `WhatsApp access token rejected: ${message}`, status);
  if (code === 131047) return new ProviderError("rejected", "More than 24 hours since the customer's last message — use an approved template.", status);
  if (code === 130429 || code === 131056 || code === 80007 || status === 429) return new ProviderError("rate_limited", `WhatsApp rate limit: ${message}`, status);
  if (code === 131026 || code === 131051 || code === 131053 || (code && code >= 132000 && code < 133000) || code === 368 || code === 131031) return new ProviderError("rejected", `WhatsApp rejected the message (${code}): ${message}`, status);
  if (status >= 500) return new ProviderError("unavailable", `WhatsApp service error ${status}: ${message}`, status);
  return new ProviderError("rejected", `WhatsApp error ${code ?? status}: ${message}`, status);
}

export class CloudApiProvider implements WaProvider {
  constructor(private tokens: WaTokenSource, private fetchImpl: typeof fetch = fetch, private version = DEFAULT_GRAPH_VERSION, private timeoutMs = 20000, private base = "https://graph.facebook.com") {}

  private async call(number: WaNumber, path: string, init: RequestInit = {}, raw = false): Promise<Any> {
    const token = await this.tokens.token(number);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(path.startsWith("https://") ? path : `${this.base}/${this.version}/${path}`, { ...init, signal: ctl.signal, headers: { authorization: `Bearer ${token}`, ...(init.body && typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) } });
    } catch (e) {
      clearTimeout(timer);
      const aborted = e instanceof Error && e.name === "AbortError";
      throw new ProviderError(aborted ? "timeout" : "network", aborted ? "WhatsApp request timed out" : `Network error: ${e instanceof Error ? e.message : String(e)}`);
    }
    clearTimeout(timer);
    if (raw && res.ok) return res;
    const text = await res.text();
    let data: Any = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    if (!res.ok) throw classifyWaError(res.status, data?.error?.code, data?.error?.message ?? text.slice(0, 200));
    return data;
  }

  async send(number: WaNumber, final: WaFinalMessage, opts: WaSendOptions = {}) {
    const base = { messaging_product: "whatsapp", recipient_type: "individual", to: final.to.replace(/\D/g, ""), ...(final.replyToWamid ? { context: { message_id: final.replyToWamid } } : {}) };
    let payload: Record<string, unknown>;
    if (final.kind === "template" && final.template) {
      payload = { ...base, type: "template", template: { name: final.template.name, language: { code: final.template.language }, components: final.template.variables.length ? [{ type: "body", parameters: final.template.variables.map((text) => ({ type: "text", text })) }] : [] } };
    } else if (final.attachments.length && opts.mediaIds?.[0]) {
      // One document with the message text as its caption.
      payload = { ...base, type: "document", document: { id: opts.mediaIds[0], filename: final.attachments[0].filename, caption: final.body.slice(0, 1024) } };
    } else {
      payload = { ...base, type: "text", text: { body: final.body, preview_url: false } };
    }
    const data = await this.call(number, `${number.phoneNumberId}/messages`, { method: "POST", body: JSON.stringify(payload) });
    const wamid = data?.messages?.[0]?.id;
    if (!wamid) throw new ProviderError("network", "WhatsApp accepted the request but returned no message id");
    return { wamid: String(wamid), raw: JSON.stringify(data).slice(0, 500) };
  }

  async uploadMedia(number: WaNumber, file: { filename: string; mimeType: string; content: Uint8Array }) {
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", file.mimeType);
    form.set("file", new Blob([file.content as BlobPart], { type: file.mimeType }), file.filename);
    const data = await this.call(number, `${number.phoneNumberId}/media`, { method: "POST", body: form });
    return String(data.id);
  }

  async downloadMedia(number: WaNumber, mediaId: string, maxBytes = 16 * 1024 * 1024) {
    const meta = await this.call(number, `${encodeURIComponent(mediaId)}?phone_number_id=${number.phoneNumberId}`);
    if (Number(meta.file_size ?? 0) > maxBytes) throw new ProviderError("rejected", "Media file is too large to process");
    const url = String(meta.url ?? "");
    // Media URLs are only fetched from Meta's own CDN hosts.
    if (!/^https:\/\/([a-z0-9-]+\.)*(fbsbx\.com|whatsapp\.net|facebook\.com|fbcdn\.net)\//i.test(url)) throw new ProviderError("rejected", "Unexpected media host");
    const res = (await this.call(number, url, {}, true)) as Response;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw new ProviderError("rejected", "Media file is too large to process");
    return { bytes, mimeType: String(meta.mime_type ?? "application/octet-stream"), sha256: meta.sha256 };
  }

  async markRead(number: WaNumber, wamid: string) {
    await this.call(number, `${number.phoneNumberId}/messages`, { method: "POST", body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: wamid }) });
  }

  async listTemplates(number: WaNumber) {
    const out: Awaited<ReturnType<WaProvider["listTemplates"]>> = [];
    let path: string | null = `${number.wabaId}/message_templates?fields=id,name,status,category,language,components&limit=100`;
    for (let page = 0; path && page < 20; page++) {
      const data: Any = await this.call(number, path);
      for (const t of data.data ?? []) {
        const body = (t.components ?? []).find((c: Any) => c.type === "BODY")?.text ?? "";
        out.push({ name: t.name, category: t.category, language: t.language, body, metaStatus: t.status, metaTemplateId: t.id });
      }
      path = data.paging?.next ?? null;
    }
    return out;
  }

  async numberHealth(number: WaNumber) {
    const d = await this.call(number, `${number.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status,name_status`);
    return { qualityRating: d.quality_rating, messagingLimitTier: d.messaging_limit_tier, verifiedName: d.verified_name, displayPhone: d.display_phone_number, codeVerification: d.code_verification_status, nameStatus: d.name_status };
  }
}
