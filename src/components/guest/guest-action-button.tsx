"use client";

import { useFormStatus } from "react-dom";
import { useRecoverablePending } from "@/components/recoverable-action";
import { useHydrated } from "@/components/use-hydrated";

export function GuestActionButton({
  ariaLabel,
  className,
  label,
  pending: actionPending,
  pendingLabel,
  testId,
}: {
  /** Tells apart buttons that share a visible label; it must contain that label. */
  ariaLabel?: string;
  className: string;
  label: string;
  pending?: boolean;
  pendingLabel: string;
  testId: string;
}) {
  const { pending: nativePending } = useFormStatus();
  const formPending = useRecoverablePending();
  const pending = nativePending || formPending || Boolean(actionPending);
  const hydrated = useHydrated();

  return (
    <button
      aria-disabled={pending}
      aria-label={pending ? undefined : ariaLabel}
      className={className}
      data-hydrated={hydrated}
      data-testid={testId}
      disabled={pending}
      type="submit"
    >
      {pending ? pendingLabel : label}
    </button>
  );
}
