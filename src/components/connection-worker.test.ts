import { existsSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const origin = "https://house.test";
function handler() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  let receive: ((event: unknown) => void) | undefined;
  const self = {
    location: new URL(origin + "/connection.js"),
    addEventListener: (type: string, handler: typeof receive) => {
      if (type === "fetch") receive = handler;
    },
  };
  if (existsSync("public/connection.js"))
    runInNewContext(readFileSync("public/connection.js", "utf8"), {
      self,
      fetch,
      URL,
      Response,
    });
  const navigate = (path: string, overrides: Record<string, unknown> = {}) => {
    const request = {
      url: new URL(path, origin).href,
      method: "GET",
      mode: "navigate",
      destination: "document",
      headers: new Headers(),
      ...overrides,
    };
    let response: Promise<Response> | undefined;
    receive?.({
      request,
      respondWith: (answer: Promise<Response>) => {
        response = answer;
      },
    });
    return { request, response };
  };
  return { fetch, navigate };
}
it("guides only failed document reads, with no request data in either language", async () => {
  const { fetch, navigate } = handler();
  fetch.mockRejectedValue(new TypeError("disconnected"));
  for (const lang of ["en", "es"]) {
    let body: string | undefined;
    for (const path of [
      "",
      "/sign-in",
      "/g/PRIVATE",
      "/guest",
      "/visits",
      "/requests",
      "/requests/12345678-0000-4000-8000-012345678901",
      "/stays",
      "/stays/PRIVATE",
      "/settings",
      "/rooms",
      "/guests",
      "/activity",
      "/calendar",
    ]) {
      const result = navigate("/" + lang + path);
      expect(result.response).toBeDefined();
      const r = await result.response!;
      expect(r.status).toBe(503);
      const html = await r.text();
      expect(html).toContain('lang="' + lang + '"');
      expect(html).not.toMatch(
        /PRIVATE|https?:|<script|<form|<img|<link|<iframe|onload=/i,
      );
      expect(html).toContain('href=""');
      expect(html).toBe(body ?? html);
      body = html;
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("referrer-policy")).toBe("no-referrer");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'",
      );
    }
  }
  expect(fetch).toHaveBeenCalledTimes(28);
});
it("does not handle unrelated paths, capabilities, preloads, actions or non-documents", () => {
  const { fetch, navigate } = handler();
  for (const path of [
    "/",
    "/fr",
    "/en/g",
    "/en/g/a/b",
    "/en/g/a%2Fb",
    "/en/stays/a%5cb",
    "/en/guest?",
    "/en/guest?capability=private",
    "/en/guest/verify",
    "/en/guest/return",
    "/en/oauth/consent",
    "/en/assistants",
    "/en/requests/review",
    "/en/runs/id/status",
    "/auth/sign-out",
    "/calendar/feed",
    "/api/mcp",
    "https://other.test/en",
  ]) {
    expect(navigate(path).response).toBeUndefined();
  }
  for (const change of [
    { method: "POST" },
    { mode: "cors" },
    { destination: "iframe" },
    { destination: "image" },
    ...[
      "rsc",
      "next-action",
      "next-router-prefetch",
      "purpose",
      "sec-purpose",
    ].map((name) => ({ headers: new Headers({ [name]: "prefetch" }) })),
  ]) {
    expect(navigate("/en", change).response).toBeUndefined();
  }
  expect(fetch).not.toHaveBeenCalled();
});
it("forwards the original request once and returns each HTTP response unchanged", async () => {
  const { fetch, navigate } = handler();
  for (const status of [200, 302, 307, 401, 403, 404, 500]) {
    const original = new Response("server", { status });
    fetch.mockResolvedValueOnce(original);
    const { request, response } = navigate("/en/visits");
    expect(await response).toBe(original);
    expect(fetch.mock.calls.at(-1)?.[0]).toBe(request);
  }
  expect(fetch).toHaveBeenCalledTimes(7);
});
