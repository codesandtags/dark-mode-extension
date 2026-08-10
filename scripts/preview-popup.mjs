/**
 * Serves the built popup in a normal browser tab with the extension APIs stubbed,
 * so you can flip through locales and states without reloading an unpacked
 * extension or changing your browser's language.
 *
 *   npm run build
 *   npm run preview:popup
 *
 * What this is good for: checking translated strings, spotting text that
 * overflows the mode tiles, and eyeballing the pill and warning states.
 *
 * What it does NOT test: Chrome's own locale resolution — region fallbacks like
 * pt_BR -> pt, or what happens when a user's language has no messages.json at
 * all. For that you have to actually change the browser language; see the
 * "Testing translations" section of AGENTS.md.
 */

import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";

const ROOT = new URL("../.output/chrome-mv3", import.meta.url).pathname;
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 5174);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

if (!existsSync(join(ROOT, "popup.html"))) {
  console.error(`No build found at ${ROOT}\nRun \`npm run build\` first.`);
  process.exit(1);
}

/**
 * Injected ahead of the popup's own module script, which is deferred and so
 * always runs after this.
 *
 * The locale file is fetched synchronously because browser.i18n.getMessage is
 * synchronous and the popup calls it during its first render.
 */
const STUB = `<script>
(() => {
  const q = new URLSearchParams(location.search);
  const locale = q.get("loc") || "en";
  const mode = q.get("mode") || "DISABLED";
  const nativeDark = q.get("nd") || "none";
  const host = q.get("host") || "example.com";
  const latency = Number(q.get("delay") || 0);

  const after = (value) =>
    latency > 0
      ? new Promise((resolve) => setTimeout(() => resolve(value), latency))
      : Promise.resolve(value);

  let messages = {};
  try {
    const request = new XMLHttpRequest();
    request.open("GET", "/_locales/" + locale + "/messages.json", false);
    request.send();
    messages = JSON.parse(request.responseText);
  } catch (error) {
    console.error("preview: no messages for locale", locale, error);
  }

  const api = {
    i18n: {
      getMessage: (name) => (messages[name] && messages[name].message) || "",
      getUILanguage: () => locale.replace("_", "-"),
    },
    runtime: {
      id: "preview",
      getManifest: () => ({ version: "preview" }),
    },
    storage: {
      local: {
        get: async (key) =>
          after(
            String(key).includes("site:")
              ? { ["site:" + host]: mode }
              : { appearance: { brightness: 85, contrast: 90, sepia: 20 } }
          ),
        set: async () => {},
      },
      session: { get: async (key) => after({ [String(key)]: nativeDark }) },
    },
    tabs: {
      query: async () => after([{ id: 1, url: "https://" + host + "/" }]),
    },
  };

  window.chrome = api;
  window.browser = api;

  // Controls live on <html>, outside <body>, so they cannot affect the popup's
  // own layout or height.
  addEventListener("DOMContentLoaded", () => {
    const bar = document.createElement("div");
    bar.style.cssText =
      "position:fixed;top:0;right:0;padding:10px;font:12px system-ui;" +
      "background:#111;color:#eee;border-bottom-left-radius:8px;z-index:99999";

    const select = (name, options, current) =>
      '<label style="margin-right:10px">' + name +
      ' <select data-p="' + name + '">' +
      options
        .map(
          (o) =>
            '<option' + (o === current ? " selected" : "") + ">" + o + "</option>"
        )
        .join("") +
      "</select></label>";

    bar.innerHTML =
      select("loc", LOCALES, locale) +
      select("mode", ["DISABLED", "DARK", "SEPIA", "GRAY_SCALE"], mode) +
      select("nd", ["none", "active", "available"], nativeDark);

    bar.addEventListener("change", (event) => {
      const next = new URLSearchParams(location.search);
      next.set(event.target.dataset.p, event.target.value);
      location.search = next.toString();
    });

    document.documentElement.append(bar);
  });
})();
</script>`;

let cachedLocales = null;

async function locales() {
  if (!cachedLocales) {
    cachedLocales = (await readdir(join(ROOT, "_locales"))).sort();
  }
  return cachedLocales;
}

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const path = url.pathname === "/" ? "/popup.html" : url.pathname;
  const file = join(ROOT, normalize(path).replace(/^(\.\.[/\\])+/, ""));

  if (!existsSync(file)) {
    response.writeHead(404).end("Not found");
    return;
  }

  if (path === "/popup.html") {
    const html = await readFile(file, "utf8");
    const stub = `<script>const LOCALES=${JSON.stringify(
      await locales()
    )};</script>${STUB}`;

    response.writeHead(200, { "content-type": MIME[".html"] });
    response.end(html.replace("</head>", `${stub}</head>`));
    return;
  }

  response.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
  });
  createReadStream(file).pipe(response);
}).listen(PORT, async () => {
  console.log(`Popup preview  http://localhost:${PORT}/popup.html`);
  console.log(`Locales        ${(await locales()).join(", ")}`);
  console.log(`Params         ?loc=es&mode=DARK&nd=active&host=example.com&delay=150`);
});
