import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  guestAttemptHash,
  isAttempt,
  type ActionAttempt,
} from "../action-attempt";
import type { Sql, TransactionSql } from "postgres";
import { SystemClock, type Clock } from "../clock";
import { sqlClient, type DatabaseClient } from "../db/client";

const DAY = 86_400_000;
export type GuestSql = Sql | TransactionSql;
export interface GuestContactAuthority {
  homeId: string;
  partyId: string;
  invitationId: string;
}
export interface GuestContactState {
  deliveryFailed?: boolean;
  deliveryUnknown?: boolean;
  status: "no_contact" | "unverified" | "enabled" | "disabled";
  email: string | null;
}
export class GuestContactError extends Error {
  constructor(readonly code: "invalid" | "unavailable" | "rate_limit") {
    super(code);
    this.name = "GuestContactError";
  }
}
export interface GuestContactRow {
  id: string;
  invitation_id: string;
  home_id: string;
  party_id: string;
  email: string;
  locale: "en" | "es";
  generation: number;
  consent: boolean;
  verified_at: Date | null;
  requested_at: Date;
  rate_window_at: Date;
  rate_count: number;
  link_token: string;
  link_token_expires_at: Date;
}
interface Capability {
  purpose: "verify" | "return";
  contactId: string;
  invitationId: string;
  generation: number;
  fingerprint: string;
  expires: number;
}
const capabilitySchema = z.object({
  purpose: z.enum(["verify", "return"]),
  contactId: z.uuid(),
  invitationId: z.uuid(),
  generation: z.number().int().positive(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  expires: z.number().int().positive(),
});
const registration = z.object({
  email: z
    .email()
    .max(254)
    .transform((v) => v.trim().toLowerCase()),
  locale: z.enum(["en", "es"]),
  consent: z.literal(true),
  verifiedGoogle: z.boolean().optional(),
});
function tokenSecret(secret?: string) {
  const value = secret ?? process.env.LINK_TOKEN_SECRET;
  if (!value) throw new GuestContactError("unavailable");
  return value;
}
function mac(value: string, secret: string) {
  return createHmac("sha256", secret).update(value).digest("hex");
}
function fingerprint(row: GuestContactRow, secret: string) {
  return mac(`guest-invitation-fingerprint:v1:${row.link_token}`, secret);
}

function returnExpiry(row: GuestContactRow, now: Date) {
  return Math.min(
    now.getTime() + 30 * DAY,
    new Date(row.link_token_expires_at).getTime(),
  );
}

export function mintGuestCapability(
  row: GuestContactRow,
  purpose: Capability["purpose"],
  now: Date,
  secret?: string,
): string {
  const key = tokenSecret(secret);
  const expires =
    purpose === "return"
      ? returnExpiry(row, now)
      : Math.min(
          now.getTime() + DAY,
          new Date(row.link_token_expires_at).getTime(),
        );
  const payload: Capability = {
    purpose,
    contactId: row.id,
    invitationId: row.invitation_id,
    generation: row.generation,
    fingerprint: fingerprint(row, key),
    expires,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${mac(`guest-capability:v1:${purpose}:${encoded}`, key)}`;
}
function readCapability(
  raw: string,
  purpose: Capability["purpose"],
  now: Date,
  secret?: string,
): Capability | null {
  if (raw.length > 2048) return null;
  const parts = raw.split(".");
  if (parts.length !== 2 || !/^[a-f0-9]{64}$/.test(parts[1]!)) return null;
  try {
    const parsed = capabilitySchema.safeParse(
      JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")),
    );
    if (
      !parsed.success ||
      parsed.data.purpose !== purpose ||
      parsed.data.expires <= now.getTime()
    )
      return null;
    const expected = mac(
      `guest-capability:v1:${purpose}:${parts[0]}`,
      tokenSecret(secret),
    );
    if (
      !timingSafeEqual(
        Buffer.from(expected, "hex"),
        Buffer.from(parts[1]!, "hex"),
      )
    )
      return null;
    return parsed.data;
  } catch {
    return null;
  }
}
export async function loadLiveGuestContact(
  sql: GuestSql,
  contactId: string,
  now: Date,
): Promise<GuestContactRow | null> {
  const [row] = await sql<GuestContactRow[]>`
    select contact.id, contact.invitation_id, contact.home_id, contact.party_id, contact.email, contact.locale,
      contact.generation, contact.consent, contact.verified_at, contact.requested_at, contact.rate_window_at,
      contact.rate_count, invitation.link_token, invitation.link_token_expires_at
    from public.guest_contacts contact
    join public.invitations invitation on invitation.id=contact.invitation_id and invitation.home_id=contact.home_id and invitation.party_id=contact.party_id
    where contact.id=${contactId} and invitation.status<>'cancelled'
      and invitation.link_token_revoked_at is null and invitation.link_token is not null
      and invitation.link_token_expires_at>${now.toISOString()}
  `;
  return row ?? null;
}
async function contactForCapability(
  sql: GuestSql,
  raw: string,
  purpose: Capability["purpose"],
  now: Date,
  secret?: string,
  verified = purpose === "return",
) {
  const payload = readCapability(raw, purpose, now, secret);
  if (!payload) return null;
  const row = await loadLiveGuestContact(sql, payload.contactId, now);
  if (
    !row ||
    !row.consent ||
    row.generation !== payload.generation ||
    row.invitation_id !== payload.invitationId ||
    fingerprint(row, tokenSecret(secret)) !== payload.fingerprint
  )
    return null;
  if (verified !== Boolean(row.verified_at)) return null;
  return { row, payload };
}
async function assertAuthority(
  sql: GuestSql,
  authority: GuestContactAuthority,
  now: Date,
  lock = false,
) {
  if (lock)
    await sql`select pg_advisory_xact_lock(hashtextextended(${authority.homeId}::text, 0))`;
  const [invitation] = await sql<{ id: string }[]>`
    select invitation.id from public.invitations invitation
    where invitation.id=${authority.invitationId} and invitation.home_id=${authority.homeId} and invitation.party_id=${authority.partyId}
      and invitation.status<>'cancelled' and invitation.link_token_revoked_at is null
      and invitation.link_token is not null and invitation.link_token_expires_at>${now.toISOString()}
    ${lock ? sql`for update of invitation` : sql``}
  `;
  if (!invitation) throw new GuestContactError("unavailable");
}

interface ContactFields {
  email: string | null;
  consent: boolean | null;
  verified_at: Date | null;
}
interface DeliveryFields {
  failed: boolean | null;
  unknown: boolean | null;
}
function state(row: ContactFields | undefined): GuestContactState {
  return {
    status:
      row?.email == null
        ? "no_contact"
        : !row.consent
          ? "disabled"
          : row.verified_at
            ? "enabled"
            : "unverified",
    email: row?.email ?? null,
  };
}

function displayState(
  row: (ContactFields & Partial<DeliveryFields>) | undefined,
): GuestContactState {
  return {
    ...state(row),
    deliveryFailed: row?.failed ?? false,
    ...(row?.consent && !row.verified_at && row.unknown
      ? { deliveryUnknown: true }
      : {}),
  };
}

/** My visits passes the verified account ID. The write action checks the claim again. */
export async function listAccountEmailState(
  database: DatabaseClient,
  userId: string,
  clock?: Clock,
) {
  const sql = sqlClient(database);
  const rows = await sql<
    (ContactFields &
      DeliveryFields & {
        id: string;
        family_name: string;
        available: boolean;
      })[]
  >`
    with owned as (
      select i.id, i.home_id, i.party_id, i.created_at, p.family_name,
        i.link_token is not null as available
      from public.invitations i
      join public.parties p on p.home_id = i.home_id and p.id = i.party_id
      where p.auth_user_id = ${userId} and i.status <> 'cancelled'
        and i.link_token_revoked_at is null
        and i.link_token_expires_at > ${clock ? clock.now().toISOString() : sql`now()`}
      order by i.created_at desc, i.id
      limit 100
    )
    select distinct on (i.created_at, i.id)
      i.id, i.family_name, i.available, c.email, c.consent, c.verified_at,
      d.status = 'failed' and d.error_name <> 'UnknownDelivery' as failed,
      d.status = 'failed' and d.error_name = 'UnknownDelivery' and d.kind = 'verification' as unknown
    from owned i
    left join public.guest_contacts c on i.available and c.invitation_id = i.id
      and c.home_id = i.home_id and c.party_id = i.party_id
    left join public.guest_email_outbox d on d.contact_id = c.id
      and d.home_id = c.home_id and d.generation = c.generation
    order by i.created_at desc, i.id, d.created_at desc, d.id desc
  `;
  return rows.map((row) => ({
    invitationId: row.id,
    familyName: row.family_name,
    state: row.available ? displayState(row) : null,
  }));
}
export async function loadGuestContact(
  database: DatabaseClient,
  authority: GuestContactAuthority,
  clock: Clock = new SystemClock(),
): Promise<GuestContactState> {
  const sql = sqlClient(database);
  await assertAuthority(sql, authority, clock.now());
  const [row] = await sql<
    (ContactFields & { id: string; generation: number })[]
  >`select id,generation,email,consent,verified_at from public.guest_contacts where invitation_id=${authority.invitationId} and home_id=${authority.homeId} and party_id=${authority.partyId}`;
  const [failure] = row
    ? await sql<DeliveryFields[]>`
    select status='failed' and error_name<>'UnknownDelivery' as failed,
      status='failed' and error_name='UnknownDelivery' and kind='verification' as unknown
    from public.guest_email_outbox where contact_id=${row.id} and generation=${row.generation}
    order by created_at desc,id desc limit 1
  `
    : [];
  return displayState(row && { ...row, ...failure });
}
export async function registerGuestContact(
  database: DatabaseClient,
  input: GuestContactAuthority & {
    email: string;
    locale: "en" | "es";
    consent: true;
    verifiedGoogle?: boolean;
  },
  clock: Clock = new SystemClock(),
  secret?: string,
): Promise<GuestContactState> {
  const parsed = registration.safeParse(input);
  if (!parsed.success) throw new GuestContactError("invalid");
  const value = parsed.data,
    now = clock.now();
  return sqlClient(database).begin(async (tx) => {
    await assertAuthority(tx, input, now, true);
    tokenSecret(secret);
    const [prior] = await tx<
      Pick<GuestContactRow, "rate_window_at" | "rate_count">[]
    >`select rate_window_at,rate_count from public.guest_contacts where invitation_id=${input.invitationId} for update`;
    // Reset only after 24 hours without enrollment, preventing a burst of
    // additional sends across a fixed window boundary.
    const sameWindow =
      prior && now.getTime() - new Date(prior.rate_window_at).getTime() < DAY;
    if (sameWindow && prior.rate_count >= 3)
      throw new GuestContactError("rate_limit");
    const [contact] = await tx<
      (ContactFields & { id: string; generation: number })[]
    >`
      insert into public.guest_contacts(invitation_id,home_id,party_id,email,locale,consent,verified_at,requested_at,rate_window_at,rate_count,updated_at)
      values(${input.invitationId},${input.homeId},${input.partyId},${value.email},${value.locale},true,${value.verifiedGoogle ? now.toISOString() : null},${now.toISOString()},${now.toISOString()},1,${now.toISOString()})
      on conflict(invitation_id) do update set email=excluded.email,locale=excluded.locale,consent=true,
        verification_attempt_hash=null,verified_return_expires_at=null,
        verified_at=excluded.verified_at,requested_at=excluded.requested_at,generation=guest_contacts.generation+1,
        rate_window_at=${now.toISOString()},
        rate_count=${sameWindow ? prior.rate_count + 1 : 1},updated_at=excluded.updated_at
      returning id,generation,email,consent,verified_at
    `;
    if (!contact) throw new GuestContactError("unavailable");
    await tx`update public.guest_email_outbox set status='cancelled',claim_token=null,lease_until=null,error_name='ContactChanged' where contact_id=${contact.id} and status in ('queued','sending','failed')`;
    if (!value.verifiedGoogle)
      await tx`
      insert into public.guest_email_outbox(home_id,contact_id,generation,kind,source_id,available_at,created_at)
      values(${input.homeId},${contact.id},${contact.generation},'verification',${contact.id},${now.toISOString()},${now.toISOString()})
    `;
    return state(contact);
  });
}
export async function disableGuestContact(
  database: DatabaseClient,
  authority: GuestContactAuthority,
  clock: Clock = new SystemClock(),
): Promise<GuestContactState> {
  const now = clock.now();
  return sqlClient(database).begin(async (tx) => {
    await assertAuthority(tx, authority, now, true);
    const [row] = await tx<
      (ContactFields & { id: string })[]
    >`update public.guest_contacts set consent=false,verification_attempt_hash=null,verified_return_expires_at=null,generation=generation+1,updated_at=${now.toISOString()} where invitation_id=${authority.invitationId} and home_id=${authority.homeId} and party_id=${authority.partyId} returning id,email,consent,verified_at`;
    if (row)
      await tx`update public.guest_email_outbox set status='cancelled',claim_token=null,lease_until=null,error_name='ConsentWithdrawn' where contact_id=${row.id} and status in ('queued','sending','failed')`;
    return state(row);
  });
}
export async function inspectGuestVerification(
  database: DatabaseClient,
  capability: string,
  clock: Clock = new SystemClock(),
  secret?: string,
): Promise<{ locale: "en" | "es" } | null> {
  const current = await contactForCapability(
    sqlClient(database),
    capability,
    "verify",
    clock.now(),
    secret,
  );
  return current ? { locale: current.row.locale } : null;
}
export async function verifyGuestContact(
  database: DatabaseClient,
  capability: string,
  clock: Clock = new SystemClock(),
  secret?: string,
  request: ActionAttempt = { mode: "submit" },
): Promise<{ capability: string; locale: "en" | "es" } | null> {
  const { attempt, mode } = request;
  if ((mode === "check" || attempt !== undefined) && !isAttempt(attempt))
    return null;
  const payload = readCapability(capability, "verify", clock.now(), secret);
  if (!payload) return null;
  const proof = attempt
    ? guestAttemptHash(
        "verify",
        attempt,
        [capability, payload.generation],
        secret,
      )
    : null;
  return sqlClient(database).begin(async (tx) => {
    // Registration and cancellation also acquire home, invitation, then contact.
    const [target] = await tx<{ home_id: string }[]>`
      select home_id, pg_advisory_xact_lock(hashtextextended(home_id::text,0))
      from public.guest_contacts contact
      where id=${payload.contactId} and invitation_id=${payload.invitationId}`;
    if (!target) return null;
    await tx`select invitation.id from public.invitations invitation
      where id=${payload.invitationId} and home_id=${target.home_id} for update`;
    await tx`select id from public.guest_contacts
      where id=${payload.contactId} and home_id=${target.home_id} for update`;
    const now = clock.now();
    const current = await contactForCapability(
      tx,
      capability,
      "verify",
      now,
      secret,
      mode === "check",
    );
    if (!current || current.row.home_id !== target.home_id) return null;
    const { row } = current;
    if (mode === "check") {
      const [confirmed] = await tx<
        { verified_return_expires_at: Date | string }[]
      >`
        select verified_return_expires_at from public.guest_contacts
        where id=${row.id} and verification_attempt_hash=${proof}
          and verified_return_expires_at is not null
          and verified_at<=clock_timestamp()
          and verified_at>clock_timestamp()-interval '15 minutes'`;
      if (!confirmed) return null;
      const cutoff = new Date(confirmed.verified_return_expires_at);
      if (!(cutoff > now)) return null;
      if (cutoff < new Date(row.link_token_expires_at))
        row.link_token_expires_at = cutoff;
    } else {
      const [verified] = await tx<{ id: string }[]>`
        update public.guest_contacts set verified_at=clock_timestamp(),updated_at=clock_timestamp(),
          verification_attempt_hash=${proof},verified_return_expires_at=${proof ? new Date(returnExpiry(row, now)).toISOString() : null}
        where id=${row.id} and generation=${row.generation} and consent and verified_at is null returning id`;
      if (!verified) return null;
      await tx`update public.guest_email_outbox set status='cancelled',claim_token=null,lease_until=null
        where contact_id=${verified.id} and kind='verification' and status in ('queued','sending','failed')`;
    }
    return {
      capability: mintGuestCapability(row, "return", now, secret),
      locale: row.locale,
    };
  });
}
export async function resolveGuestReturnCapability(
  database: DatabaseClient,
  capability: string,
  clock: Clock = new SystemClock(),
  secret?: string,
): Promise<
  (GuestContactAuthority & { locale: "en" | "es"; expiresAt: string }) | null
> {
  return resolveGuestReturnInTransaction(
    sqlClient(database),
    capability,
    clock.now(),
    secret,
  );
}

export async function resolveGuestReturnInTransaction(
  sql: GuestSql,
  capability: string,
  now: Date,
  secret?: string,
) {
  const current = await contactForCapability(
    sql,
    capability,
    "return",
    now,
    secret,
  );
  if (!current) return null;
  return {
    invitationId: current.row.invitation_id,
    homeId: current.row.home_id,
    partyId: current.row.party_id,
    locale: current.row.locale,
    expiresAt: new Date(current.payload.expires).toISOString(),
  };
}
