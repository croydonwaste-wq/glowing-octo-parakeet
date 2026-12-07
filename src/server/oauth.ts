import type { EmailAccount } from "../core/types.ts";
import type { TokenSource } from "../providers/gmail.ts";
import { GMAIL_READ_SCOPES, GMAIL_SEND_SCOPES } from "../providers/gmail.ts";
import { GRAPH_READ_SCOPES, GRAPH_SEND_SCOPES } from "../providers/graph.ts";
import { ProviderError } from "../providers/types.ts";

export interface OAuthConfig {
  googleClientId?: string;
  googleClientSecret?: string;
  microsoftClientId?: string;
  microsoftClientSecret?: string;
  microsoftTenant?: string; // "common" or a tenant id
  redirectUri: string;
  /** HMAC key for signing the OAuth `state` parameter. */
  stateSecret: string;
}

export interface SecretStore {
  get(accountId: string, purpose: "read" | "send"): Promise<string | null>;
  put(accountId: string, purpose: "read" | "send", refreshToken: string, scopes: string[], expiresAt: string | null): Promise<void>;
}

const enc = new TextEncoder();
const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmac(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export interface OAuthState {
  accountId: string;
  purpose: "read" | "send";
  userId: string;
  exp: number;
}

export async function signState(s: OAuthState, secret: string): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(s)));
  return `${body}.${await hmac(secret, body)}`;
}

export async function verifyState(token: string, secret: string, now = Date.now()): Promise<OAuthState | null> {
  const [body, sig] = token.split(".");
  if (!body || !sig || (await hmac(secret, body)) !== sig) return null;
  const s = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))) as OAuthState;
  return s.exp > now ? s : null;
}

/** Consent URL. Read and send permissions are separate grants so monitoring never needs send rights. */
export function consentUrl(cfg: OAuthConfig, provider: EmailAccount["provider"], purpose: "read" | "send", state: string, loginHint: string): string {
  if (provider === "gmail") {
    const q = new URLSearchParams({ client_id: cfg.googleClientId ?? "", redirect_uri: cfg.redirectUri, response_type: "code", access_type: "offline", prompt: "consent", include_granted_scopes: "false", scope: (purpose === "read" ? GMAIL_READ_SCOPES : GMAIL_SEND_SCOPES).join(" "), state, login_hint: loginHint });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }
  const q = new URLSearchParams({ client_id: cfg.microsoftClientId ?? "", redirect_uri: cfg.redirectUri, response_type: "code", response_mode: "query", scope: (purpose === "read" ? GRAPH_READ_SCOPES : GRAPH_SEND_SCOPES).join(" "), state, login_hint: loginHint, prompt: "select_account" });
  return `https://login.microsoftonline.com/${cfg.microsoftTenant ?? "common"}/oauth2/v2.0/authorize?${q}`;
}

function tokenEndpoint(cfg: OAuthConfig, provider: EmailAccount["provider"]) {
  return provider === "gmail"
    ? { url: "https://oauth2.googleapis.com/token", id: cfg.googleClientId ?? "", secret: cfg.googleClientSecret ?? "" }
    : { url: `https://login.microsoftonline.com/${cfg.microsoftTenant ?? "common"}/oauth2/v2.0/token`, id: cfg.microsoftClientId ?? "", secret: cfg.microsoftClientSecret ?? "" };
}

export async function exchangeCode(cfg: OAuthConfig, provider: EmailAccount["provider"], code: string, fetchImpl: typeof fetch = fetch) {
  const ep = tokenEndpoint(cfg, provider);
  const res = await fetchImpl(ep.url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: cfg.redirectUri, client_id: ep.id, client_secret: ep.secret }) });
  if (!res.ok) throw new ProviderError("auth", `Token exchange failed (${res.status})`);
  const j = (await res.json()) as { access_token: string; refresh_token?: string; scope?: string; expires_in: number };
  if (!j.refresh_token) throw new ProviderError("auth", "Provider did not return a refresh token");
  return j;
}

/** Access tokens are kept in memory only, for the lifetime of the function instance. */
export class VaultTokenSource implements TokenSource {
  private cache = new Map<string, { token: string; exp: number }>();
  constructor(private cfg: OAuthConfig, private secrets: SecretStore, private fetchImpl: typeof fetch = fetch) {}

  async accessToken(account: EmailAccount, purpose: "read" | "send"): Promise<string> {
    const key = `${account.id}:${purpose}`;
    const hit = this.cache.get(key);
    if (hit && hit.exp > Date.now() + 60_000) return hit.token;
    // Reading can use the send grant only on Microsoft (Mail.ReadWrite); Gmail keeps them strictly separate.
    let refresh = await this.secrets.get(account.id, purpose);
    if (!refresh && purpose === "read" && account.provider === "microsoft") refresh = await this.secrets.get(account.id, "send");
    if (!refresh) throw new ProviderError("auth", `No ${purpose} authorisation stored for ${account.address}`);
    const ep = tokenEndpoint(this.cfg, account.provider);
    const res = await this.fetchImpl(ep.url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: ep.id, client_secret: ep.secret }) });
    if (!res.ok) throw new ProviderError("auth", `Token refresh failed (${res.status}) — reconnect ${account.address}`);
    const j = (await res.json()) as { access_token: string; refresh_token?: string; expires_in: number; scope?: string };
    // Microsoft rotates refresh tokens.
    if (j.refresh_token && j.refresh_token !== refresh) await this.secrets.put(account.id, purpose, j.refresh_token, (j.scope ?? "").split(" "), null);
    this.cache.set(key, { token: j.access_token, exp: Date.now() + j.expires_in * 1000 });
    return j.access_token;
  }
}
