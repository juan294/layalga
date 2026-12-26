import "server-only";

import type { User } from "@supabase/supabase-js";
import { redirect } from "next/navigation";

import type { AppLocale } from "@/i18n/routing";
import { getDatabaseConnection } from "@/core/db/client";

import { getAuthUser, lookUpAuthUser } from "./current-user";
import { claimHostIdentity } from "./host-identity";

export interface HostRecord {
  id: string;
  homeId: string;
  displayName: string;
  locale: AppLocale;
  /** The household's IANA timezone. */
  timeZone: string;
}

interface HostRow {
  id: string;
  home_id: string;
  display_name: string;
  locale: AppLocale;
  timezone: string;
}

export async function getCurrentHost(): Promise<HostRecord | null> {
  const user = await getAuthUser();
  return user ? findHostByAuthUserId(user.id) : null;
}

export async function requireHost(locale: AppLocale = "en"): Promise<HostRecord> {
  const session = await lookUpAuthUser();
  // Redirecting on a temporary Auth outage would discard the host's draft.
  if (session.status === "unavailable") {
    throw new Error("Host authentication unavailable");
  }
  const host =
    session.status === "signed_in"
      ? await findHostByAuthUserId(session.user.id)
      : null;
  if (!host) redirect(`/${locale}/sign-in`);
  return host;
}

export async function claimHostForUser(user: User): Promise<HostRecord | null> {
  const existing = await findHostByAuthUserId(user.id);
  if (existing) return existing;

  const sql = getDatabaseConnection().sql;
  const claimedHostId = await claimHostIdentity(sql, user.id, user.email);
  return claimedHostId ? findHostById(claimedHostId) : null;
}

async function findHostByAuthUserId(authUserId: string): Promise<HostRecord | null> {
  const sql = getDatabaseConnection().sql;
  const [host] = await sql<HostRow[]>`
    select host.id, host.home_id, host.display_name, host.locale, home.timezone
    from public.hosts as host
    join public.homes as home on home.id = host.home_id
    where host.auth_user_id = ${authUserId}
    order by host.created_at, host.id
    limit 1
  `;
  return host ? toHostRecord(host) : null;
}

async function findHostById(hostId: string): Promise<HostRecord | null> {
  const sql = getDatabaseConnection().sql;
  const [host] = await sql<HostRow[]>`
    select host.id, host.home_id, host.display_name, host.locale, home.timezone
    from public.hosts as host
    join public.homes as home on home.id = host.home_id
    where host.id = ${hostId}
  `;
  return host ? toHostRecord(host) : null;
}

function toHostRecord(row: HostRow): HostRecord {
  return {
    id: row.id,
    homeId: row.home_id,
    displayName: row.display_name,
    locale: row.locale,
    timeZone: row.timezone,
  };
}
