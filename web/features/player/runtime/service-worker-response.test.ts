// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

type Message = {
  id: number;
  type: string;
  path: string;
  offset?: number;
  length?: number;
};
type Port = {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage: (message: Message) => void;
  start: () => void;
  close: () => void;
};
function workerHarness(options?: {
  entryFile?: string;
  body?: string;
  mediaType?: string;
}) {
  const bytes = new TextEncoder().encode(
    options?.body ?? "postMessage('ready');",
  );
  const statPaths: string[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const port: Port = {
    onmessage: null,
    postMessage(message) {
      if (message.type === "STAT") {
        statPaths.push(message.path);
      }
      const data =
        message.type === "STAT"
          ? {
              id: message.id,
              status: 200,
              path: message.path,
              sizeBytes: bytes.length,
              mediaType: options?.mediaType ?? "text/javascript",
            }
          : {
              id: message.id,
              status: 200,
              bytes: bytes.slice(
                message.offset ?? 0,
                (message.offset ?? 0) + (message.length ?? bytes.length),
              ),
            };
      port.onmessage?.({ data });
    },
    start() {},
    close() {},
  };
  const context = createContext({
    self: {
      location: {
        href: "http://isolated.test/__retrom/runtime-isolation/run/service-worker.js",
        origin: "http://isolated.test",
      },
      addEventListener(type: string, handler: (event: unknown) => void) {
        listeners.set(type, handler);
      },
    },
    URL,
    Headers,
    Response,
    ReadableStream,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    setTimeout,
    clearTimeout,
  });
  runInContext(
    readFileSync(
      fileURLToPath(
        new URL(
          "../../../public/runtime-isolation/service-worker.js",
          import.meta.url,
        ),
      ),
      "utf8",
    ),
    context,
  );
  const bind = context.bind as (
    port: Port,
    config: { entryFile: string; parentOrigin: string; bridge: string },
  ) => void;
  bind(port, {
    entryFile: options?.entryFile ?? "index.html",
    parentOrigin: "http://host.test",
    bridge: "",
  });
  return {
    serve: context.serve as (request: Request, path: string) => Promise<Response>,
    statPaths,
    async fetch(url: string): Promise<Response | null> {
      let result: Promise<Response> | Response | null = null;
      const handler = listeners.get("fetch");
      handler?.({
        request: new Request(url),
        respondWith(response: Promise<Response> | Response) {
          result = response;
        },
      });
      return result ? await result : null;
    },
  };
}
function workerResponse() {
  return workerHarness().serve;
}
it("allows a project Worker response to inherit the document's strict embedder policy", async () => {
  const serve = workerResponse();
  const request = new Request("http://isolated.test/run/run/js/decoder.js");
  Object.defineProperty(request, "destination", { value: "worker" });
  const response = await serve(request, "js/decoder.js");
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("postMessage('ready');");
  expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe(
    "same-origin",
  );
  expect(response.headers.get("Cross-Origin-Embedder-Policy")).toBe(
    "require-corp",
  );
  expect(response.headers.get("Content-Security-Policy")).toContain(
    "connect-src 'self' blob:",
  );
  expect(response.headers.get("Content-Security-Policy")).toContain(
    "worker-src 'self' blob:",
  );
});

it("preserves literal percent characters in asset paths while rejecting malformed UTF-8 and traversal", async () => {
  const harness = workerHarness();
  const literal = await harness.fetch(
    "http://isolated.test/run/run/www/img/characters/p1%(8).rpgmvp",
  );
  expect(literal?.status).toBe(200);
  const encoded = await harness.fetch(
    "http://isolated.test/run/run/www/img/characters/a%20b%25c.png",
  );
  expect(encoded?.status).toBe(200);
  expect(harness.statPaths).toEqual([
    "www/img/characters/p1%(8).rpgmvp",
    "www/img/characters/a b%c.png",
  ]);
  const badUtf8 = await harness.fetch(
    "http://isolated.test/run/run/www/img/%E0%A4%A.png",
  );
  expect(badUtf8?.status).toBe(400);
  const backslash = await harness.fetch(
    "http://isolated.test/run/run/www/%2e%2e%5csecret.txt",
  );
  expect(backslash?.status).toBe(404);
  const emptySegment = await harness.fetch(
    "http://isolated.test/run/run/www//secret.txt",
  );
  expect(emptySegment?.status).toBe(404);
});

it("resolves the injected entry base directory to the entry HTML while rejecting other directories", async () => {
  const html = "<!doctype html><html><head></head><body>ok</body></html>";
  const wwwHarness = workerHarness({
    entryFile: "www/index.html",
    body: html,
    mediaType: "text/html",
  });
  const baseFetch = await wwwHarness.fetch("http://isolated.test/run/run/www/");
  expect(baseFetch?.status).toBe(200);
  expect(await baseFetch?.text()).toContain('<base href="/run/run/www/">');
  expect(wwwHarness.statPaths).toEqual(["www/index.html"]);
  const otherDir = await wwwHarness.fetch(
    "http://isolated.test/run/run/www/img/",
  );
  expect(otherDir?.status).toBe(404);
  const runRoot = await wwwHarness.fetch("http://isolated.test/run/run/");
  expect(runRoot?.status).toBe(404);
  const doubleSlash = await wwwHarness.fetch(
    "http://isolated.test/run/run/www//",
  );
  expect(doubleSlash?.status).toBe(404);

  const rootHarness = workerHarness({
    entryFile: "FOSSILindex.html",
    body: html,
    mediaType: "text/html",
  });
  const rootBase = await rootHarness.fetch("http://isolated.test/run/run/");
  expect(rootBase?.status).toBe(200);
  expect(rootHarness.statPaths).toEqual(["FOSSILindex.html"]);
});
