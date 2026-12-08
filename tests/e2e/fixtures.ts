import { test as base } from "@playwright/test";

// browser is worker-scoped. Contexts created manually by an individual test
// do not belong to Playwright's test-scoped context fixture. Do not keep their
// background polls alive for subsequent tests. Contexts already present at
// test entry (including deliberate beforeAll fixtures) retain their owner.
export const test = base.extend<{ closeTestContexts: void }>({
  closeTestContexts: [async ({ browser }, use) => {
    const existing = new Set(browser.contexts());
    try {
      await use();
    } finally {
      const owned = browser.contexts().filter(ctx => !existing.has(ctx));
      await Promise.all(owned.map(ctx => ctx.close()));
    }
  }, { auto: true }],
});
