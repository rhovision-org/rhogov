import { createServer, type ServerResponse } from "node:http";
import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { installExploreRouting } from "./helpers";
import { localnetExploreQueue } from "../localnet-explore";

for (const closeActive of [false, true]) {
  test(closeActive
    ? "closing an in-flight explore context releases the queue"
    : "a queued exploration is skipped after its context closes", async ({ browser }) => {
    test.setTimeout(30_000);
    let held: ServerResponse | undefined;
    const seen: string[] = [];
    const server = createServer((req, res) => {
      const url = req.url ?? "";
      if (url.startsWith("/api/explore-deploy")) {
        seen.push(url);
        if (url.includes("hold")) { held = res; return; }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end("<html><title>explore routing regression</title></html>");
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });

    const base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    const queue = localnetExploreQueue(base)!;
    let queued = 0;
    const completed: number[] = [];
    const failures: number[] = [];
    const tracked = {
      ...queue,
      run<T>(request: () => Promise<T>) {
        const id = ++queued;
        return queue.run(request).then(value => {
          completed.push(id);
          return value;
        }, error => {
          failures.push(id);
          throw error;
        });
      },
    };
    const aContext = await browser.newContext();
    const bContext = await browser.newContext();
    try {
      await installExploreRouting(aContext, tracked);
      await installExploreRouting(bContext, tracked);
      const a = await aContext.newPage(), b = await bContext.newPage();
      await a.goto(base);
      await b.goto(base);
      await a.evaluate(() => { void fetch("/api/explore-deploy?hold").catch(() => {}); });
      await expect.poll(() => !!held, { timeout: 5000 }).toBe(true);
      await b.evaluate(() => { void fetch("/api/explore-deploy?queued").catch(() => {}); });
      await expect.poll(() => queued, { timeout: 5000 }).toBe(2);
      if (closeActive) await aContext.close();
      else await bContext.close();
      if (held && !held.destroyed && !held.writableEnded) held.end("{}");

      const survivor = closeActive ? b : a;
      const response = await survivor.evaluate(async () => {
        return await (await fetch("/api/explore-deploy?survivor")).json();
      });
      expect(response).toEqual({ ok: true });
      expect(queued).toBe(3);
      await expect.poll(() => completed.length).toBe(3);
      expect(failures).toEqual([]);
      // Chromium may release a pending read directly when disposing routing.
      // The invariant is that the queued callback resolves without a teardown
      // error and the surviving context still gets its own response.
      if (closeActive) expect(seen).toContain("/api/explore-deploy?queued");
    } finally {
      if (held && !held.destroyed && !held.writableEnded) held.end("{}");
      await Promise.allSettled([aContext.close(), bContext.close()]);
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}
