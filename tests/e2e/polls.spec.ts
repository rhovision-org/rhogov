// A community poll: someone in no group asks, and someone in no group answers.
import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { onboard, open, person, settle, startCommunity } from "./helpers";

test("anyone in the community can open a poll and vote in one", async ({ browser }) => {
  const alice = await person(browser, "Alice");
  await onboard(alice, "Alice");
  const invite = await startCommunity(alice, "Harbour");
  await settle(alice);

  const bob = await person(browser, "Bob");
  await onboard(bob, "Bob", invite);
  await settle(bob);
  await open(bob, "#/");
  await bob.getByRole("button", { name: "New poll" }).click();
  await bob.getByPlaceholder("e.g. When should we meet?").fill("Where shall we eat?");
  await bob.getByPlaceholder("Option 1").fill("The pier");
  await bob.getByPlaceholder("Option 2").fill("The market");
  await expect(bob.getByText("the result decides nothing by itself")).toBeVisible();
  await bob.getByRole("button", { name: "Open poll" }).click();
  await expect(bob.getByRole("heading", { name: "Where shall we eat?" })).toBeVisible({ timeout: 180_000 });

  const vote = async (who: typeof alice, option: string) => {
    await who.locator("label.choice", { hasText: option }).click();
    await who.getByRole("button", { name: "Vote", exact: true }).click();
    await settle(who);
  };
  await vote(bob, "The market");

  // Alice finds it on Home. Nobody added her to anything.
  await open(alice, "#/");
  await alice.getByRole("heading", { name: "Where shall we eat?" }).click();
  await expect(alice.getByText("read this as a show of opinion")).toBeVisible();
  await expect(alice.getByRole("button", { name: "Close the poll" })).toHaveCount(0);
  await vote(alice, "The market");
  await open(alice, new URL(alice.url()).hash);
  await expect(alice.getByText("2 votes")).toBeVisible();
  await expect(alice.locator(".result.win")).toContainText("The market");
  await expect(alice.locator(".result.win")).toContainText("2");

  await open(bob, new URL(bob.url()).hash);
  bob.once("dialog", (d) => d.accept());
  await bob.getByRole("button", { name: "Close the poll" }).click();
  await settle(bob);
  await open(alice, "#/");
  await expect(alice.getByText("No open polls.")).toBeVisible();
  await alice.getByText("Closed polls (1)").click();
  await alice.getByRole("heading", { name: "Where shall we eat?" }).click();
  await expect(alice.getByText("Voting is closed.")).toBeVisible();
  await expect(alice.getByText("Winner: The market")).toBeVisible();
});
