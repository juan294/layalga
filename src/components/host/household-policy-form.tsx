"use client";

import {
  ActionRecovery,
  useRecoverableAction,
} from "@/components/recoverable-action";
import { useTranslations } from "next-intl";
import {
  updateHouseholdPolicyAction,
  type PolicySettingsState,
} from "@/app/[locale]/(host)/policy-actions";
import type { HouseholdPolicy } from "@/core/policy/settings";
import { buttonStyle, fieldStyle, graphite } from "./host-styles";

export function HouseholdPolicyForm({
  locale,
  initial,
}: {
  locale: "en" | "es";
  initial: HouseholdPolicy;
}) {
  const t = useTranslations("HouseholdPolicy");
  const { state, formProps, pending, uncertain } =
    useRecoverableAction<PolicySettingsState>(updateHouseholdPolicyAction, {
      status: "idle",
    });
  const error = state.status === "error" ? state.error : null;
  const policy =
    state.status === "saved" && state.policy.version >= initial.version
      ? state.policy
      : initial;
  return (
    <form
      key={policy.version}
      {...formProps}
      data-testid="household-policy-form"
      style={{ display: "grid", gap: "1rem" }}
    >
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="expectedVersion" value={policy.version} />
      <p style={{ color: graphite, margin: 0 }}>{t("description")}</p>
      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
          minHeight: "var(--interactive-target, 44px)",
        }}
      >
        <input
          type="checkbox"
          name="petsTogetherAllowed"
          disabled={pending}
          defaultChecked={policy.petsTogetherAllowed}
        />
        <span>{t("petsTogether")}</span>
      </label>
      <label style={{ display: "grid", gap: "0.5rem" }}>
        <span>{t("families")}</span>
        <input
          style={{
            ...fieldStyle,
            minHeight: "var(--interactive-target, 44px)",
          }}
          type="number"
          name="maxFamiliesWithChildren"
          readOnly={pending}
          min={1}
          max={20}
          step={1}
          required
          defaultValue={policy.maxFamiliesWithChildren}
        />
      </label>
      <p style={{ color: graphite, margin: 0 }}>{t("capacity")}</p>
      <button style={buttonStyle} type="submit" disabled={pending}>
        {t(pending ? "saving" : "save")}
      </button>
      {!pending && !uncertain && state.status === "saved" ? (
        <p role="status">{t("saved")}</p>
      ) : null}
      {!pending && !uncertain && error && error !== "failed" ? (
        <p role="alert">
          {t(`errors.${error}`)}{" "}
          {error === "stale" ? (
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                ...buttonStyle,
                display: "inline-flex",
                minHeight: "var(--interactive-target, 44px)",
                alignItems: "center",
              }}
            >
              {t("reload")}
            </button>
          ) : null}
        </p>
      ) : null}
      <ActionRecovery
        pending={pending}
        uncertain={uncertain || error === "failed"}
        target="settings"
      />
    </form>
  );
}
