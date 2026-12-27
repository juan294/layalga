"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";

import type {
  CalendarFeedActionState,
  RevokeFeedState,
} from "@/app/[locale]/(host)/calendar-actions";
import type { HostCalendarFeed } from "@/app/[locale]/(host)/room-data";
import { formatHouseholdDateTime } from "@/components/frontend-utils";
import { useOneTimeAction } from "@/components/one-time-form";
import {
  ActionRecovery,
  useRecoverableAction,
} from "@/components/recoverable-action";

import styles from "./room-ledger.module.css";

const initialState: CalendarFeedActionState = { status: "idle" };

export function CalendarFeedControls({
  feeds,
  locale,
  timeZone,
  issue,
  revokeAction,
}: {
  feeds: HostCalendarFeed[];
  locale: "en" | "es";
  timeZone: string;
  issue: (
    state: CalendarFeedActionState,
    data: FormData,
  ) => Promise<CalendarFeedActionState>;
  revokeAction: (
    state: RevokeFeedState,
    data: FormData,
  ) => Promise<RevokeFeedState>;
}) {
  const t = useTranslations("Host.rooms");
  const connection = useTranslations("Connection");
  const [native, dispatch, submitting] = useActionState(issue, initialState);
  const { onSubmit, pending, uncertain, result, recovery } = useOneTimeAction(
    (data) => issue(initialState, data),
    "calendar",
  );
  const revoke = useRecoverableAction(revokeAction, "idle");
  const state = result ?? native;
  const revokeFailed = revoke.uncertain || revoke.state === "error";
  const busy = pending || submitting || revoke.pending;
  const locked =
    busy ||
    uncertain ||
    revokeFailed ||
    native.status === "unconfirmed" ||
    state.status === "changed";
  const currentFeed =
    state.status === "success" &&
    !locked &&
    feeds.some((feed) => feed.id === state.feedId);

  return (
    <section className={styles.controlSection} data-testid="calendar-feeds">
      <h3>{t("feedsTitle")}</h3>
      <p>{t("feedsHelp")}</p>
      {/* A native success must not bind its private URL to a subsequent POST. */}
      {native.status === "success" ? (
        <a href={`/${locale}/rooms`}>{t("reloadRooms")}</a>
      ) : (
        <form
          action={dispatch}
          onSubmit={onSubmit}
          className={styles.inlineForm}
          aria-busy={pending || submitting}
        >
          <input name="locale" type="hidden" value={locale} />
          <label>
            <span>{t("feedLabel")}</span>
            <input maxLength={120} name="label" required readOnly={locked} />
          </label>
          <button disabled={locked} type="submit">
            {pending || submitting ? t("working") : t("issueFeed")}
          </button>
        </form>
      )}
      {recovery}
      {state.status === "changed" && (
        <p role="alert">
          {t("feedAccountChanged")}{" "}
          <a href={`/${locale}/rooms`}>{t("reloadRooms")}</a>
        </p>
      )}
      {currentFeed ? (
        <div className={styles.secretResult} role="status">
          <strong>{t("copyFeedNow")}</strong>
          <code>{state.subscriptionUrl}</code>
        </div>
      ) : state.status === "error" && !locked ? (
        <p role="alert">{t("actionFailed")}</p>
      ) : null}
      <p>{t("feedRecovery")}</p>
      {native.status === "unconfirmed" && (
        <ActionRecovery target="rooms" pending={false} uncertain />
      )}
      {feeds.length ? (
        <form {...revoke.formProps} aria-busy={revoke.pending}>
          <input name="locale" type="hidden" value={locale} />
          <ul className={styles.compactList}>
            {feeds.map((feed) => (
              <li key={feed.id}>
                <span>
                  {feed.label} · {feed.locale.toUpperCase()} ·{" "}
                  {t("feedReference", {
                    created: formatHouseholdDateTime(
                      feed.createdAt,
                      locale,
                      timeZone,
                    ),
                    reference: feed.id.slice(0, 8),
                  })}
                </span>
                <button
                  type="submit"
                  name="feedId"
                  value={feed.id}
                  disabled={locked}
                >
                  {t("revoke")}
                </button>
              </li>
            ))}
          </ul>
        </form>
      ) : (
        <p>{t("noFeeds")}</p>
      )}
      <ActionRecovery
        target="rooms"
        pending={revoke.pending}
        uncertain={false}
      />
      {revokeFailed ? (
        <p role="alert">
          {t("revokeUnconfirmed")}{" "}
          <a
            href={`/${locale}/rooms`}
            target="_blank"
            rel="noopener noreferrer"
          >
            {connection("check")}
          </a>
        </p>
      ) : revoke.state === "revoked" && !locked && !currentFeed ? (
        <p role="status">{t("feedRevoked")}</p>
      ) : null}
    </section>
  );
}
