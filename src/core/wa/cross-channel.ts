/**
 * Email ↔ WhatsApp duplicate detection (brief, phase 35). Customers are linked only on exact,
 * verifiable identifiers within the same business — never on names. A match is a suggestion for the
 * owner; records are not merged automatically, and consent stays per channel.
 */
export interface ChannelIdentity {
  businessId: string;
  channel: "email" | "whatsapp";
  id: string;
  phone?: string;
  email?: string;
  name?: string;
  postcode?: string;
}

export const normalisePhone = (p?: string) => {
  const d = (p ?? "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("0044")) return "44" + d.slice(4);
  if (d.startsWith("0") && d.length === 11) return "44" + d.slice(1);
  return d;
};

export function possibleDuplicates(subject: ChannelIdentity, others: ChannelIdentity[]): { other: ChannelIdentity; basis: string }[] {
  const out: { other: ChannelIdentity; basis: string }[] = [];
  const phone = normalisePhone(subject.phone);
  const email = subject.email?.trim().toLowerCase();
  for (const o of others) {
    if (o.businessId !== subject.businessId || (o.channel === subject.channel && o.id === subject.id)) continue;
    if (phone && phone.length >= 10 && normalisePhone(o.phone) === phone) out.push({ other: o, basis: "same phone number" });
    else if (email && o.email?.trim().toLowerCase() === email) out.push({ other: o, basis: "same email address" });
  }
  return out;
}
