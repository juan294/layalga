import "server-only";
import { getTranslations } from "next-intl/server";
import { RecoverableForm } from "@/components/recoverable-action";
import { saveGuestEmail } from "@/app/[locale]/guest/email-actions";
import { getDatabaseConnection } from "@/core/db/client";
import {
  type GuestContactState,
  GuestContactError,
  loadGuestContact,
} from "@/core/notifications/guest-contact";
import {
  resolveGuestContactAuthority,
  type GuestContactContext,
} from "@/lib/auth/guest-contact-authority";
import { GuestActionButton } from "./guest-action-button";
import { Field } from "./field";
import styles from "./guest-ledger.module.css";

export function unavailableContact(error: unknown) {
  if (!(error instanceof GuestContactError)) {
    console.error("[TABLE_FALLBACK] Could not read guest email preferences");
  }
  return null;
}

export async function GuestEmailPreferences({
  locale,
  context,
  feedback,
}: {
  locale: "en" | "es";
  context: GuestContactContext;
  feedback?: string;
}) {
  const resolved = await resolveGuestContactAuthority(context);
  if (!resolved) return null;
  const t = await getTranslations({ locale, namespace: "GuestEmail" });
  const state = await loadGuestContact(
    getDatabaseConnection().db,
    resolved.authority,
  ).catch(unavailableContact);
  return (
    <AuthorizedGuestEmailPreferences
      locale={locale}
      context={context}
      feedback={feedback}
      t={t}
      state={state}
      invitationId={resolved.authority.invitationId}
      verifiedEmail={resolved.verifiedEmail}
    />
  );
}

/** Server-only read rendering for an identity and invitation already checked by the caller. */
export function AuthorizedGuestEmailPreferences({
  locale,
  context,
  feedback,
  invitationId,
  verifiedEmail,
  state,
  t,
}: {
  locale: "en" | "es";
  context: GuestContactContext;
  feedback?: string;
  invitationId: string;
  verifiedEmail: string | null;
  state: GuestContactState | null;
  t: Awaited<ReturnType<typeof getTranslations<"GuestEmail">>>;
}) {
  if (!state) return <p className={styles.notice}>{t("unavailable")}</p>;
  const action = saveGuestEmail.bind(null, context, locale);
  const href =
    context.kind === "account"
      ? `/${locale}/visits#guest-email-${invitationId}`
      : undefined;
  const unavailable = process.env.EMAIL !== "ses";
  const error =
    feedback === "invalid" ||
    feedback === "unavailable" ||
    feedback === "rate_limit"
      ? feedback
      : null;
  return (
    <details
      className={styles.changeForm}
      id={`guest-email-${invitationId}`}
      open={Boolean(feedback) || state.status === "unverified"}
      data-testid="guest-email-preferences"
    >
      <summary className={styles.cancellationToggle}>{t("title")}</summary>
      <p>{t("body")}</p>
      {state.deliveryUnknown ? (
        <p role="alert">{t("deliveryUnknown")}</p>
      ) : (
        <p role="status">{t(state.status, { email: state.email ?? "" })}</p>
      )}
      {state.deliveryFailed ? <p role="alert">{t("deliveryFailed")}</p> : null}
      {error ? <p role="alert">{t(error)}</p> : null}
      {unavailable ? (
        <p role="status">{t("unavailable")}</p>
      ) : (
        <RecoverableForm
          action={action}
          className={styles.changeForm}
          target="email"
          href={href}
          checkBeforeRetry
        >
          {verifiedEmail ? (
            <>
              <input type="hidden" name="addressSource" value="google" />
              <p>{t("googleAddress", { email: verifiedEmail })}</p>
            </>
          ) : (
            <Field label={t("email")} name="reminder-email">
              <input
                name="email"
                type="email"
                autoComplete="email"
                maxLength={254}
                required
                defaultValue={state.email ?? ""}
              />
            </Field>
          )}
          <label className={styles.emailConsent}>
            <input type="checkbox" name="consent" required />{" "}
            <span>{t("consent")}</span>
          </label>
          <GuestActionButton
            className={styles.secondaryButton}
            label={t(verifiedEmail ? "enable" : "verifySend")}
            pendingLabel={t("pending")}
            testId="guest-email-enable"
          />
        </RecoverableForm>
      )}
      {state.status === "enabled" || state.status === "unverified" ? (
        <RecoverableForm action={action} target="email" href={href}>
          <input type="hidden" name="operation" value="disable" />
          <GuestActionButton
            className={styles.secondaryButton}
            label={t("disable")}
            pendingLabel={t("pending")}
            testId="guest-email-disable"
          />
        </RecoverableForm>
      ) : null}
    </details>
  );
}
