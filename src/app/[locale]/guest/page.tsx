import { GuestEmailPreferences } from "@/components/guest/guest-email-preferences";
import { CancellationReview } from "@/components/guest/cancellation-review";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { redirect } from "next/navigation";

import { GuestInviteForm } from "@/components/guest/guest-invite-form";
import { GuestShell } from "@/components/guest/guest-shell";
import { loadGuestInvitationDefaults } from "@/components/guest/load-guest-invitation-defaults";
import { graphite } from "@/components/host/host-styles";
import { householdSeason } from "@/lib/season";
import { guestVisitPresentation } from "@/components/guest/guest-visit-presentation";
import { GuestVisitRecord } from "@/components/guest/guest-visit-record";
import { loadGuestInvitation } from "@/core/booking/guest-invitation";
import { getCurrentGuestInvitation } from "@/lib/auth/current-guest";

import {
  cancelGuestSession,
  findGuestOptionsSession,
  reconfirmGuestSession,
  requestGuestChangeSession,
  submitGuestVisitSession,
} from "./actions";

interface GuestSessionPageProps {
  params: Promise<{ locale: "en" | "es" }>;
  searchParams: Promise<{ cancel?: string; email?: string }>;
}

export default async function GuestSessionPage({
  params,
  searchParams,
}: GuestSessionPageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await getCurrentGuestInvitation();
  if (!session) redirect(`/${locale}/sign-in`);

  const { invitationId } = session;
  const t = await getTranslations({ locale, namespace: "Guest" });
  const invitation = await loadGuestInvitation({ invitationId }, locale);
  if (!invitation) redirect(`/${locale}/sign-in`);

  const cancellationState = (await searchParams).cancel;
  const cancellationReview =
    cancellationState === "review" || cancellationState === "changed";
  const status = invitation.visit?.status ?? "invited";
  const presentation = invitation.visit
    ? guestVisitPresentation(invitation.visit)
    : null;
  const statusKey = presentation?.statusKey ?? status;
  const title = t(`${statusKey}Title`);
  const { defaults, now, timeZone } = await loadGuestInvitationDefaults(
    invitation.homeId,
    invitation.structured,
  );

  return (
    <GuestShell
      key={invitationId}
      locale={locale}
      managePanel={
        <>
          <GuestEmailPreferences
            locale={locale}
            context={{ kind: "session", invitationId }}
            feedback={(await searchParams).email}
          />
          <CancellationReview
            locale={locale}
            action={cancelGuestSession}
            guestTarget={{
              homeId: invitation.homeId,
              invitationId: invitation.id,
              partyId: invitation.partyId,
            }}
            visit={
              invitation.visit?.status === "cancelled" ? null : invitation.visit
            }
            anchorId="cancel-request"
            changed={cancellationState === "changed"}
            open={cancellationReview}
          />
          <p style={{ color: graphite, lineHeight: 1.6, margin: "1rem 0 0" }}>
            {t("manage.helper")}
          </p>
        </>
      }
      partyName={invitation.partyName}
      primaryPanel={
        status === "invited" ? (
          <GuestInviteForm
            defaults={defaults}
            findAction={findGuestOptionsSession.bind(null, invitationId)}
            locale={locale}
            submitAction={submitGuestVisitSession.bind(null, invitationId)}
          />
        ) : invitation.visit ? (
          <GuestVisitRecord
            locale={locale}
            reconfirmAction={reconfirmGuestSession.bind(null, invitationId)}
            requestChangeAction={requestGuestChangeSession.bind(
              null,
              invitationId,
            )}
            visit={invitation.visit}
          />
        ) : null
      }
      season={householdSeason(now, timeZone)}
      status={status}
      statusKey={statusKey}
      title={title}
    />
  );
}
