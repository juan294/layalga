import "@/core/server-only";

import { sqlClient, type DatabaseClient } from "@/core/db/client";
import { loadHouseholdPolicy } from "@/core/policy/settings";

export interface HubStatusData {
  roomsAvailable: number;
  roomsWithheld: number;
  visitsThisMonth: number;
  familiesOnFile: number;
  emailPingsEnabled: boolean;
  emailDeliveryUnconfirmed: boolean;
  maxFamiliesWithChildren: number;
  activityRecorded: boolean;
}

/**
 * One lightweight count per sub-page, so the Today overview's hub cards can
 * show a live status line before the host ever opens the page it links to.
 * Deliberately separate from each sub-page's own (heavier) data loader.
 */
export async function loadHubStatuses(
  database: DatabaseClient,
  homeId: string,
  hostId: string,
  monthWindow: readonly [string, string],
): Promise<HubStatusData> {
  const sql = sqlClient(database);
  const [
    [rooms],
    [visits],
    [guests],
    [emailPings],
    [activity],
    policy,
  ] = await Promise.all([
    sql<{ available: number; withheld: number }[]>`
      select
        count(*) filter (where inventory_state = 'available')::int as available,
        count(*) filter (where inventory_state = 'withheld')::int as withheld
      from public.rooms
      where home_id = ${homeId}
    `,
    sql<{ count: number }[]>`
      select count(*)::int as count
      from public.visits
      where home_id = ${homeId}
        and status <> 'cancelled'
        and stay && daterange(${monthWindow[0]}::date, ${monthWindow[1]}::date, '[)')
    `,
    sql<{ count: number }[]>`
      select count(distinct party.id)::int as count
      from public.parties party
      join public.invitations invitation on invitation.party_id = party.id
      where party.home_id = ${homeId}
    `,
    sql<{ email_pings: boolean | null; unconfirmed: boolean }[]>`
      select settings.email_pings, exists (
        select 1 from public.host_email_pings ping
        where ping.home_id = host.home_id and ping.host_id = host.id
          and ping.status in ('unknown', 'exhausted', 'failed', 'sending')
          and ping.error_name is distinct from 'ObsoleteNotification'
          and case ping.kind
            when 'pending_decision' then exists (
              select 1 from public.pending_decisions d
              where d.id = ping.source_id and d.home_id = host.home_id and d.status = 'pending'
            )
            when 'pending_stay_request' then exists (
              select 1 from public.stay_requests r
              where r.id = ping.source_id and r.home_id = host.home_id and r.status = 'pending'
                and lower(r.stay) >= (now() at time zone home.timezone)::date
            )
            when 'reconfirm_escalation' then exists (
              select 1 from public.notifications n
              join public.visits v on v.id = n.visit_id and v.home_id = n.home_id
              where n.id = ping.source_id and n.kind = ping.kind and n.home_id = host.home_id
                and n.recipient_kind = 'host' and n.recipient_id = host.id
                and n.created_at >= v.reconfirm_requested_at
                and v.status = 'escalated' and upper(v.stay) > (now() at time zone home.timezone)::date
            )
          end
      ) as unconfirmed
      from public.hosts host
      join public.homes home on home.id = host.home_id
      left join public.host_notification_settings settings
        on settings.host_id = host.id and settings.home_id = host.home_id
      where host.id = ${hostId} and host.home_id = ${homeId}
    `,
    sql<{ recorded: boolean }[]>`
      select exists (
        select 1 from public.audit_events where home_id = ${homeId}
        union all
        select 1 from public.notifications
        where home_id = ${homeId} and recipient_kind = 'host' and recipient_id = ${hostId}
      ) as recorded
    `,
    loadHouseholdPolicy(database, homeId, hostId),
  ]);

  return {
    roomsAvailable: rooms?.available ?? 0,
    roomsWithheld: rooms?.withheld ?? 0,
    visitsThisMonth: visits?.count ?? 0,
    familiesOnFile: guests?.count ?? 0,
    emailPingsEnabled: emailPings?.email_pings ?? true,
    emailDeliveryUnconfirmed: emailPings?.unconfirmed ?? false,
    maxFamiliesWithChildren: policy.maxFamiliesWithChildren,
    activityRecorded: activity?.recorded ?? false,
  };
}
