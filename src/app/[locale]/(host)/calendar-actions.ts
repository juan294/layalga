"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";

import { readAttempt } from "@/core/action-attempt";
import {
  issueCalendarFeed,
  revokeCalendarFeed,
} from "@/core/calendar/calendar-feed";
import { getDatabaseConnection } from "@/core/db/client";
import { requireHost } from "@/lib/auth/current-host";
import { reportActionError } from "@/lib/server/action-errors";
import { parseServerEnvironment } from "@/lib/server/env";

export type CalendarOwner = { id: string; homeId: string };
export type RevokeFeedState = "idle" | "revoked" | "error";
export type CalendarFeedActionState =
  | { status: "idle" }
  | { status: "success"; feedId: string; subscriptionUrl: string }
  | { status: "changed" }
  | { status: "unconfirmed" }
  | { status: "error" };

async function reviewedHost(owner: CalendarOwner, form: FormData) {
  if (!form) return null;
  const locales = form.getAll("locale");
  const locale = locales[0];
  if ((locale !== "es" && locale !== "en") || locales.length !== 1) return null;
  const host = await requireHost(locale);
  if (host.id !== owner?.id || host.homeId !== owner.homeId)
    return "changed" as const;
  return { homeId: host.homeId, hostId: host.id, locale } as const;
}

export async function issueCalendarFeedAction(
  owner: CalendarOwner,
  _previous: CalendarFeedActionState,
  formData: FormData,
): Promise<CalendarFeedActionState> {
  const host = await reviewedHost(owner, formData);
  if (!host || formData.has("feedId")) return { status: "error" };
  if (host === "changed") return { status: "changed" };
  const attempt = readAttempt(formData);
  const labels = formData.getAll("label");
  const label =
    labels.length === 1 && typeof labels[0] === "string"
      ? labels[0].trim()
      : "";
  const secret = process.env.CALENDAR_FEED_SECRET;
  if (!attempt || !label || label.length > 120 || !secret)
    return { status: formData.has("checkResult") ? "unconfirmed" : "error" };

  try {
    const appUrl = parseServerEnvironment().appUrl.replace(/\/$/, "");
    const feed = await issueCalendarFeed(getDatabaseConnection().db, {
      ...host,
      ...attempt,
      label,
      secret,
    });
    if (!feed) return { status: "unconfirmed" };
    revalidatePath(`/${host.locale}/rooms`);
    return {
      status: "success",
      feedId: feed.id,
      subscriptionUrl: `${appUrl}/calendar/${feed.token}`,
    };
  } catch (error) {
    reportActionError("calendar_feed_issue_failed", error);
    return { status: "unconfirmed" };
  }
}

export async function revokeCalendarFeedAction(
  owner: CalendarOwner,
  _previous: RevokeFeedState,
  formData: FormData,
): Promise<RevokeFeedState> {
  const host = await reviewedHost(owner, formData);
  if (
    !host ||
    formData.has("label") ||
    formData.has("attempt") ||
    formData.has("checkResult")
  )
    return "error";
  if (host === "changed") return "error";
  const feedId = z.uuid().safeParse(formData.get("feedId"));
  if (!feedId.success || formData.getAll("feedId").length !== 1) return "error";

  try {
    const revoked = await revokeCalendarFeed(getDatabaseConnection().db, {
      homeId: host.homeId,
      hostId: host.hostId,
      feedId: feedId.data,
    });
    if (!revoked) return "error";
    revalidatePath(`/${host.locale}/rooms`);
    return "revoked";
  } catch (error) {
    reportActionError("calendar_feed_revoke_failed", error);
    return "error";
  }
}
