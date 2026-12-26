"use client";

import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ComponentProps,
  type FormEvent,
} from "react";
import { unstable_rethrow, usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

type Target =
  "invitation" | "email" | "rooms" | "settings" | "memory" | "search";
type Destination = { target: Target; href?: string };
type Recovery = Destination & { pending: boolean; uncertain: boolean };

function CheckFirst({
  target,
  href,
  waiting,
}: Destination & { waiting: boolean }) {
  const t = useTranslations("Connection");
  const path = usePathname();
  return (
    <p role={waiting ? "status" : "alert"} className="action-recovery">
      {waiting ? t("waiting") : t("unknown")} {t(target)}{" "}
      {target !== "search" && (
        <a href={href ?? path ?? ""} target="_blank" rel="noopener noreferrer">
          {t("check")}
        </a>
      )}
    </p>
  );
}

function Waiting(props: Destination) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(timer);
  }, []);
  return slow ? <CheckFirst {...props} waiting /> : null;
}

export function ActionRecovery({ pending, uncertain, ...props }: Recovery) {
  if (pending) return <Waiting {...props} />;
  return uncertain ? <CheckFirst {...props} waiting={false} /> : null;
}

export function submittedFields(event: FormEvent<HTMLFormElement>) {
  const data = new FormData(
    event.currentTarget,
    (event.nativeEvent as SubmitEvent).submitter,
  );
  for (const name of [...data.keys()])
    if (name.startsWith("$ACTION_")) data.delete(name);
  return data;
}

/** Intercept hydrated submits only. Preserve the native action and all unsent fields. */
function useSubmission(
  run: (data: FormData) => Promise<void>,
  { nativePending = false, checkBeforeRetry = false },
) {
  const busy = useRef(false);
  const [uncertain, setUncertain] = useState(false);
  const [sending, start] = useTransition();
  const pending = sending || nativePending;
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || busy.current || (uncertain && checkBeforeRetry)) return;
    const data = submittedFields(event);
    busy.current = true;
    setUncertain(false);
    start(async () => {
      try {
        await run(data);
      } catch (error) {
        unstable_rethrow(error);
        setUncertain(true);
      } finally {
        busy.current = false;
      }
    });
  }
  return { pending, uncertain, onSubmit };
}

export function useRecoverableAction<S>(
  action: (previous: S, data: FormData) => Promise<S>,
  initial: Awaited<S>,
) {
  const [native, dispatch, nativePending] = useActionState<S, FormData>(
    action,
    initial,
  );
  const [result, setResult] = useState<S>();
  const state = result ?? native;
  const { onSubmit, ...status } = useSubmission(
    async (data) => {
      const next = await action(state, data);
      setResult(() => next);
    },
    { nativePending },
  );
  return { state, formProps: { action: dispatch, onSubmit }, ...status };
}

export const ActionPending = createContext(false);
export function useRecoverablePending() {
  return useContext(ActionPending);
}
export function RecoverableForm({
  action,
  target,
  href,
  checkBeforeRetry = false,
  children,
  ...rest
}: Omit<ComponentProps<"form">, "action" | "onSubmit" | "target"> &
  Destination & {
    action: (data: FormData) => Promise<void>;
    checkBeforeRetry?: boolean;
  }) {
  const { onSubmit, pending, uncertain } = useSubmission(action, {
    checkBeforeRetry,
  });
  return (
    <form {...rest} action={action} onSubmit={onSubmit} aria-busy={pending}>
      <ActionPending.Provider value={pending}>
        <fieldset
          style={{ display: "contents" }}
          disabled={pending || (checkBeforeRetry && uncertain)}
        >
          {children}
        </fieldset>
      </ActionPending.Provider>
      <ActionRecovery
        pending={pending}
        uncertain={uncertain}
        target={target}
        href={href}
      />
    </form>
  );
}
