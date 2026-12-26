// The Issue contract lets whoever opens a vote pick who takes part. In a council,
// only the council's people count.
import { expect, type Page } from "@playwright/test";
import { Gov } from "../../src/chain/gov";
import { revAddressOf } from "../../src/chain/keys";
import { parseInvite } from "../../src/state";
import { test } from "./fixtures";
import { KEYS, onboard, open, person, settle, startCommunity } from "./helpers";

test("people outside a council can't move its voting power or its votes", async ({ browser }) => {
  const page = await person(browser, "Alice");
  await onboard(page, "Alice");
  const c = parseInvite(await startCommunity(page, "Harbour"))!;
  await settle(page);
  const as = (k: string) => new Gov(c, () => KEYS[k]);
  const [A, B, D] = ["Alice", "Bob", "Dave"].map((k) => revAddressOf(KEYS[k]));
  const alice = as("Alice"), bob = as("Bob"), dave = as("Dave");

  // Alice is the users, Bob the developers. Dave is in neither council.
  const council = async (cid: string, name: string) => {
    await alice.createGroup(cid, name, "invite");
    await alice.createGroup(`${cid}.users`, "Users", "invite");
    await bob.createGroup(`${cid}.dev`, "Developers", "invite");
    await alice.openIssue(`${cid}-own`, cid, "Which berth?", "approval", ["North", "South"], [A, B]);
    await alice.proposeTerm(`${cid}-own`, `{"phase": "vote", "hold": true}`);
    await alice.cast(`${cid}-own`, ["North"]);
    await bob.cast(`${cid}-own`, ["South"]);
  };
  const score = (p: Page, option: string) => p.locator(".section.card > .result", { hasText: option }).locator("b");
  const decision = (cid: string, iid = `${cid}-own`) => `#/c/${cid}/d/${iid}`;

  // 1. The council's own estimate, whose roll happens to include Dave.
  await council("council-real", "Real council");
  const both = (users: number, dev: number) => [`council-real.users=${users}`, `council-real.dev=${dev}`];
  await alice.openIssue("council-real.weights", "council-real", "Berths", "estimate", ["council-real.users", "council-real.dev"], [A, B, D]);
  await alice.cast("council-real.weights", both(80, 20));
  await open(page, decision("council-real"));
  await expect(score(page, "North")).toHaveText("80%");
  await dave.cast("council-real.weights", both(0, 100));
  await page.reload();
  await open(page, decision("council-real"));
  await expect(page.getByText("Leading overall: North")).toBeVisible();
  await expect(score(page, "North")).toHaveText("80%");
  await expect(score(page, "South")).toHaveText("20%");
  await open(page, "#/c/council-real/power");
  await expect(page.getByText("The median of 1 participant estimate.")).toBeVisible();

  // 2. A decision Dave opened under the council's id, with himself on the roll.
  await dave.openIssue("posed", "council-real", "Give Dave the berth?", "approval", ["Yes", "No"], [A, D]);
  await dave.proposeTerm("posed", `{"phase": "vote", "hold": true}`);
  await dave.cast("posed", ["Yes"]);
  await alice.cast("posed", ["No"]);
  await open(page, decision("council-real", "posed"));
  await expect(page.getByText("isn't a member of Real council")).toBeVisible();
  await expect(score(page, "No")).toHaveText("80%");
  await expect(score(page, "Yes")).toHaveText("0%");

  // 3. A decision belongs to one council, whatever address it is opened from.
  await council("council-late", "Late council");
  await open(page, decision("council-late", "posed"));
  await expect(page.getByText("This decision doesn't exist.")).toBeVisible();
});
