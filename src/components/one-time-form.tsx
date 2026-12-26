"use client";

import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from "react";
import { unstable_rethrow } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ActionPending, submittedFields } from "./recoverable-action";

type Target = "calendar" | "cancel" | "verify";

function CheckResult({
  target,
  pending,
  uncertain,
  check,
}: {
  target: Target;
  pending: boolean;
  uncertain: boolean;
  check: () => void;
}) {
  const t = useTranslations("Recovery");
  const connection = useTranslations("Connection");
  const locale = useLocale();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (uncertain) return;
    const timer = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(timer);
  }, [uncertain]);
  if (!uncertain && !slow) return null;
  const path = target === "calendar" ? "rooms" : "visits";
  return (
    <div className="action-recovery">
      <p role={pending ? "status" : "alert"}>
        {pending ? connection("waiting") : t("unknown")} {t(target)}
      </p>
      {uncertain && (
        <button
          type="button"
          data-testid="check-result"
          onClick={check}
          disabled={pending}
        >
          {t(pending ? "checking" : "check")}
        </button>
      )}{" "}
      <a href={`/${locale}/${path}`} target="_blank" rel="noopener noreferrer">
        {t(path)}
      </a>
    </div>
  );
}

/** Only an explicit check can reuse the original private POST. Never replay a write. */
export function useOneTimeAction<T extends void | { status: string }>(
  action: (data: FormData) => Promise<T>,
  target: Target,
) {
  const original = useRef<FormData | null>(null);
  const busy = useRef(false);
  const [pending, start] = useTransition();
  const [uncertain, setUncertain] = useState(false);
  const [result, setResult] = useState<T>();
  function send(data: FormData) {
    if (pending || busy.current) return;
    busy.current = true;
    start(async () => {
      try {
        const response = await action(data);
        // Guest success redirects. A return without a redirect isn't evidence.
        if (!response || response.status === "unconfirmed") {
          setUncertain(true);
          return;
        }
        original.current = null;
        setResult(() => response);
        setUncertain(false);
      } catch (error) {
        unstable_rethrow(error);
        setUncertain(true);
      } finally {
        busy.current = false;
      }
    });
  }
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (original.current || pending || busy.current) return;
    const data = submittedFields(event);
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    data.set(
      "attempt",
      Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""),
    );
    original.current = data;
    setResult(undefined);
    send(data);
  }
  function check() {
    const data = original.current;
    if (!data || pending || !uncertain) return;
    data.set("checkResult", "1");
    send(data);
  }
  return {
    pending,
    uncertain,
    result,
    onSubmit,
    recovery:
      pending || uncertain ? (
        <CheckResult
          target={target}
          pending={pending}
          uncertain={uncertain}
          check={check}
        />
      ) : null,
  };
}

export function OneTimeForm({
  action,
  children,
  target,
  className,
}: {
  action: (data: FormData) => Promise<void>;
  children: ReactNode;
  target: "verify" | "cancel";
  className?: string;
}) {
  const { onSubmit, pending, uncertain, recovery } = useOneTimeAction(
    action,
    target,
  );
  return (
    <form
      action={action}
      onSubmit={onSubmit}
      className={className}
      aria-busy={pending}
    >
      <ActionPending.Provider value={pending}>
        <fieldset
          disabled={pending || uncertain}
          style={{ display: "contents" }}
        >
          {children}
        </fieldset>
      </ActionPending.Provider>
      {recovery}
    </form>
  );
}
