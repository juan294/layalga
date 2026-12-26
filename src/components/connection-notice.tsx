"use client";
import { useEffect, useState } from "react";

let attempted = false;

async function registerFallback() {
  if (attempted || !window.isSecureContext || !("serviceWorker" in navigator))
    return;
  attempted = true;
  try {
    const workers = navigator.serviceWorker;
    const registration = await workers.getRegistration("/");
    const script = new URL("/connection.js", window.location.origin);
    if (
      registration &&
      [registration.active, registration.waiting, registration.installing].some(
        (worker) => worker && worker.scriptURL !== script.href,
      )
    )
      return;
    await workers.register(script);
  } catch {
    // Storage restrictions must not interfere with an open form.
  }
}

export function ConnectionNotice({ message }: { message: string }) {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    function lost() {
      setOffline(true);
    }
    function restored() {
      setOffline(false);
    }
    window.addEventListener("offline", lost);
    window.addEventListener("online", restored);
    if (!navigator.onLine) lost();
    if (process.env.NODE_ENV === "production") void registerFallback();
    return () => {
      window.removeEventListener("offline", lost);
      window.removeEventListener("online", restored);
    };
  }, []);
  return (
    <div
      data-testid="connection-notice"
      aria-live="polite"
      className="connection-notice"
    >
      {offline ? message : null}
    </div>
  );
}
