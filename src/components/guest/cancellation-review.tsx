import { getTranslations } from "next-intl/server";
import { formatDateStay } from "@/components/frontend-utils";
import { OneTimeForm } from "@/components/one-time-form";
import { GuestActionButton } from "./guest-action-button";
import styles from "./guest-ledger.module.css";

export async function CancellationReview({
  locale,
  action,
  token,
  invitationId,
  guestTarget,
  visit,
  open = false,
  changed = false,
  anchorId,
}: {
  locale: "en" | "es";
  action: (formData: FormData) => Promise<void>;
  token?: string;
  invitationId?: string;
  guestTarget?: { homeId: string; invitationId: string; partyId: string };
  visit?: { id: string; stay: readonly [string, string] } | null;
  open?: boolean;
  changed?: boolean;
  anchorId?: string;
}) {
  const t = await getTranslations({ locale, namespace: "Cancellation" });
  const fields = (
    <>
      <input type="hidden" name="locale" value={locale} />
      {token ? <input type="hidden" name="token" value={token} /> : null}
      {invitationId ? (
        <input type="hidden" name="invitationId" value={invitationId} />
      ) : null}
      <input type="hidden" name="expectedVisitId" value={visit?.id ?? ""} />
      <input
        type="hidden"
        name="expectedStay"
        value={visit?.stay.join("|") ?? ""}
      />
      <p>
        {visit
          ? t("visitReview", { stay: formatDateStay(visit.stay, locale) })
          : t("requestReview")}
      </p>
      {changed ? <p role="alert">{t("changed")}</p> : null}
      <p>{t("consequence")}</p>
      <label className={styles.consent}>
        <input type="checkbox" name="confirmed" value="yes" required />{" "}
        {t("confirmLabel")}
      </label>
      <GuestActionButton
        className={styles.secondaryButton}
        label={t("confirm")}
        pendingLabel={t("pending")}
        testId="confirm-cancellation"
      />
      <p className={styles.keepPlans}>{t("keep")}</p>
    </>
  );
  return (
    <details
      id={anchorId ?? `cancel-${invitationId ?? visit?.id ?? "request"}`}
      open={open}
      className={styles.changeForm}
    >
      <summary className={styles.cancellationToggle}>
        {t(visit ? "openVisit" : "openRequest")}
      </summary>
      {guestTarget ? (
        <OneTimeForm
          key={JSON.stringify([guestTarget, visit?.id, visit?.stay, changed])}
          action={action}
          target="cancel"
          className={styles.actionStack}
        >
          <input
            type="hidden"
            name="expectedHomeId"
            value={guestTarget.homeId}
          />
          <input
            type="hidden"
            name="expectedInvitationId"
            value={guestTarget.invitationId}
          />
          <input
            type="hidden"
            name="expectedPartyId"
            value={guestTarget.partyId}
          />
          {fields}
        </OneTimeForm>
      ) : (
        <form action={action} className={styles.actionStack}>
          {fields}
        </form>
      )}
    </details>
  );
}
