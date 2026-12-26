"use client";

import { useState, type ComponentProps } from "react";

import type { RoomActionState } from "@/app/[locale]/(host)/room-actions";
import {
  ActionRecovery,
  useRecoverableAction,
} from "@/components/recoverable-action";

export interface RoomActionLabels {
  pending: string;
  saved: string;
  errors: Record<"invalid" | "conflict", string>;
}

export function RoomActionForm({
  action,
  labels,
  children,
  stayStart,
  ...props
}: Omit<ComponentProps<"form">, "action" | "onSubmit"> & {
  action: (data: FormData) => Promise<RoomActionState>;
  labels: RoomActionLabels;
  stayStart?: string;
}) {
  const { state, formProps, pending, uncertain } =
    useRecoverableAction<RoomActionState>((_previous, data) => action(data), {
      status: "idle",
    });
  const [month, setMonth] = useState(stayStart?.slice(0, 7));
  const error = state.status === "error" ? state.error : null;

  return (
    <form
      {...props}
      {...formProps}
      aria-busy={pending}
      onSubmitCapture={(event) => {
        // Read back the month submitted, even if the draft changes afterwards.
        const from = event.currentTarget.elements.namedItem("from");
        if (!pending && from instanceof HTMLInputElement)
          setMonth(from.value.slice(0, 7));
      }}
    >
      <fieldset disabled={pending} style={{ display: "contents" }}>
        {children}
      </fieldset>
      {pending ? <p role="status">{labels.pending}</p> : null}
      {!pending && !uncertain && state.status === "saved" ? (
        <p role="status">{labels.saved}</p>
      ) : null}
      {!pending && !uncertain && error && error !== "failed" ? (
        <p role="alert">{labels.errors[error]}</p>
      ) : null}
      <ActionRecovery
        pending={pending}
        uncertain={uncertain || error === "failed"}
        target="rooms"
        href={month ? `?month=${encodeURIComponent(month)}` : undefined}
      />
    </form>
  );
}
