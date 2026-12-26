"use server";

import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { GUEST_EMAIL_COOKIE } from "@/lib/auth/guest-email-cookie";

import {
  guestChangeMessage,
  guestSearchCriteria,
  type GuestChangeState,
  guestSessionOptionInput,
  guestSessionSubmitInput,
  guestSubmitFormValue,
} from "@/core/booking/guest-action-input";
import {
  cancelGuestInvitationCore,
  findGuestOptionsForAuthority,
  reconfirmGuestCore,
  requestGuestChangeCore,
  submitGuestVisitForAuthority,
  type GuestOptionState,
  type GuestSubmitState,
} from "@/core/booking/guest-actions";
import { loadGuestInvitation } from "@/core/booking/guest-invitation";
import {
  getCurrentGuestInvitation,
  type GuestInvitationRecord,
} from "@/lib/auth/current-guest";
import {
  reportActionError,
  reportedActionError,
} from "@/lib/server/action-errors";
import { isRedirectError } from "@/lib/server/redirect-error";

export type {
  GuestOption,
  GuestOptionState,
  GuestSearchCriteria,
  GuestSubmitState,
} from "@/core/booking/guest-actions";

// A return link in another tab can switch the session while this draft is open.
async function matchingSession(expectedInvitationId: string) {
  const session = await getCurrentGuestInvitation();
  return session?.invitationId === expectedInvitationId ? session : null;
}

export async function findGuestOptionsSession(
  expectedInvitationId: string,
  _previous: GuestOptionState,
  formData: FormData,
): Promise<GuestOptionState> {
  const parsed = guestSessionOptionInput.safeParse(
    Object.fromEntries(formData),
  );
  if (!parsed.success || parsed.data.from >= parsed.data.to) {
    return { status: "error", options: [], error: "invalid" };
  }

  try {
    const session = await matchingSession(expectedInvitationId);
    if (!session) {
      return { status: "error", options: [], error: "not_found" };
    }
    return await findGuestOptionsForAuthority(
      authorityForSession(session),
      parsed.data,
    );
  } catch (error) {
    reportActionError("guest_options_failed", error);
    return {
      status: "error",
      options: [],
      error: "unavailable",
      criteria: guestSearchCriteria(parsed.data),
    };
  }
}

export async function submitGuestVisitSession(
  expectedInvitationId: string,
  _previous: GuestSubmitState,
  formData: FormData,
): Promise<GuestSubmitState> {
  const session = await matchingSession(expectedInvitationId);
  if (!session) return { status: "error", error: "not_found" };

  const parsed = guestSessionSubmitInput.safeParse(
    guestSubmitFormValue(formData),
  );
  if (!parsed.success) return { status: "error", error: "invalid" };

  try {
    const { runId } = await submitGuestVisitForAuthority(
      authorityForSession(session),
      parsed.data,
    );
    redirect(
      `/${parsed.data.locale}/runs/${runId}/status?returnTo=${encodeURIComponent(
        `/${parsed.data.locale}/guest`,
      )}`,
    );
  } catch (error) {
    if (isRedirectError(error)) throw error;
    reportActionError("guest_submit_failed", error);
    return { status: "error", error: "failed" };
  }
}

export async function requestGuestChangeSession(
  expectedInvitationId: string,
  _previous: GuestChangeState,
  formData: FormData,
): Promise<GuestChangeState> {
  const locale = formData.get("locale") === "es" ? "es" : "en";
  const session = await matchingSession(expectedInvitationId);
  if (!session) redirect(`/${locale}/guest`);
  const checked = guestChangeMessage(formData);
  if ("status" in checked) return checked;
  try {
    const invitation = await loadGuestInvitation(
      { invitationId: session.invitationId },
      locale,
    );
    if (!invitation) redirect(`/${locale}/guest`);
    const result = await requestGuestChangeCore(
      invitation,
      checked.message,
      locale,
    );
    if (!result) redirect(`/${locale}/guest`);
    if (result.cancellationRequested)
      redirect(`/${locale}/guest?cancel=review#cancel-request`);
    redirect(
      `/${locale}/runs/${result.runId}/status?returnTo=${encodeURIComponent(
        `/${locale}/guest`,
      )}`,
    );
  } catch (error) {
    if (isRedirectError(error)) throw error;
    throw reportedActionError("guest_change_failed", error);
  }
}

export async function reconfirmGuestSession(
  expectedInvitationId: string,
  formData: FormData,
): Promise<void> {
  const locale = formData.get("locale") === "es" ? "es" : "en";
  const session = await matchingSession(expectedInvitationId);
  if (!session) redirect(`/${locale}/guest`);
  try {
    const invitation = await loadGuestInvitation(
      { invitationId: session.invitationId },
      locale,
    );
    if (invitation) await reconfirmGuestCore(invitation);
    redirect(`/${locale}/guest`);
  } catch (error) {
    if (isRedirectError(error)) throw error;
    throw reportedActionError("guest_reconfirm_failed", error);
  }
}

function authorityForSession(session: GuestInvitationRecord) {
  return {
    id: session.invitationId,
    homeId: session.homeId,
    partyId: session.partyId,
  };
}

export async function cancelGuestSession(formData: FormData): Promise<void> {
  const locale = formData.get("locale") === "es" ? "es" : "en";
  const value = (await cookies()).get(GUEST_EMAIL_COOKIE)?.value ?? "";
  const result = await cancelGuestInvitationCore(formData, {
    kind: "session",
    value,
  });
  if (result === "unconfirmed") return;
  if (result === "committed" || result === "confirmed")
    redirect(`/${locale}/cancellation-complete`);
  redirect(`/${locale}/guest?cancel=changed#cancel-request`);
}
