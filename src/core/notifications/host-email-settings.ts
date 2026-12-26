import "@/core/server-only";

import type { TransactionSql } from "postgres";
import { lockBookingHome } from "@/core/booking/holds";

/** Authorization and opt-out share this lock even before a setting exists. */
export async function lockHostEmail(
  tx: TransactionSql,
  homeId: string,
  hostId: string,
): Promise<void> {
  await lockBookingHome(tx, homeId);
  // A concurrent decision can already own the source row. Its host foreign
  // key needs KEY SHARE to finish before authorization can lock that source.
  const [host] = await tx`
    select id from public.hosts where id = ${hostId} and home_id = ${homeId}
    for no key update
  `;
  if (!host) throw new Error("Host does not belong to this home");
}

export async function setHostEmailPings(
  tx: TransactionSql,
  host: { id: string; homeId: string },
  enabled: boolean,
): Promise<void> {
  await lockHostEmail(tx, host.homeId, host.id);
  await tx`
    insert into public.host_notification_settings (host_id, home_id, email_pings)
    values (${host.id}, ${host.homeId}, ${enabled})
    on conflict (host_id) do update
    set email_pings = excluded.email_pings, updated_at = now()
  `;
}
