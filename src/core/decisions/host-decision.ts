import { sqlClient, type DatabaseClient } from "../db/client";
import { readResumeEvidence, type ResumeTask } from "./resume";

export interface HostDecisionInput {
  decisionId: string;
  homeId: string;
  hostId: string;
  approved: boolean;
  note?: string;
}

export interface RecordedHostDecision {
  agentSessionId: string;
  interruptId: string;
}

/**
 * Records a host's answer to a pending decision and returns the interrupted
 * session to resume. The same host may retry an identical, not yet applied
 * answer; any other change to a decided row returns null.
 */
export async function recordHostDecision(
  database: DatabaseClient,
  { decisionId, homeId, hostId, approved, note }: HostDecisionInput,
): Promise<RecordedHostDecision | null> {
  const sql = sqlClient(database);
  const status = approved ? "approved" : "declined";
  const [saved] = await sql<
    { agent_session_id: string; interrupt_id: string }[]
  >`
    update public.pending_decisions
    set status = ${status},
      decided_by_host_id = ${hostId},
      decided_at = ${new Date().toISOString()},
      note = ${note ?? null},
      application_error = null
    where id = ${decisionId}
      and home_id = ${homeId}
      and status='pending'
      and exists(select 1 from public.hosts where id=${hostId} and home_id=${homeId})
    returning agent_session_id, interrupt_id
  `;
  // A concurrent first answer can commit while this UPDATE waits. Read it under a fresh snapshot.
  const decision =
    saved ??
    (
      await sql<{ agent_session_id: string; interrupt_id: string }[]>`
    select agent_session_id,interrupt_id from public.pending_decisions
    where id=${decisionId} and home_id=${homeId} and status=${status}
      and decided_by_host_id=${hostId} and note is not distinct from ${note ?? null}
  `
    )[0];
  return decision
    ? {
        agentSessionId: decision.agent_session_id,
        interruptId: decision.interrupt_id,
      }
    : null;
}

export interface DecisionRecovery {
  status:
    | "pending"
    | "retry"
    | "other_host"
    | "active"
    | "review"
    | "exhausted"
    | "unavailable";
  runId?: string;
  decidedBy?: string;
}

interface DecisionRow {
  id: string;
  status: "pending" | "approved" | "declined";
  family_name: string | null;
  reason: unknown;
  note: string | null;
  overlap_count: number;
  created_at: Date | string;
  agent_session_id: string;
  interrupt_id: string;
  decided_by_host_id: string | null;
  display_name: string | null;
  applied_run_id: string | null;
  failed: boolean;
}

export async function loadHostDecisions(
  database: DatabaseClient,
  homeId: string,
  hostId: string,
) {
  const sql = sqlClient(database);
  const rows = await sql<DecisionRow[]>`
    select pd.id,pd.status,p.family_name,pd.reason,pd.note,pd.created_at,
      pd.agent_session_id,pd.interrupt_id,pd.decided_by_host_id,pd.applied_run_id,h.display_name,pd.application_error is not null as failed,
        case
          when pd.reason->>'stayApprovalHash' ~ '^[0-9a-f]{64}$'
            and pd.reason#>>'{requestedDraft,stay,0}' is not null
            and pd.reason#>>'{requestedDraft,stay,1}' is not null
          then (
            select count(*)::integer
            from public.visits other
            where other.home_id = pd.home_id
              and other.status <> 'cancelled'
              and case
                when rn.payload->>'visitId' ~* '^[0-9a-f-]{36}$'
                then other.id <> (rn.payload->>'visitId')::uuid
                else true
              end
              and other.stay && daterange(
                (pd.reason#>>'{requestedDraft,stay,0}')::date,
                (pd.reason#>>'{requestedDraft,stay,1}')::date,
                '[)'
              )
          )
          else 0
        end as overlap_count
    from public.pending_decisions pd
    join public.runs rn on rn.id=pd.run_id and rn.home_id=pd.home_id
    left join public.runs applied on applied.home_id=pd.home_id and applied.id=pd.applied_run_id
    left join public.hosts h on h.home_id=pd.home_id and h.id=pd.decided_by_host_id
    left join public.visits v on v.id=pd.visit_id and v.home_id=pd.home_id
    left join public.invitations i on i.home_id=pd.home_id and i.id=coalesce(
      v.invitation_id,
      case when rn.payload->>'invitationId' ~* '^[0-9a-f-]{36}$'
        then (rn.payload->>'invitationId')::uuid else null end
    )
    left join public.parties p on p.home_id=pd.home_id and p.id=coalesce(v.party_id,i.party_id)
    where pd.home_id=${homeId} and (
      pd.status='pending' or (pd.status in ('approved','declined')
        and (pd.applied_run_id is null or applied.status in ('queued','running','interrupted','failed'))
        and not exists(
          select 1 from public.audit_events a
          where a.home_id=pd.home_id and a.kind='decision_applied'
            and (a.run_id=pd.applied_run_id or pd.applied_run_id is null)
            and (a.payload->>'pendingDecisionId'=pd.id::text
              or (a.run_id=pd.applied_run_id and a.payload='{}'::jsonb))
        )
      )
    )
    order by pd.created_at,pd.id
  `;
  const saved = rows.filter(
    (row) => row.status !== "pending" && row.decided_by_host_id,
  );
  const evidenceRows = await readResumeEvidence(
    sql,
    homeId,
    saved.map((row) => ({
      task: {
        task: "resume",
        homeId,
        sessionId: row.agent_session_id,
        responses: [
          {
            interruptId: row.interrupt_id,
            response: {
              hostId: row.decided_by_host_id!,
              approved: row.status === "approved",
              note: row.note ?? undefined,
            },
          },
        ],
      } satisfies ResumeTask,
      claimed: row.applied_run_id,
    })),
  ).catch(() => null);
  const byId = new Map(
    saved.map((row, index) => [row.id, evidenceRows?.[index]]),
  );
  function recovery(row: DecisionRow): DecisionRecovery {
    if (row.status === "pending") return { status: "pending" };
    if (!row.decided_by_host_id || !row.display_name)
      return { status: "review" };
    const evidence = byId.get(row.id);
    if (!evidence) return { status: "unavailable" };
    if (evidence.status === "review") return evidence;
    if (evidence.status === "new" && row.failed) return { status: "review" };
    if (evidence.status === "active" || evidence.status === "exhausted")
      return { status: evidence.status, runId: evidence.run.id };
    return row.decided_by_host_id === hostId
      ? {
          status: "retry",
          runId: evidence.status === "retry" ? evidence.run.id : undefined,
        }
      : { status: "other_host", decidedBy: row.display_name };
  }
  return rows.map((row) => ({ ...row, recovery: recovery(row) }));
}
