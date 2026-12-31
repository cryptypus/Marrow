import { createServer } from "node:http";
import { expect } from "vitest";
import { it } from "./it";
import { launch } from "./launch";
import { run } from "./steps";

it("loads a non-embeddable site in a separate browser and keeps its test cookie", async () => {
  const app = await launch();
  let loaded = false;
  const server = createServer((request, response) => {
    if (request.url === "/loaded") {
      loaded = request.headers.cookie === "test=ok";
      response.writeHead(204).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/html",
      "X-Frame-Options": "DENY",
      "Set-Cookie": "test=ok; Path=/; HttpOnly",
    });
    response.end('<title>Browser test</title><script>fetch("/loaded")</script>');
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    await run(app, "marrow.browser.open", { url: `http://127.0.0.1:${address.port}/` });
    await expect.poll(() => loaded, { timeout: 15000 }).toBe(true);
  } finally {
    server.close();
    await app.close();
  }
});
