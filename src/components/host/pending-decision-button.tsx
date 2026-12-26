"use client";

import { useActionState, type CSSProperties, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import {
  decideAction,
  type DecisionFeedback,
} from "@/app/[locale]/(host)/actions";
import { useHydrated } from "@/components/use-hydrated";
import { isRedirectError } from "@/lib/server/redirect-error";

async function submitDecision(
  previous: DecisionFeedback,
  data: FormData,
): Promise<DecisionFeedback> {
  try {
    return await decideAction(previous, data);
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return "check";
  }
}

export function PendingDecisionForm({
  locale,
  labels,
  children,
  retry,
}: {
  locale: string;
  labels: typeof import("../../../messages/en.json").Host.decisions;
  children: ReactNode;
  retry: boolean;
}) {
  // Keep the native action until the browser can handle a missing response.
  const hydrated = useHydrated();
  const action = hydrated ? submitDecision : decideAction;
  const [feedback, dispatch, pending] = useActionState<
    DecisionFeedback,
    FormData
  >(action, "idle");
  if (feedback === "check") {
    return (
      <p role="alert">
        {labels.checkOutcome} <a href={`/${locale}`}>{labels.checkAgain}</a>
      </p>
    );
  }
  return (
    <form action={dispatch} data-hydrated={hydrated}>
      {!pending && feedback === "invalid" && (
        <p role="alert">{labels.invalid}</p>
      )}
      {!pending && retry && (feedback === "active" || feedback === "rate") && (
        <p role="status">
          {feedback === "active" ? labels.activeLimit : labels.rateLimit}
        </p>
      )}
      {children}
    </form>
  );
}

export function decisionButtonState(
  pending: boolean,
  submittedValue: FormDataEntryValue | null,
  buttonValue: "approve" | "decline",
): { disabled: boolean; active: boolean } {
  return {
    disabled: pending,
    active: pending && submittedValue === buttonValue,
  };
}

export function PendingDecisionButton({
  idleLabel,
  pendingLabel,
  style,
  testId,
  value,
}: {
  idleLabel: string;
  pendingLabel: string;
  style: CSSProperties;
  testId?: string;
  value: "approve" | "decline";
}) {
  const { data, pending } = useFormStatus();
  const state = decisionButtonState(
    pending,
    data?.get("decision") ?? null,
    value,
  );

  return (
    <button
      aria-disabled={state.disabled}
      data-testid={testId}
      disabled={state.disabled}
      name="decision"
      style={{ ...style, opacity: state.disabled ? 0.55 : 1 }}
      type="submit"
      value={value}
    >
      {state.active ? pendingLabel : idleLabel}
    </button>
  );
}

export function PendingDecisionRetryButton({
  idleLabel,
  pendingLabel,
  style,
}: {
  idleLabel: string;
  pendingLabel: string;
  style: CSSProperties;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      aria-disabled={pending}
      data-testid="retry-decision"
      disabled={pending}
      style={{ ...style, opacity: pending ? 0.55 : 1 }}
      type="submit"
    >
      {pending ? pendingLabel : idleLabel}
    </button>
  );
}
