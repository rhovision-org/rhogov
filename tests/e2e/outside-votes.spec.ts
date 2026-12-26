// Any key can open a vote under a group's id. Its page says so.
import { expect } from "@playwright/test";
import { Gov } from "../../src/chain/gov";
import { revAddressOf } from "../../src/chain/keys";
import { parseInvite } from "../../src/state";
import { test } from "./fixtures";
import { KEYS, onboard, open, person, settle, startCommunity } from "./helpers";

test("a vote opened by a non-member says so on its page", async ({ browser }) => {
  const alice = await person(browser, "Alice");
  await onboard(alice, "Alice");
  const c = parseInvite(await startCommunity(alice, "Harbour"))!;
  await settle(alice);
  const as = (k: string) => new Gov(c, () => KEYS[k]);
  const A = revAddressOf(KEYS.Alice), D = revAddressOf(KEYS.Dave);
  await as("Alice").createGroup("crew", "Crew", "invite");
  await as("Alice").openIssue("own", "crew", "Repaint the boat?", "approval", ["Yes", "No"], [A]);
  // Dave is in no group.
  await as("Dave").openIssue("posed", "crew", "Give Dave the boat?", "approval", ["Yes", "No"], [A, D]);

  await open(alice, "#/g/crew");
  await alice.getByText("Give Dave the boat?").click();
  await expect(alice.getByText("isn't a member of Crew")).toBeVisible();
  await open(alice, "#/g/crew");
  await alice.getByText("Repaint the boat?").click();
  await expect(alice.getByRole("heading", { name: "Repaint the boat?" })).toBeVisible();
  await expect(alice.getByText("isn't a member of Crew")).toHaveCount(0);
});
