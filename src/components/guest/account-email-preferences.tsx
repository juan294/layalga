import "server-only";

import { getTranslations } from "next-intl/server";
import { getDatabaseConnection } from "@/core/db/client";
import { listAccountEmailState } from "@/core/notifications/guest-contact";
import {
  AuthorizedGuestEmailPreferences,
  unavailableContact,
} from "./guest-email-preferences";
import styles from "./guest-ledger.module.css";

/** userId comes from auth.getUser() on the account page. Actions recheck ownership. */
export async function AccountEmailPreferences({
  userId,
  verifiedEmail,
  locale,
  feedback,
  feedbackInvitation,
}: {
  userId: string;
  verifiedEmail: string | null;
  locale: "en" | "es";
  feedback?: string;
  feedbackInvitation?: string;
}) {
  const t = await getTranslations({ locale, namespace: "GuestEmail" });
  const invitations = await listAccountEmailState(
    getDatabaseConnection().db,
    userId,
  ).catch(unavailableContact);
  if (!invitations) return <p className={styles.notice}>{t("unavailable")}</p>;
  return (
    <>
      {invitations.map(({ invitationId, familyName, state }) => (
        <section key={invitationId}>
          <strong>{familyName}</strong>
          <AuthorizedGuestEmailPreferences
            locale={locale}
            context={{ kind: "account", invitationId }}
            invitationId={invitationId}
            verifiedEmail={verifiedEmail}
            state={state}
            t={t}
            feedback={
              feedbackInvitation === invitationId ? feedback : undefined
            }
          />
        </section>
      ))}
    </>
  );
}
