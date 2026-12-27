import type { Sql } from "postgres";
/** Copy an owned, valid proposal into terminal history without reserving inventory. */
export async function addReceiptHistory(
  db: Sql,
  id: string,
  count: number,
  tied = false,
) {
  return db<
    { id: string }[]
  >`insert into public.stay_requests(home_id,listing_handle,display_name,requester_id,requester_email,idempotency_key,payload_hash,stay,adults,children,pets,room_ids,room_terms,overflow_consent,notes,requests,locale,status,terminal_at,created_at)
  select home_id,listing_handle,'House '||i,requester_id,requester_email,gen_random_uuid(),payload_hash,
    stay,adults,children,pets,room_ids,room_terms,overflow_consent,notes,requests,locale,
    'withdrawn',now(),case when ${tied} then now() else created_at-i*interval '1 hour' end
    from public.stay_requests,generate_series(1,${count}::int) i where id=${id} returning id`;
}
