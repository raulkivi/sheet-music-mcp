import http from "node:http";
import { readFile } from "node:fs/promises";
import { applyAction, loadState, saveState } from "./state.mjs";

const MAX_BODY_BYTES = 16 * 1024;
const HTML_URL = new URL("./studio.html", import.meta.url);
const DESIGN_TOKENS_URL = new URL("../../../ui/packages/kit/src/tokens.css", import.meta.url);
const DESIGN_CHROME_URL = new URL("../../../ui/packages/kit/src/chrome.css", import.meta.url);
const KIT_STYLESHEETS = new Map([
  ["/design-tokens.css", DESIGN_TOKENS_URL],
  ["/design-chrome.css", DESIGN_CHROME_URL],
]);

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    request.on("data", (chunk) => {
      length += chunk.length;
      if (length > MAX_BODY_BYTES) {
        reject(new Error("Request body is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

export async function startStudioServer(session) {
  let state = await loadState();
  const eventClients = new Set();

  function broadcast() {
    const payload = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
    for (const response of eventClients) response.write(payload);
  }

  const perform = async (name, input) => {
    state = await saveState(applyAction(state, name, input));
    broadcast();
    return state;
  };

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      if (request.method === "GET" && KIT_STYLESHEETS.has(url.pathname)) {
        const css = await readFile(KIT_STYLESHEETS.get(url.pathname), "utf8");
        response.writeHead(200, {
          "content-type": "text/css; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(css);
        return;
      }
      if (request.method === "GET" && url.pathname === "/") {
        const html = await readFile(HTML_URL, "utf8");
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'",
        });
        response.end(html);
        return;
      }

      if (request.method === "GET" && url.pathname === "/state") {
        sendJson(response, 200, state);
        return;
      }

      if (request.method === "GET" && url.pathname === "/events") {
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        response.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
        eventClients.add(response);
        request.on("close", () => eventClients.delete(response));
        return;
      }

      if (request.method === "POST" && url.pathname === "/action") {
        const requestBody = await readRequestBody(request);
        let body;
        try {
          body = JSON.parse(requestBody || "{}");
        } catch {
          sendJson(response, 400, { error: "Request body must be valid JSON." });
          return;
        }
        const next = await perform(body.name, body.input);
        sendJson(response, 200, next);
        return;
      }

      sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      session.log(`Kannel canvas request failed: ${error.message}`);
      if (!response.headersSent) {
        sendJson(response, 400, { error: error.message });
      } else {
        response.end();
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("The Kannel canvas did not receive a TCP port.");
  }

  return {
    url: `http://127.0.0.1:${address.port}/`,
    perform,
    async close() {
      for (const response of eventClients) response.end();
      eventClients.clear();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
