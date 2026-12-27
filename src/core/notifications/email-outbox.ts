import type { Sql, TransactionSql } from "postgres";
import { verifiedHostDecisionContext } from "@/agent/host-decision-context";
import type { Clock } from "@/core/clock";
import { sqlClient, type DatabaseClient } from "@/core/db/client";
import type { HostEmailPingKind, HostEmailPingStatus } from "@/core/db/schema";
import { decisionReasonKey } from "@/lib/decision-reasons";
import { objectValue } from "@/lib/json-object";
import { parseServerEnvironment } from "@/lib/server/env";
import { currentSeason, type Season } from "@/lib/season";

import { escapeHtml, monoSpan, renderEmailDocument } from "./email-template";
import { lockHostEmail } from "./host-email-settings";
import { EmailNotSentError, sesSend, type EmailSender } from "./ses-client";

const FIVE_MINUTES = 5 * 60 * 1_000;
const MAX_ATTEMPTS = 3;
const OBSOLETE_NOTIFICATION = "ObsoleteNotification";

interface CandidateRow {
  source_id: string;
  kind: HostEmailPingKind;
  home_id: string;
  host_id: string;
  locale: "en" | "es";
  reason: unknown;
  party_name: string;
  to_address: string;
  existing_id: string | null;
  existing_status: HostEmailPingStatus | null;
  attempts: number;
}

export interface PendingPingCandidate {
  sourceId: string;
  kind: HostEmailPingKind;
  homeId: string;
  hostId: string;
  locale: "en" | "es";
  partyName: string;
  toAddress: string;
  reasonCode?: string;
  stay?: readonly [string, string];
  existingId: string | null;
  existingStatus: HostEmailPingStatus | null;
  attempts: number;
}

export interface DispatchResult {
  sent: number;
  skipped: number;
}

export interface PingContext {
  partyName: string;
  link: string;
  stay?: readonly [string, string];
  reasonCode?: string;
  season?: Season;
  fromAddress?: string;
}

export interface RenderedPing {
  subject: string;
  text: string;
  html: string;
}

/** A targeted read rechecks live eligibility even while the selected attempt is reserved. */
export async function selectPendingPings(
  database: DatabaseClient | TransactionSql,
  now: Date,
  target?: Pick<
    PendingPingCandidate,
    "kind" | "sourceId" | "hostId" | "homeId"
  >,
): Promise<PendingPingCandidate[]> {
  const sql = "$client" in database ? database.$client : database;
  // Restrict each source before its joins when revalidating one claimed ping.
  const decisionScope = target
    ? sql`d.id = ${target.sourceId} and d.home_id = ${target.homeId}
        and ${target.kind} = 'pending_decision'`
    : sql`true`;
  const escalationScope = target
    ? sql`notification.id = ${target.sourceId}
        and notification.home_id = ${target.homeId}
        and host.id = ${target.hostId}
        and ${target.kind} = 'reconfirm_escalation'`
    : sql`true`;
  const rows = await sql<CandidateRow[]>`
    with decisions as (
      select
        d.id as source_id,
        d.home_id,
        d.created_at,
        d.run_id,
        d.visit_id,
        d.reason
      from public.pending_decisions d
      where d.status = 'pending'
        and ${decisionScope}
        and d.created_at <= ${now.toISOString()}
        and d.created_at > ${now.toISOString()}::timestamptz - interval '7 days'
    ),
    decision_candidates as (
      select
        decisions.source_id,
        'pending_decision'::text as kind,
        decisions.home_id,
        decisions.created_at,
        host.id as host_id,
        host.locale,
        decisions.reason,
        coalesce(party.family_name, '') as party_name
      from decisions
      join public.hosts host on host.home_id = decisions.home_id
      left join public.runs run on run.id = decisions.run_id and run.home_id = decisions.home_id
      left join public.visits visit on visit.id = decisions.visit_id and visit.home_id = decisions.home_id
      left join public.invitations invitation on invitation.home_id = decisions.home_id and invitation.id = coalesce(
        visit.invitation_id,
        case
          when run.payload->>'invitationId' ~* '^[0-9a-f-]{36}$'
          then (run.payload->>'invitationId')::uuid
          else null
        end
      )
      left join public.parties party
        on party.id = coalesce(visit.party_id, invitation.party_id) and party.home_id = decisions.home_id
      where ${target ? sql`host.id = ${target.hostId}` : sql`true`}
        and (visit.id is null or visit.status <> 'cancelled')
        and (invitation.id is null or invitation.status <> 'cancelled')
        and not exists (
          select 1 from public.invitations withdrawn
          where decisions.home_id = withdrawn.home_id
            and withdrawn.status = 'cancelled'
            and run.session_id = 'inv_' || withdrawn.id::text
        )
    ),
    escalation_candidates as (
      select
        notification.id as source_id,
        'reconfirm_escalation'::text as kind,
        notification.home_id,
        notification.created_at,
        host.id as host_id,
        host.locale,
        null::jsonb as reason,
        coalesce(party.family_name, '') as party_name
      from public.notifications notification
      join public.homes home on home.id = notification.home_id
      join public.hosts host
        on host.id = notification.recipient_id
       and host.home_id = notification.home_id
      join public.visits visit on visit.id = notification.visit_id and visit.home_id = notification.home_id
      left join public.invitations invitation on invitation.id = visit.invitation_id and invitation.home_id = notification.home_id
      left join public.parties party on party.id = visit.party_id and party.home_id = notification.home_id
      where notification.kind = 'reconfirm_escalation'
        and ${escalationScope}
        and notification.created_at <= ${now.toISOString()}
        and notification.created_at > ${now.toISOString()}::timestamptz - interval '90 days'
        and notification.recipient_kind = 'host'
        and visit.status = 'escalated'
        and notification.created_at >= visit.reconfirm_requested_at
        and upper(visit.stay) > (${now.toISOString()}::timestamptz at time zone home.timezone)::date
        and (invitation.id is null or invitation.status <> 'cancelled')
    ),
    stay_request_candidates as (
      select r.id as source_id, 'pending_stay_request'::text as kind, r.home_id, r.created_at,
        host.id as host_id, host.locale,
        jsonb_build_object('arrival', lower(r.stay)::text, 'departure', upper(r.stay)::text) as reason,
        ''::text as party_name
      from public.stay_requests r
      join public.homes home on home.id = r.home_id
      join public.hosts host on host.home_id = r.home_id
      where r.status = 'pending'
        and r.created_at <= ${now.toISOString()}
        and r.created_at > ${now.toISOString()}::timestamptz - interval '90 days'
        and lower(r.stay) >= (${now.toISOString()}::timestamptz at time zone home.timezone)::date
        and ${
          target
            ? sql`r.id = ${target.sourceId} and r.home_id = ${target.homeId}
          and host.id = ${target.hostId} and ${target.kind} = 'pending_stay_request'`
            : sql`true`
        }
    ),
    candidates as (
      select * from stay_request_candidates
      union all
      select * from decision_candidates
      union all
      select * from escalation_candidates
    )
    select
      candidate.source_id,
      candidate.kind,
      candidate.home_id,
      candidate.host_id,
      candidate.locale,
      candidate.reason,
      candidate.party_name,
      claim.normalized_email as to_address,
      ping.id as existing_id,
      ping.status as existing_status,
      coalesce(ping.attempts, 0) as attempts
    from candidates candidate
    -- A host can have more than one host_identity_claims row (one per
    -- pre-provisioned address); pick a single deterministic address per
    -- host so a candidate never fans out into pings to more than one
    -- address, the same limit-1 convention the host page's own address
    -- lookup uses.
    join public.host_identity_claims claim
      on claim.normalized_email = (
        select claim2.normalized_email
        from public.host_identity_claims claim2
        where claim2.host_id = candidate.host_id
          and claim2.home_id = candidate.home_id
        order by claim2.normalized_email
        limit 1
      )
    left join public.host_notification_settings settings
      on settings.host_id = candidate.host_id
    left join public.host_email_pings ping
      on ping.kind = candidate.kind
     and ping.source_id = candidate.source_id
     and ping.host_id = candidate.host_id
    where coalesce(settings.email_pings, true)
      and ping.error_name is distinct from ${OBSOLETE_NOTIFICATION}
      and ${
        target
          ? sql`true`
          : sql`(ping.id is null or (
        ping.status in ('reserved','retryable') and ping.attempts < ${MAX_ATTEMPTS}
        and ping.next_action_at <= ${now.toISOString()}
      ))`
      }
    order by coalesce(ping.next_action_at,candidate.created_at),candidate.kind,candidate.source_id,candidate.host_id
    limit 25
  `;

  return rows.map((row) => {
    const context =
      row.kind === "pending_decision"
        ? verifiedHostDecisionContext(row.reason)
        : null;
    return {
      sourceId: row.source_id,
      kind: row.kind,
      homeId: row.home_id,
      hostId: row.host_id,
      locale: row.locale,
      partyName: row.party_name,
      toAddress: row.to_address,
      reasonCode: decisionReasonCode(row.reason),
      stay: context?.stay ?? requestStay(row),
      existingId: row.existing_id,
      existingStatus: row.existing_status,
      attempts: row.attempts,
    };
  });
}

type Reservation = { id: string; attempts: number; to_address: string };
type Outcome = "sent" | "skipped" | "failed";

export async function dispatchHostEmailPings(
  database: DatabaseClient,
  clock: Clock,
  send: EmailSender = sesSend,
): Promise<DispatchResult> {
  const config = parseServerEnvironment();
  const result = { sent: 0, skipped: 0 };
  if (config.email !== "ses" || !config.sesFromAddress) return result;
  const sql = sqlClient(database);
  // An authorized send can have reached SES. Only the matching receipt can settle it.
  await sql`update public.host_email_pings
    set status=case when status='dispatching' then 'unknown' else 'exhausted' end,
      error_name=case when status='dispatching' then 'UnknownDelivery' else 'ReservationExpired' end,
      next_action_at=null
    where (status='dispatching' or (status='reserved' and attempts>=${MAX_ATTEMPTS}))
      and next_action_at<=${clock.now().toISOString()}`;
  for (const candidate of await selectPendingPings(sql, clock.now())) {
    const outcome = await sendCandidatePing(
      sql,
      candidate,
      config.sesFromAddress,
      clock,
      send,
    );
    if (outcome === "sent") result.sent++;
    else if (outcome === "skipped") result.skipped++;
  }
  return result;
}

async function reserve(sql: Sql, candidate: PendingPingCandidate, now: Date) {
  const at = now.toISOString();
  const expiry = new Date(now.getTime() + FIVE_MINUTES).toISOString();
  if (candidate.existingId) {
    const [row] = await sql<Reservation[]>`
      update public.host_email_pings
      set status='reserved', attempts=attempts+1, next_action_at=${expiry}, error_name=null
      where id=${candidate.existingId} and status=${candidate.existingStatus}
        and attempts=${candidate.attempts} and attempts<${MAX_ATTEMPTS}
        and status in ('reserved','retryable') and next_action_at<=${at}
      returning id, attempts, to_address`;
    return row;
  }
  const [row] = await sql<Reservation[]>`
    insert into public.host_email_pings (
      home_id,host_id,kind,source_id,to_address,subject,status,created_at,attempts,next_action_at
    ) values (
      ${candidate.homeId},${candidate.hostId},${candidate.kind},${candidate.sourceId},
      ${candidate.toAddress},${pingSubject(candidate.kind, candidate.locale)},'reserved',${at},1,${expiry}
    ) on conflict (kind,source_id,host_id) do nothing
    returning id, attempts, to_address`;
  return row;
}

async function finishUnsent(
  sql: Sql | TransactionSql,
  row: Reservation,
  now: Date,
  expected: "reserved" | "dispatching",
  reason:
    | "UnknownDelivery"
    | "EmailNotSentError"
    | "PreparationFailed"
    | "ContentChanged"
    | typeof OBSOLETE_NOTIFICATION,
): Promise<Outcome> {
  const status =
    reason === "UnknownDelivery"
      ? "unknown"
      : reason === OBSOLETE_NOTIFICATION || row.attempts >= MAX_ATTEMPTS
        ? "exhausted"
        : "retryable";
  const retry =
    status === "retryable"
      ? new Date(now.getTime() + row.attempts * FIVE_MINUTES).toISOString()
      : null;
  const [updated] = await sql`update public.host_email_pings
    set status=${status}, error_name=${reason}, next_action_at=${retry}
    where id=${row.id} and attempts=${row.attempts} and status=${expected}
    returning id`;
  return updated ? "failed" : "skipped";
}

async function lockSource(tx: TransactionSql, candidate: PendingPingCandidate) {
  const { sourceId, homeId } = candidate;
  switch (candidate.kind) {
    case "pending_decision":
      await tx`select id from public.pending_decisions where id=${sourceId} and home_id=${homeId} for update`;
      break;
    case "pending_stay_request":
      await tx`select id from public.stay_requests where id=${sourceId} and home_id=${homeId} for update`;
      break;
    case "reconfirm_escalation":
      await tx`select v.id from public.notifications n join public.visits v on v.id=n.visit_id and v.home_id=n.home_id
        where n.id=${sourceId} and n.home_id=${homeId} for update of v`;
      break;
  }
}

function sameContent(a: PendingPingCandidate, b: PendingPingCandidate) {
  return (
    a.locale === b.locale &&
    a.partyName === b.partyName &&
    a.reasonCode === b.reasonCode &&
    a.stay?.[0] === b.stay?.[0] &&
    a.stay?.[1] === b.stay?.[1]
  );
}

async function authorize(
  sql: Sql,
  candidate: PendingPingCandidate,
  row: Reservation,
  clock: Clock,
  subject: string,
  season: Season,
) {
  return sql.begin(async (tx) => {
    await lockHostEmail(tx, candidate.homeId, candidate.hostId);
    await lockSource(tx, candidate);
    const [owned] = await tx`select id from public.host_email_pings
      where id=${row.id} and attempts=${row.attempts} and status='reserved' for update`;
    if (!owned) return false;
    const now = clock.now();
    const [current] = await selectPendingPings(tx, now, candidate);
    if (
      !current ||
      current.toAddress !== candidate.toAddress ||
      row.to_address !== current.toAddress
    ) {
      await finishUnsent(tx, row, now, "reserved", OBSOLETE_NOTIFICATION);
      return false;
    }
    if (!sameContent(candidate, current) || season !== currentSeason(now)) {
      await finishUnsent(tx, row, now, "reserved", "ContentChanged");
      return false;
    }
    const at = clock.now();
    const [authorized] = await tx`update public.host_email_pings
      set status='dispatching',subject=${subject},next_action_at=${new Date(at.getTime() + FIVE_MINUTES).toISOString()}
      where id=${row.id} and attempts=${row.attempts} and status='reserved' and next_action_at>${at.toISOString()}
      returning id`;
    return Boolean(authorized);
  });
}

async function sendCandidatePing(
  sql: Sql,
  candidate: PendingPingCandidate,
  fromAddress: string,
  clock: Clock,
  send: EmailSender,
): Promise<Outcome> {
  const row = await reserve(sql, candidate, clock.now());
  if (!row) return "skipped";
  let rendered: RenderedPing;
  try {
    const season = currentSeason(clock.now());
    rendered = renderPing(candidate.kind, candidate.locale, {
      partyName: candidate.partyName,
      link: pingLink(candidate.kind, candidate.locale, candidate.sourceId),
      stay: candidate.stay,
      reasonCode: candidate.reasonCode,
      season,
      fromAddress,
    });
    if (
      !(await authorize(sql, candidate, row, clock, rendered.subject, season))
    )
      return "skipped";
  } catch {
    // A lost commit reply may already have moved the row to dispatching.
    return finishUnsent(sql, row, clock.now(), "reserved", "PreparationFailed");
  }
  let messageId: string;
  try {
    ({ messageId } = await send({
      fromAddress,
      toAddress: row.to_address,
      ...rendered,
    }));
    if (!messageId?.trim()) throw new Error("Missing acceptance");
  } catch (error) {
    return finishUnsent(
      sql,
      row,
      clock.now(),
      "dispatching",
      error instanceof EmailNotSentError
        ? "EmailNotSentError"
        : "UnknownDelivery",
    );
  }
  try {
    const [accepted] = await sql`update public.host_email_pings
      set status='sent', message_id=${messageId}, sent_at=${clock.now().toISOString()}, next_action_at=null, error_name=null
      where id=${row.id} and attempts=${row.attempts} and status in ('dispatching','unknown')
      returning id`;
    return accepted ? "sent" : "skipped";
  } catch {
    // A database error after SES acceptance is never a provider rejection.
    return finishUnsent(
      sql,
      row,
      clock.now(),
      "dispatching",
      "UnknownDelivery",
    );
  }
}

/**
 * Runs `dispatchHostEmailPings` but never throws: a dispatch failure (a
 * transient SES or database error outside the per-row try/catch) must not
 * fail the request that triggered it. Callers that want the result still
 * get it; callers that only want the side effect (`after()`) can ignore it.
 */
export async function dispatchHostEmailPingsSafely(
  database: DatabaseClient,
  clock: Clock,
  send: EmailSender = sesSend,
): Promise<DispatchResult | null> {
  try {
    return await dispatchHostEmailPings(database, clock, send);
  } catch (error) {
    const errorName = error instanceof Error ? error.name : "UnknownError";
    console.error("[EMAIL_PING_DISPATCH_FAILED]", { errorName });
    return null;
  }
}

function requestStay(row: CandidateRow): readonly [string, string] | undefined {
  if (row.kind !== "pending_stay_request") return;
  const reason = objectValue(row.reason);
  if (
    typeof reason?.arrival === "string" &&
    typeof reason.departure === "string"
  )
    return [reason.arrival, reason.departure];
}

function pingLink(
  kind: HostEmailPingKind,
  locale: "en" | "es",
  sourceId: string,
): string {
  const appUrl = parseServerEnvironment().appUrl.replace(/\/$/, "");
  if (kind === "pending_stay_request")
    return `${appUrl}/${locale}/review-stay/${sourceId}`;
  return kind === "pending_decision"
    ? `${appUrl}/${locale}#pending-decisions`
    : `${appUrl}/${locale}`;
}

// The pending-decision email embeds the reason as a noun phrase mid-sentence
// ("… is requesting {phrase} for {stay}"), so it keeps its own wording
// rather than the dashboard's standalone `Host.decisionReasons.*` sentences.
// `decisionReasonKey` still classifies the code the same way the dashboard
// does, so this only ever adds copy, never a second classification.
const REASON_PHRASES: Record<
  ReturnType<typeof decisionReasonKey>,
  { en: string; es: string }
> = {
  specialRequest: {
    en: "approval for a special request",
    es: "aprobación para una petición especial",
  },
  children: { en: "children in the party", es: "niños en el grupo" },
  pets: { en: "pets", es: "mascotas" },
  beds: { en: "the number of beds", es: "el número de camas" },
  overflow: {
    en: "an overflow arrangement",
    es: "un arreglo de desbordamiento",
  },
  other: { en: "approval for a request", es: "aprobación para una solicitud" },
};

function pingSubject(kind: HostEmailPingKind, locale: "en" | "es") {
  const es = locale === "es";
  if (kind === "pending_stay_request")
    return es
      ? "Solicitud de estancia en L’Ayalga"
      : "Stay request at L’Ayalga";
  if (kind === "reconfirm_escalation")
    return es
      ? "Reconfirmación pendiente en L’Ayalga"
      : "Reconfirmation needed at L’Ayalga";
  return es
    ? "Una decisión te espera en L’Ayalga"
    : "A decision is waiting for you at L’Ayalga";
}

export function renderPing(
  kind: HostEmailPingKind,
  locale: "en" | "es",
  context: PingContext,
): RenderedPing {
  const subject = pingSubject(kind, locale);
  const partyName =
    context.partyName || (locale === "es" ? "Una familia" : "A family");
  const partyStrong = `<strong>${escapeHtml(partyName)}</strong>`;
  const documentDefaults = {
    ctaUrl: context.link,
    season: context.season,
    fromAddress: context.fromAddress,
  };

  if (kind === "pending_stay_request") {
    const es = locale === "es";
    const dates = context.stay?.join(" – ") ?? "";
    const prompt = es
      ? "Revisa las fechas y habitaciones solicitadas."
      : "Review the requested dates and rooms.";
    return {
      subject,
      text: `${prompt} ${dates} ${context.link}`,
      html: renderEmailDocument({
        ...documentDefaults,
        subject,
        headline: subject,
        preheader: prompt,
        eyebrow: es
          ? "Pendiente de confirmación"
          : "Awaiting host confirmation",
        bodyHtml: `${prompt} ${monoSpan(dates)}`,
        ctaLabel: es ? "Ver la solicitud" : "Review the request",
      }),
    };
  }
  if (kind === "reconfirm_escalation") {
    const text =
      locale === "es"
        ? `${partyName} no ha reconfirmado su visita. Revísalo ahora: ${context.link}`
        : `${partyName} has not reconfirmed their visit. Review it now: ${context.link}`;
    const html = renderEmailDocument({
      ...documentDefaults,
      subject,
      preheader:
        locale === "es"
          ? `${partyName} no ha reconfirmado su visita. Revísalo ahora.`
          : `${partyName} has not reconfirmed their visit. Review it now.`,
      eyebrow:
        locale === "es" ? "Reconfirmación pendiente" : "Reconfirmation needed",
      headline:
        locale === "es"
          ? `${partyName} no ha reconfirmado su visita`
          : `${partyName} has not reconfirmed their visit`,
      bodyHtml:
        locale === "es"
          ? `La ventana de reconfirmación venció sin respuesta de ${partyStrong}. Revisa la visita y decide si mantener las fechas o liberarlas.`
          : `The reconfirmation window has passed without a reply from ${partyStrong}. Review the visit and decide whether to keep the dates or release them.`,
      ctaLabel: locale === "es" ? "Revisar la visita" : "Review the visit",
    });
    return { subject, text, html };
  }

  const reasonLabel =
    REASON_PHRASES[decisionReasonKey(context.reasonCode)][locale];
  const stayText = context.stay
    ? `${context.stay[0]} – ${context.stay[1]}`
    : locale === "es"
      ? "fechas pendientes"
      : "dates pending";
  const text =
    locale === "es"
      ? `${partyName} solicita ${reasonLabel} para ${stayText}. Revisa y decide: ${context.link}`
      : `${partyName} is requesting ${reasonLabel} for ${stayText}. Review and decide: ${context.link}`;
  const html = renderEmailDocument({
    ...documentDefaults,
    subject,
    preheader:
      locale === "es"
        ? `${partyName} solicita ${reasonLabel} para ${stayText}. Revisa y decide.`
        : `${partyName} is requesting ${reasonLabel} for ${stayText}. Review and decide.`,
    eyebrow: locale === "es" ? "Decisión pendiente" : "Decision pending",
    headline:
      locale === "es"
        ? "Una decisión te espera"
        : "A decision is waiting for you",
    bodyHtml:
      locale === "es"
        ? `${partyStrong} solicita ${reasonLabel} para ${monoSpan(stayText)}. Revisa la solicitud y decide si la casa puede acogerla.`
        : `${partyStrong} is requesting ${reasonLabel} for ${monoSpan(stayText)}. Review the request and decide whether the house can hold it.`,
    ctaLabel: locale === "es" ? "Revisar y decidir" : "Review and decide",
  });
  return { subject, text, html };
}

function decisionReasonCode(value: unknown): string | undefined {
  const reason = objectValue(value);
  const code = reason?.reason ?? reason?.decision;
  return typeof code === "string" ? code : undefined;
}
