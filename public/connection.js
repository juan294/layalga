// An online response, including an error or redirect, always wins. No cache or queue.
const offline = {
  en: `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><style>body{margin:12vh auto;max-width:31rem;padding:0 1.5rem;font:1.1rem/1.5 system-ui}h1{font:2rem/1.2 Georgia,serif}a{display:inline-block;padding:.75rem 1rem;border:1px solid currentColor;color:inherit}</style><title>Connection lost</title><main><p>L’Ayalga</p><h1>Connection lost</h1><p>Reconnect to open this page. Your last change may have been saved. Check it before you send it again.</p><a href="">Open the page again</a></main></html>`,
  es: `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><style>body{margin:12vh auto;max-width:31rem;padding:0 1.5rem;font:1.1rem/1.5 system-ui}h1{font:2rem/1.2 Georgia,serif}a{display:inline-block;padding:.75rem 1rem;border:1px solid currentColor;color:inherit}</style><title>Sin conexión</title><main><p>L’Ayalga</p><h1>Sin conexión</h1><p>Vuelve a conectarte para abrir esta página. Es posible que se haya guardado el último cambio. Compruébalo antes de volver a enviarlo.</p><a href="">Abrir de nuevo</a></main></html>`,
};
const page =
  /^\/(en|es)(?:\/(?:sign-in|guest|visits|rooms|settings|guests|activity|calendar|g\/[\w.-]+|stays(?:\/[\w.-]+)?|requests(?:\/[\da-fA-F]{8}(?:-[\da-fA-F]{4}){3}-[\da-fA-F]{12})?))?$/;
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (
    request.method !== "GET" ||
    request.mode !== "navigate" ||
    request.destination !== "document"
  )
    return;
  const url = new URL(request.url);
  if (
    url.origin !== self.location.origin ||
    url.href.includes("?") ||
    [
      "next-action",
      "rsc",
      "next-router-prefetch",
      "purpose",
      "sec-purpose",
    ].some((header) => request.headers.has(header))
  )
    return;
  const match = page.exec(url.pathname);
  if (!match) return;
  event.respondWith(
    fetch(request).catch(
      () =>
        new Response(offline[match[1]], {
          status: 503,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
          },
        }),
    ),
  );
});
