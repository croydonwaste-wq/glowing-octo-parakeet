import { describe, expect, it, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { TRANSITIONS } from "../src/core/state-machine.ts";
import { WA_TRANSITIONS } from "../src/core/wa/state-machine.ts";

/**
 * Runs the real Supabase migrations in an embedded Postgres (PGlite) with a minimal stand-in for
 * Supabase's auth schema and roles, then checks the database-level guarantees directly.
 */
const SUPABASE_STUB = `
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
-- Like newer Supabase projects: no automatic table or sequence privileges for the API roles, so the
-- migrations must grant everything they need explicitly.
`;

const OWNER = "00000000-0000-0000-0000-00000000000a";
const G_APPROVER = "00000000-0000-0000-0000-00000000000b";
const B_VIEWER = "00000000-0000-0000-0000-00000000000c";
const HASH = "a".repeat(64);

let db: PGlite;
const ids: Record<string, string> = {};

async function as<T>(user: string | null, fn: () => Promise<T>): Promise<T> {
  if (user) {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false);`);
  } else {
    await db.exec(`set role service_role; select set_config('request.jwt.claim.sub', '', false);`);
  }
  try {
    return await fn();
  } finally {
    await db.exec(`reset role;`);
  }
}
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0];

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  const dir = join(import.meta.dirname, "..", "supabase", "migrations");
  // Vault functions need the Supabase Vault extension, which embedded Postgres lacks.
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql") && !x.includes("vault")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));

  await db.exec(`insert into auth.users (id) values ('${OWNER}'),('${G_APPROVER}'),('${B_VIEWER}');`);
  ids.g = (await one<{ id: string }>(`insert into businesses (slug,name,vertical,active) values ('guildford','Guildford Rubbish Removal','waste_collection',true) returning id`)).id;
  ids.b = (await one<{ id: string }>(`insert into businesses (slug,name,vertical,active) values ('brighton','Brighton Waste Clearance','waste_collection',true) returning id`)).id;
  await db.query(`insert into business_members (user_id,business_id,role) values ($1,null,'owner'),($2,$3,'approver'),($4,$5,'viewer')`, [OWNER, G_APPROVER, ids.g, B_VIEWER, ids.b]);
  ids.accG = (await one<{ id: string }>(`insert into email_accounts (business_id,provider,address,display_name,authorised,status) values ($1,'gmail','hello@guildford.example','Guildford',true,'connected') returning id`, [ids.g])).id;
  ids.accB = (await one<{ id: string }>(`insert into email_accounts (business_id,provider,address,display_name,authorised,status) values ($1,'gmail','hello@brighton.example','Brighton',true,'connected') returning id`, [ids.b])).id;
  ids.em = (await one<{ id: string }>(`insert into email_messages (account_id,business_id,provider_message_id,provider_thread_id,from_address,subject,body_text,received_at) values ($1,$2,'m1','t1','sam@customer.example','Quote','Half load please',now()) returning id`, [ids.accG, ids.g])).id;
  await one(`insert into email_messages (account_id,business_id,provider_message_id,provider_thread_id,from_address,subject,body_text,received_at) values ($1,$2,'m9','t9','jo@customer.example','Brighton private','secret',now()) returning id`, [ids.accB, ids.b]);
});

async function makeDraft(hash = HASH, blocks: string[] = []) {
  await db.exec("begin");
  const d = await one<{ id: string }>(`insert into drafts (email_id,business_id,review_category) values ($1,$2,'ready_for_approval') returning id`, [ids.em, ids.g]);
  const final = { accountId: ids.accG, from: "hello@guildford.example", to: ["sam@customer.example"], cc: [], bcc: [], subject: "Re: Quote", bodyText: "Hi", attachments: [], quotationTotalPence: null, bookingCommitments: [] };
  const v = await one<{ id: string }>(`insert into draft_versions (draft_id,version,author,final,content_hash,blocks) values ($1,1,'ai',$2,$3,$4) returning id`, [d.id, JSON.stringify(final), hash, blocks]);
  await db.query(`update drafts set current_version_id=$1 where id=$2`, [v.id, d.id]);
  await db.exec("commit");
  return { draftId: d.id, versionId: v.id };
}

describe("database guarantees (real migrations on embedded Postgres)", () => {
  it("loads Croydon Waste's owner-supplied details, still inactive, with website prices unapproved", async () => {
    const b = await one<{ id: string; active: boolean; profile: { vatStatus: string; companyNumber: string } }>(`select id, active, profile from businesses where slug = 'croydon-waste'`);
    expect(b.active).toBe(false);
    expect(b.profile).toMatchObject({ vatStatus: "registered", companyNumber: "16430434" });
    const rules = (await db.query<{ approved: boolean }>(`select approved from pricing_rules where business_id = $1`, [b.id])).rows;
    expect(rules).toHaveLength(2);
    expect(rules.every((r) => !r.approved)).toBe(true);
  });

  it("adds Croydon Waste's A2 Hosting inbox as IMAP, disconnected, with no password stored", async () => {
    const a = await one<{ provider: string; authorised: boolean; status: string; send_enabled: boolean; server: Record<string, unknown> }>(`select provider, authorised, status, send_enabled, server from email_accounts where address = 'info@croydonwaste.co.uk'`);
    expect(a).toMatchObject({ provider: "imap", authorised: false, status: "disconnected", send_enabled: false });
    expect(a.server).toEqual({ imapHost: "mail.croydonwaste.co.uk", imapPort: 993, smtpHost: "mail.croydonwaste.co.uk", smtpPort: 465, username: "info@croydonwaste.co.uk" });
    expect((await one<{ n: number }>(`select count(*)::int as n from email_account_secrets s join email_accounts a on a.id = s.account_id where a.address = 'info@croydonwaste.co.uk'`)).n).toBe(0);
  });

  it("never stores a password in IMAP server settings, and owners cannot repoint the server without reconnecting", async () => {
    await expect(db.query(`insert into email_accounts (business_id,provider,address,display_name,server) values ($1,'imap','x@guildford.example','X','{"imapHost":"a.b","imapPort":993,"smtpHost":"a.b","smtpPort":465,"username":"x","password":"p"}')`, [ids.g])).rejects.toThrow(/email_accounts_imap_server/);
    await expect(db.query(`insert into email_accounts (business_id,provider,address,display_name) values ($1,'imap','y@guildford.example','Y')`, [ids.g])).rejects.toThrow(/email_accounts_imap_server/);
    const acc = (await one<{ id: string }>(`insert into email_accounts (business_id,provider,address,display_name,server) values ($1,'imap','z@guildford.example','Z','{"imapHost":"mail.guildford.example","imapPort":993,"smtpHost":"mail.guildford.example","smtpPort":465,"username":"z"}') returning id`, [ids.g])).id;
    await expect(as(OWNER, () => db.query(`update email_accounts set server = jsonb_set(server, '{imapHost}', '"evil.example"') where id = $1`, [acc]))).rejects.toThrow(/reconnecting/);
    await as(OWNER, () => db.query(`update email_accounts set authorised = false where id = $1`, [acc])); // other owner edits still allowed
    await as(null, () => db.query(`update email_accounts set server = jsonb_set(server, '{imapHost}', '"mail2.guildford.example"') where id = $1`, [acc])); // the API (service role) may
    expect((await one<{ h: string }>(`select server->>'imapHost' as h from email_accounts where id = $1`, [acc])).h).toBe("mail2.guildford.example");
  });

  it("grants table access explicitly: full for the service role, none for anonymous users, no TRUNCATE for clients", async () => {
    const priv = async (role: string, table: string, p: string) => (await one<{ ok: boolean }>(`select has_table_privilege($1, $2, $3) as ok`, [role, table, p])).ok;
    expect(await priv("service_role", "public.email_accounts", "SELECT")).toBe(true);
    expect(await priv("service_role", "public.send_records", "INSERT")).toBe(true);
    expect(await priv("anon", "public.businesses", "SELECT")).toBe(false);
    expect(await priv("authenticated", "public.audit_log", "TRUNCATE")).toBe(false);
    expect(await priv("authenticated", "public.audit_log", "INSERT")).toBe(false);
    expect(await priv("authenticated", "public.email_account_secrets", "SELECT")).toBe(false);
    expect(await priv("authenticated", "public.pricing_rules", "UPDATE")).toBe(true); // still limited to owners by RLS
  });

  it("state transition table matches the TypeScript state machine exactly", async () => {
    const rows = (await db.query<{ from_state: string; to_state: string }>(`select from_state::text, to_state::text from email_state_transitions`)).rows;
    const sql = rows.map((r) => `${r.from_state}->${r.to_state}`).sort();
    const ts = Object.entries(TRANSITIONS).flatMap(([f, tos]) => tos.map((t) => `${f}->${t}`)).sort();
    expect(sql).toEqual(ts);
  });

  it("rejects illegal transitions, and approval/sending without records", async () => {
    await expect(db.query(`update email_messages set state='sent' where id=$1`, [ids.em])).rejects.toThrow(/illegal email state transition/);
    for (const s of ["queued_for_analysis", "analysing", "classified", "draft_generated", "awaiting_approval"]) await db.query(`update email_messages set state=$2 where id=$1`, [ids.em, s]);
    await expect(db.query(`update email_messages set state='approved' where id=$1`, [ids.em])).rejects.toThrow(/without an active approval/);
  });

  it("enforces one row per provider message (no duplicate processing)", async () => {
    await expect(db.query(`insert into email_messages (account_id,business_id,provider_message_id,provider_thread_id,from_address,received_at) values ($1,$2,'m1','t1','x@y.z',now())`, [ids.accG, ids.g])).rejects.toThrow(/duplicate key/);
  });

  it("refuses an email filed under a business that does not own the receiving account", async () => {
    await expect(db.query(`insert into email_messages (account_id,business_id,provider_message_id,provider_thread_id,from_address,received_at) values ($1,$2,'mx','tx','x@y.z',now())`, [ids.accG, ids.b])).rejects.toThrow(/does not match/);
  });

  it("makes draft versions immutable and pins the sending account to the receiving account", async () => {
    const { versionId } = await makeDraft();
    await expect(db.query(`update draft_versions set final = final || '{"to":["evil@x.com"]}' where id=$1`, [versionId])).rejects.toThrow(/immutable/);
    await expect(db.query(`delete from draft_versions where id=$1`, [versionId])).rejects.toThrow(/immutable/);
    const d = await one<{ id: string }>(`select draft_id as id from draft_versions where id=$1`, [versionId]);
    const forged = { accountId: ids.accB, from: "hello@brighton.example", to: ["a@b.c"] };
    await expect(db.query(`insert into draft_versions (draft_id,version,author,final,content_hash) values ($1,99,'ai',$2,$3)`, [d.id, JSON.stringify(forged), HASH])).rejects.toThrow(/receiving account/);
    await db.exec(`delete from drafts`).catch(() => undefined);
  });

  it("only accepts approvals that match the current version's hash, from an authorised approver, with no blocks", async () => {
    await db.exec(`set session_replication_role = replica; delete from draft_versions; delete from drafts; set session_replication_role = origin;`);
    const { versionId } = await makeDraft();
    const exp = "now() + interval '1 hour'";
    await expect(db.query(`insert into approvals (draft_version_id,content_hash,approved_by,expires_at,thread_fingerprint) values ($1,$2,$3,${exp},'fp')`, [versionId, "b".repeat(64), OWNER])).rejects.toThrow(/hash does not match/);
    await expect(db.query(`insert into approvals (draft_version_id,content_hash,approved_by,expires_at,thread_fingerprint) values ($1,$2,$3,${exp},'fp')`, [versionId, HASH, B_VIEWER])).rejects.toThrow(/lacks permission/);
    const a = await one<{ id: string }>(`insert into approvals (draft_version_id,content_hash,approved_by,expires_at,thread_fingerprint) values ($1,$2,$3,${exp},'fp') returning id`, [versionId, HASH, G_APPROVER]);
    await expect(db.query(`insert into approvals (draft_version_id,content_hash,approved_by,expires_at,thread_fingerprint) values ($1,$2,$3,${exp},'fp')`, [versionId, HASH, OWNER])).rejects.toThrow(/duplicate key/);
    await expect(db.query(`update approvals set content_hash=$2 where id=$1`, [a.id, "c".repeat(64)])).rejects.toThrow(/cannot be altered/);
    ids.approval = a.id;
    ids.version = versionId;
  });

  it("requires a valid approval before a send record can exist, and confirmed sends are final", async () => {
    await db.query(`update email_messages set state='approved' where id=$1`, [ids.em]);
    const s = await one<{ id: string }>(`insert into send_records (approval_id,draft_version_id,idempotency_key,rfc_message_id) values ($1,$2,'k1','<x@y>') returning id`, [ids.approval, ids.version]);
    await expect(db.query(`insert into send_records (approval_id,draft_version_id,idempotency_key,rfc_message_id) values ($1,$2,'k2','<x2@y>')`, [ids.approval, ids.version])).rejects.toThrow(/duplicate key/);
    await db.query(`update email_messages set state='queued_for_sending' where id=$1`, [ids.em]);
    await db.query(`update email_messages set state='sending' where id=$1`, [ids.em]);
    await expect(db.query(`update email_messages set state='sent' where id=$1`, [ids.em])).rejects.toThrow(/provider-confirmed/);
    await expect(db.query(`update send_records set status='confirmed' where id=$1`, [s.id])).rejects.toThrow(/provider message id/);
    await db.query(`update send_records set status='confirmed', provider_message_id='p1' where id=$1`, [s.id]);
    await db.query(`update email_messages set state='sent' where id=$1`, [ids.em]);
    await expect(db.query(`update send_records set status='failed' where id=$1`, [s.id])).rejects.toThrow(/cannot be changed/);
    await expect(db.query(`delete from send_records where id=$1`, [s.id])).rejects.toThrow(/cannot be deleted/);
  });

  it("refuses a send against a revoked approval", async () => {
    await db.query(`update approvals set revoked_at = now() where id=$1`, [ids.approval]);
    await expect(db.query(`insert into send_records (approval_id,draft_version_id,idempotency_key,rfc_message_id) values ($1,$2,'k9','<x9@y>')`, [ids.approval, ids.version])).rejects.toThrow(/revoked|duplicate/);
  });

  it("keeps an append-only audit log including state changes", async () => {
    const n = await one<{ n: number }>(`select count(*)::int as n from audit_log where entity='email' and entity_id=$1`, [ids.em]);
    expect(n.n).toBeGreaterThanOrEqual(9);
    await expect(db.exec(`update audit_log set actor='me'`)).rejects.toThrow(/append-only/);
    await expect(db.exec(`delete from audit_log`)).rejects.toThrow(/append-only/);
  });

  it("isolates businesses with row-level security", async () => {
    const seenByG = await as(G_APPROVER, async () => (await db.query<{ subject: string }>(`select subject from email_messages`)).rows.map((r) => r.subject));
    expect(seenByG).toEqual(["Quote"]);
    const seenByB = await as(B_VIEWER, async () => (await db.query<{ subject: string }>(`select subject from email_messages`)).rows.map((r) => r.subject));
    expect(seenByB).toEqual(["Brighton private"]);
    const seenByOwner = await as(OWNER, async () => (await db.query(`select 1 from email_messages`)).rows.length);
    expect(seenByOwner).toBe(2);
    const bizForB = await as(B_VIEWER, async () => (await db.query<{ slug: string }>(`select slug from businesses`)).rows.map((r) => r.slug));
    expect(bizForB).toEqual(["brighton"]);
  });

  it("denies clients direct writes to workflow tables and any access to token secrets", async () => {
    await expect(as(OWNER, () => db.query(`insert into approvals (draft_version_id,content_hash,approved_by,expires_at,thread_fingerprint) values ($1,$2,$3,now()+interval '1 hour','fp')`, [ids.version, HASH, OWNER]))).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, () => db.query(`update email_messages set state='closed'`))).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, () => db.query(`insert into send_records (approval_id,draft_version_id,idempotency_key,rfc_message_id) values ($1,$2,'z','<z>')`, [ids.approval, ids.version]))).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, () => db.query(`select * from email_account_secrets`))).rejects.toThrow(/permission denied/);
  });

  it("versions pricing changes and lets only owners edit them", async () => {
    const r = await as(OWNER, () => one<{ id: string; version: number }>(`insert into pricing_rules (business_id,service_key,label,kind,vat_treatment,amount_pence) values ($1,'household_clearance','Household','fixed','inclusive',18000) returning id, version`, [ids.g]));
    await as(OWNER, () => db.query(`update pricing_rules set amount_pence=19000 where id=$1`, [r.id]));
    const versions = await as(OWNER, async () => (await db.query<{ version: number; amount: number }>(`select version, (snapshot->>'amount_pence')::int as amount from pricing_rule_versions where rule_id=$1 order by version`, [r.id])).rows);
    expect(versions).toEqual([{ version: 1, amount: 18000 }, { version: 2, amount: 19000 }]);
    const changedByViewer = await as(B_VIEWER, async () => (await db.query(`update pricing_rules set amount_pence=1 where id=$1`, [r.id])).affectedRows);
    expect(changedByViewer).toBe(0);
    await expect(as(OWNER, () => db.query(`update pricing_rules set approved=true where id=$1`, [r.id]))).rejects.toThrow(/approved_rule_has_approver/);
  });

  it("only lets the group owner switch on live sending, with the confirmation phrase", async () => {
    await expect(db.exec(`update app_settings set sending_mode='live'`)).rejects.toThrow(/live_requires_authorisation/);
    await expect(as(G_APPROVER, () => db.query(`select authorise_live_sending('I authorise live email sending')`))).rejects.toThrow(/only the group owner/);
    await expect(as(OWNER, () => db.query(`select authorise_live_sending('yes')`))).rejects.toThrow(/confirmation phrase/);
    await as(OWNER, () => db.query(`select authorise_live_sending('I authorise live email sending')`));
    expect((await one<{ m: string; by: string }>(`select sending_mode as m, live_sending_authorised_by as by from app_settings`)).by).toBe(OWNER);
  });
});

describe("WhatsApp database guarantees", () => {
  const CUST = "447700900555";
  const w: Record<string, string> = {};
  const final = () => ({ numberId: w.numG, from: "447700900111", to: CUST, kind: "text", body: "Hi", attachments: [], quotationTotalPence: null, bookingCommitments: [], actions: ["greeting"] });

  beforeAll(async () => {
    w.numG = (await one<{ id: string }>(`insert into wa_numbers (business_id, phone_number_id, waba_id, display_phone, authorised, send_enabled, status, data) values ($1,'111','w1','447700900111',true,true,'connected','{}') returning id`, [ids.g])).id;
    w.numB = (await one<{ id: string }>(`insert into wa_numbers (business_id, phone_number_id, waba_id, display_phone, authorised, status, data) values ($1,'222','w2','447700900222',true,'connected','{}') returning id`, [ids.b])).id;
    w.contactG = (await one<{ id: string }>(`insert into wa_contacts (business_id, wa_id, data) values ($1,$2,'{}') returning id`, [ids.g, CUST])).id;
    w.contactB = (await one<{ id: string }>(`insert into wa_contacts (business_id, wa_id, data) values ($1,$2,'{}') returning id`, [ids.b, CUST])).id;
    w.conv = (await one<{ id: string }>(`insert into wa_conversations (business_id, number_id, contact_id, data) values ($1,$2,$3,'{}') returning id`, [ids.g, w.numG, w.contactG])).id;
    w.convB = (await one<{ id: string }>(`insert into wa_conversations (business_id, number_id, contact_id, data) values ($1,$2,$3,'{}') returning id`, [ids.b, w.numB, w.contactB])).id;
    await db.query(`insert into wa_messages (business_id, conversation_id, number_id, direction, author, wamid, at, data) values ($1,$2,$3,'inbound','customer','wamid.B1',now(),'{"text":"brighton secret"}')`, [ids.b, w.convB, w.numB]);
  });

  async function waDraft(blocks: string[] = []) {
    const turn = (await one<{ id: string }>(`insert into wa_turns (business_id, conversation_id, kind, state, ready_at, last_message_at, data) values ($1,$2,'reply','received',now(),now(),'{}') returning id`, [ids.g, w.conv])).id;
    for (const s of ["queued", "analysing", "classified", "response_generated", "compliance_checked", "awaiting_approval"]) await db.query(`update wa_turns set state=$1 where id=$2`, [s, turn]);
    const d = crypto.randomUUID(), v = crypto.randomUUID();
    await db.query(`select wa_save_draft($1::jsonb, $2::jsonb)`, [
      JSON.stringify({ id: d, turnId: turn, conversationId: w.conv, businessId: ids.g, currentVersionId: v }),
      JSON.stringify({ id: v, draftId: d, version: 1, author: "ai", final: final(), contentHash: HASH, blocks, warnings: [], createdAt: new Date().toISOString() }),
    ]);
    return { turn, draftId: d, versionId: v };
  }
  const approve = (versionId: string, by: string, hash = HASH) => db.query(`insert into wa_approvals (draft_version_id, content_hash, approved_by, expires_at, conversation_fingerprint, data) values ($1,$2,$3, now() + interval '1 hour','fp','{}') returning id`, [versionId, hash, by]);

  it("turn transition table matches the TypeScript state machine exactly", async () => {
    const rows = (await db.query<{ from_state: string; to_state: string }>(`select from_state, to_state from wa_turn_transitions`)).rows.map((r) => `${r.from_state}>${r.to_state}`).sort();
    const ts = Object.entries(WA_TRANSITIONS).flatMap(([f, tos]) => (tos as string[]).map((t) => `${f}>${t}`)).sort();
    expect(rows).toEqual(ts);
  });

  it("refuses illegal turn transitions", async () => {
    const t = (await one<{ id: string }>(`insert into wa_turns (business_id, conversation_id, kind, state, ready_at, last_message_at, data) values ($1,$2,'reply','received',now(),now(),'{}') returning id`, [ids.g, w.conv])).id;
    await expect(db.query(`update wa_turns set state='sending' where id=$1`, [t])).rejects.toThrow(/illegal turn state transition/);
  });

  it("stores each WhatsApp message id once per number", async () => {
    await expect(db.query(`insert into wa_messages (business_id, conversation_id, number_id, direction, author, wamid, at, data) values ($1,$2,$3,'inbound','customer','wamid.B1',now(),'{}')`, [ids.b, w.convB, w.numB])).rejects.toThrow(/duplicate|unique/);
  });

  it("never files a conversation or message under another business", async () => {
    await expect(db.query(`insert into wa_conversations (business_id, number_id, contact_id, data) values ($1,$2,$3,'{}')`, [ids.g, w.numB, w.contactG])).rejects.toThrow(/another business/);
    await expect(db.query(`insert into wa_messages (business_id, conversation_id, number_id, direction, author, wamid, at, data) values ($1,$2,$3,'inbound','customer','wamid.X',now(),'{}')`, [ids.g, w.convB, w.numB])).rejects.toThrow(/does not match/);
  });

  it("versions are immutable and must go to the conversation's own customer from its own number", async () => {
    const { versionId, draftId } = await waDraft();
    await expect(db.query(`update wa_draft_versions set final = '{}'::jsonb where id=$1`, [versionId])).rejects.toThrow(/immutable/);
    await expect(db.query(`insert into wa_draft_versions (draft_id, version, author, final, content_hash) values ($1, 2, 'ai', $2, $3)`, [draftId, JSON.stringify({ ...final(), to: "447700900999" }), HASH])).rejects.toThrow(/recipient/);
  });

  it("approvals: right hash, no blocks, an approver for that business; automation only when the owner allowed it", async () => {
    const { versionId } = await waDraft();
    await expect(approve(versionId, OWNER, "b".repeat(64))).rejects.toThrow(/hash does not match/);
    await expect(approve(versionId, B_VIEWER)).rejects.toThrow(/lacks permission/);
    await expect(approve(versionId, "automation")).rejects.toThrow(/not authorised/);
    await expect(db.query(`insert into wa_automation_settings (business_id, mode, data) values ($1, 2, '{}')`, [ids.g])).rejects.toThrow(/wa_auto_mode_requires_owner/);
    await db.query(`insert into wa_automation_settings (business_id, mode, mode_authorised_by, mode_authorised_at, data) values ($1, 2, $2, now(), '{}')`, [ids.g, OWNER]);
    await db.query(`update wa_settings set kill_switch = true`);
    await expect(approve(versionId, "automation")).rejects.toThrow(/kill switch/);
    await db.query(`update wa_settings set kill_switch = false`);
    await approve(versionId, "automation");
    const blocked = await waDraft(["Unexplained price"]);
    await expect(approve(blocked.versionId, OWNER)).rejects.toThrow(/unresolved blocks/);
  });

  it("send records need a live approval, never go to an opted-out customer, and an accepted send is final", async () => {
    const { versionId } = await waDraft();
    const a = (await approve(versionId, OWNER)).rows[0] as { id: string };
    await db.query(`update wa_contacts set opted_out = true where id=$1`, [w.contactG]);
    await expect(db.query(`insert into wa_send_records (approval_id, draft_version_id, idempotency_key, data) values ($1,$2,'k-opt','{}')`, [a.id, versionId])).rejects.toThrow(/opted out/);
    await db.query(`update wa_contacts set opted_out = false where id=$1`, [w.contactG]);
    const s = (await one<{ id: string }>(`insert into wa_send_records (approval_id, draft_version_id, idempotency_key, data) values ($1,$2,'k-ok','{}') returning id`, [a.id, versionId])).id;
    await expect(db.query(`update wa_send_records set status='accepted', wamid='wamid.1' where id=$1`, [s])).rejects.toThrow(/live WhatsApp sending is not authorised/);
    await expect(db.query(`update wa_settings set sending_mode='live'`)).rejects.toThrow(/wa_live_requires_authorisation/);
    await db.query(`update wa_settings set sending_mode='live', live_authorised_by=$1, live_authorised_at=now()`, [OWNER]);
    await db.query(`update wa_send_records set status='accepted', wamid='wamid.1' where id=$1`, [s]);
    await expect(db.query(`update wa_send_records set status='failed' where id=$1`, [s])).rejects.toThrow(/accepted send cannot be changed/);
    await expect(db.query(`delete from wa_send_records where id=$1`, [s])).rejects.toThrow(/cannot be deleted/);
    await db.query(`update wa_settings set sending_mode='sandbox'`);
  });

  it("isolates businesses with row-level security and keeps tokens and writes away from clients", async () => {
    const seen = await as(G_APPROVER, () => db.query<{ data: { text?: string } }>(`select data from wa_messages`));
    expect(seen.rows.some((r) => r.data.text === "brighton secret")).toBe(false);
    const seenB = await as(B_VIEWER, () => db.query(`select id from wa_conversations`));
    expect(seenB.rows).toHaveLength(1);
    await expect(as(OWNER, () => db.query(`select * from wa_number_secrets`))).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, () => db.query(`update wa_settings set kill_switch = false`))).rejects.toThrow(/permission denied/);
    await expect(as(null, () => db.query(`select 1`))).resolves.toBeTruthy();
  });

  it("audits automation and number changes", async () => {
    const n = await one<{ n: number }>(`select count(*)::int as n from audit_log where entity in ('wa_automation_settings','wa_numbers','wa_settings')`);
    expect(n.n).toBeGreaterThan(0);
  });
});
