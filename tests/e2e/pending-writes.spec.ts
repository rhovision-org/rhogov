// A signed write that may still land is remembered across a reload, is not
// started again, and can be looked up from Account (#65's reload half).
import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { revAddressOf } from "../../src/chain/keys";
import { Gov } from "../../src/chain/gov";
import { parseInvite } from "../../src/state";
import { APP, KEYS, NODE, onboard, open, person, settle, startCommunity } from "./helpers";

test("a write still unknown is remembered across a reload, not repeated, and checked from Account", async ({ browser }) => {
  const alice = await person(browser, "Alice");
  await onboard(alice, "Alice");
  const invite = await startCommunity(alice, `Pending ${Date.now()}`);
  // Alice's name goes on the new community's list by itself, in its own deploy.
  // Let it land first, so that leaving the group is the only write left unknown.
  const names = new Gov(parseInvite(invite)!, () => null);
  await expect.poll(async () => (await names.names().catch(() => ({} as Record<string, string>)))[revAddressOf(KEYS.Alice)], { timeout: 180_000 }).toBeTruthy();
  await settle(alice);

  await open(alice, "#/groups");
  await alice.getByRole("button", { name: "＋ New group" }).click();
  await alice.getByPlaceholder("e.g. Budget committee").fill("Stalled club");
  await alice.getByRole("button", { name: "Create group" }).click();
  await settle(alice);
  const groupHash = (await alice.evaluate(() => location.hash)).replace(/\/?$/, "") + "/about";
  await open(alice, groupHash);
  alice.on("dialog", (d) => d.accept());

  // The node takes the deploy, but no status read ever finds it in a block.
  await alice.route("**/api/deploy", (route) => route.fulfill({ status: 200, body: "Success" }));
  await alice.route("**/api/v1/deploy-settlement/*", (route) => route.fulfill({
    json: { deployId: route.request().url().split("/").at(-1), stage: "notProcessed" },
  }));
  await alice.clock.install();
  await alice.getByRole("button", { name: "Leave group" }).click();
  await expect(alice.getByText("Signed and sent. Waiting for a block…")).toBeVisible();
  await alice.clock.fastForward(15 * 60_000 + 1_000);
  await expect(alice.getByText(/Don't repeat it yet/)).toBeVisible();

  // After a reload, the same action is refused, and nothing new is sent.
  let deploys = 0;
  await alice.unroute("**/api/deploy");
  await alice.route("**/api/deploy", async (route) => { deploys++; await route.fulfill({ status: 200, body: "Success" }); });
  await open(alice, groupHash);
  await alice.getByRole("button", { name: "Leave group" }).click();
  await expect(alice.getByText("Not repeated: Leaving Stalled club")).toBeVisible();
  expect(deploys, "no second deploy").toBe(0);
  await alice.locator(".toast button[aria-label=Dismiss]").evaluateAll((bs) => bs.forEach((b) => (b as HTMLElement).click()));

  // Account lists it; checking it while it's still out says so and keeps it.
  await alice.goto(APP + "#/account");
  await expect(alice.getByRole("heading", { name: "Waiting to hear about" })).toBeVisible();
  await expect(alice.getByText("Leaving Stalled club", { exact: true })).toBeVisible();
  await alice.getByRole("button", { name: "Check it" }).click();
  await expect(alice.getByText(/Finality is still unconfirmed/)).toBeVisible();

  // Once the node has an answer, checking says what happened and lets it go.
  await alice.unroute("**/api/v1/deploy-settlement/*");
  await alice.route("**/api/v1/deploy-settlement/*", (route) => route.fulfill({
    json: { deployId: route.request().url().split("/").at(-1), stage: "finalizedError", finalized: true, blockHash: "ab".repeat(32) },
  }));
  await alice.route("**/api/v1/deploy-status/*", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ ProcessedWithError: { deployError: "deliberate test failure", block: { blockHash: "ab".repeat(32) } } }),
  }));
  await alice.getByRole("button", { name: "Check it" }).click();
  await expect(alice.getByText("It failed: Leaving Stalled club")).toBeVisible();
  await expect(alice.getByText(/deploy finalized with an error/)).toBeVisible();
  await expect(alice.getByRole("heading", { name: "Waiting to hear about" })).toHaveCount(0);
});

test("when the browser can't keep a note of the signature, nothing is sent", async ({ browser }) => {
  const alice = await person(browser, "Alice");
  await onboard(alice, "Alice");
  await startCommunity(alice, `Refused ${Date.now()}`);
  await settle(alice);
  await open(alice, "#/groups");
  await alice.getByRole("button", { name: "＋ New group" }).click();
  await alice.getByPlaceholder("e.g. Budget committee").fill("Refused club");
  await alice.getByRole("button", { name: "Create group" }).click();
  await settle(alice);
  const groupHash = (await alice.evaluate(() => location.hash)).replace(/\/?$/, "") + "/about";
  alice.on("dialog", (d) => d.accept());

  // From here on, this browser refuses to store a pending-write record.
  await alice.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k.startsWith("rhogov:pending-write:")) throw new DOMException("quota", "QuotaExceededError");
      return set.call(this, k, v);
    };
  });
  await open(alice, groupHash);
  // Count only this write: with a name directory, putting Alice's name on the new
  // community's list is a separate background deploy that can land meanwhile.
  let deploys = 0;
  await alice.route("**/api/deploy", async (route) => { if (route.request().postData()?.includes("refused-club")) deploys++; await route.continue(); });
  await alice.getByRole("button", { name: "Leave group" }).click();
  await expect(alice.getByText(/couldn't keep a note of the signature, so nothing was sent/)).toBeVisible();
  expect(deploys, "nothing sent").toBe(0);
  await expect(alice.getByRole("button", { name: "Leave group" })).toBeVisible();
});

test("with review on, the exact rholang is shown, and Cancel signs nothing", async ({ browser }) => {
  const alice = await person(browser, "Alice");
  await onboard(alice, "Alice");
  await startCommunity(alice, `Review ${Date.now()}`);
  await settle(alice);
  await alice.goto(APP + "#/account");
  await alice.getByLabel("Show me the exact rholang before I sign each action").check();

  await open(alice, "#/groups");
  // Count only this write: with a name directory, putting Alice's name on the new
  // community's list is a separate background deploy that can land meanwhile.
  let deploys = 0;
  await alice.route("**/api/deploy", async (route) => { if (route.request().postData()?.includes("Reviewed club")) deploys++; await route.continue(); });
  await alice.getByRole("button", { name: "＋ New group" }).click();
  await alice.getByPlaceholder("e.g. Budget committee").fill("Reviewed club");
  await alice.getByRole("button", { name: "Create group" }).click();
  await expect(alice.getByText("Sign: Creating “Reviewed club”")).toBeVisible();
  await expect(alice.locator("pre.code")).toContainText("Reviewed club");
  await alice.getByRole("button", { name: "Cancel" }).click();
  await expect(alice.getByText("Sign: Creating “Reviewed club”")).toHaveCount(0);
  expect(deploys, "nothing signed").toBe(0);

  await alice.getByRole("button", { name: "＋ New group" }).click();
  await alice.getByPlaceholder("e.g. Budget committee").fill("Reviewed club");
  await alice.getByRole("button", { name: "Create group" }).click();
  await alice.getByRole("button", { name: "Sign and send" }).click();
  await settle(alice);
  await expect(alice.getByRole("heading", { name: "Reviewed club" })).toBeVisible();
  expect(deploys).toBe(1);
});

test("a saved write that a merge dropped says so when checked from Account, and is let go", async ({ browser }) => {
  const alice = await person(browser, "Alice");
  await onboard(alice, "Alice");
  await startCommunity(alice, `Dropped ${Date.now()}`);

  // A receipt left by an earlier visit, on the chain this node really serves.
  const kept = () => alice.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("rhogov:pending-write:")).length);
  await alice.evaluate(async ({ node, addr }) => {
    const [genesis] = await (await fetch(`${node}/api/blocks/0/0`)).json();
    localStorage.setItem("rhogov:pending-write:dropped", JSON.stringify({
      id: "dropped", title: "Leaving Dropped club", node, addr, sig: "3045deadbeef", genesis: genesis.blockHash, at: Date.now(),
    }));
  }, { node: NODE, addr: revAddressOf(KEYS.Alice) });
  await alice.route("**/api/v1/deploy-settlement/*", (route) => route.fulfill({
    json: { deployId: route.request().url().split("/").at(-1), stage: "finalizedRejected", execution: "rejected", finalized: true, settlementConfirmed: false, blockHash: "ab".repeat(32) },
  }));

  await open(alice, "#/account");
  await expect(alice.getByText("Leaving Dropped club", { exact: true })).toBeVisible();
  expect(await kept()).toBe(1);
  await alice.getByRole("button", { name: "Check it" }).click();

  await expect(alice.getByText("It was not recorded: Leaving Dropped club")).toBeVisible();
  await expect(alice.getByText(/kept a conflicting action.*not recorded.*try again/)).toBeVisible();
  await expect(alice.getByRole("heading", { name: "Waiting to hear about" })).toHaveCount(0);
  expect(await kept(), "the receipt is removed").toBe(0);
});
