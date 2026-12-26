"use client";

import type { ReactNode } from "react";
import type { HostSettingState } from "@/app/[locale]/(host)/actions";
import {
  ActionRecovery,
  useRecoverableAction,
} from "@/components/recoverable-action";
import { graphite } from "./host-styles";

export function HostSettingForm({
  action,
  target,
  children,
  status,
  saved,
}: {
  action: (
    previous: HostSettingState,
    data: FormData,
  ) => Promise<HostSettingState>;
  target: "settings" | "memory";
  children: ReactNode;
  status?: string;
  saved?: string;
}) {
  const { formProps, state, pending, uncertain } = useRecoverableAction(
    action,
    "idle",
  );
  const check = uncertain || state === "check";
  const message = state === "saved" && saved ? saved : status;
  return (
    <form {...formProps} aria-busy={pending}>
      <fieldset disabled={pending || check} style={{ display: "contents" }}>
        {children}
      </fieldset>
      {!pending && !check && message ? (
        <p role="status" style={{ color: graphite, margin: "0.75rem 0 0" }}>
          {message}
        </p>
      ) : null}
      <ActionRecovery pending={pending} uncertain={check} target={target} />
    </form>
  );
}
