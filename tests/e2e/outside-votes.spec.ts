// Any key can open a vote under a group's id. It must not pass for the group's own.
import { expect } from "@playwright/test";
import { Gov } from "../../src/chain/gov";
import { revAddressOf } from "../../src/chain/keys";
import { parseInvite } from "../../src/state";
import { test } from "./fixtures";
import { KEYS, onboard, open, person, settle, startCommunity } from "./helpers";

test("a vote opened by a non-member is listed apart from the group's votes", async ({ browser }) => {
  const alice = await person(browser, "Alice");
  await onboard(alice, "Alice");
  const c = parseInvite(await startCommunity(alice, "Harbour"))!;
  await settle(alice);
  const as = (k: string) => new Gov(c, () => KEYS[k]);
  const A = revAddressOf(KEYS.Alice), D = revAddressOf(KEYS.Dave);
  await as("Alice").createGroup("crew", "Crew", "invite");
  await as("Alice").openIssue("own", "crew", "Repaint the boat?", "approval", ["Yes", "No"], [A]);
  // Dave is in no group. He lists Alice too, which would ask for her vote.
  await as("Dave").openIssue("posed", "crew", "Give Dave the boat?", "approval", ["Yes", "No"], [A, D]);
  await as("Dave").cast("posed", ["Yes"]);

  await open(alice, "#/g/crew");
  await expect(alice.getByRole("tab", { name: "Votes (1)" })).toBeVisible();
  await expect(alice.getByText("Repaint the boat?")).toBeVisible();
  await expect(alice.getByText("Give Dave the boat?")).toBeHidden();
  await alice.getByText("Opened by people who aren't members (1)").click();
  await expect(alice.getByText("Give Dave the boat?")).toBeVisible();
  await expect(alice.getByText("Your vote is needed")).toHaveCount(1); // only for the group's own

  await alice.getByText("Give Dave the boat?").click();
  await expect(alice.getByText("isn't a member of Crew")).toBeVisible();

  await open(alice, "#/");
  await expect(alice.getByText("Repaint the boat?")).toBeVisible();
  await expect(alice.getByText("Give Dave the boat?")).toHaveCount(0);
});
