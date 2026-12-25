// Pilot rehearsal (#116): an organizer opens one real decision, then newcomers on a
// phone follow only the invite link and what the screen tells them. Each newcomer's
// time runs from opening the invite to a ballot recorded; #116's target is a valid
// ballot within five minutes with no individual help. Red by design while newcomers
// who join after a vote opens wait for its opener to add them (the roll, #6).
//   RHOGOV_AUDIT=1 npx playwright test audit/pilot-rehearsal
// Screenshots go to test-results/pilot (PILOT_SHOTS); the timeline is printed.
import { expect, devices, type Browser, type Page } from "@playwright/test";
import { test } from "../fixtures";
import { APP, installExploreRouting, explore, onboard, open, person, settle, startCommunity } from "../helpers";

const SHOTS = process.env.PILOT_SHOTS ?? "test-results/pilot";

async function phone(browser: Browser, name: string): Promise<Page> {
  const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
  const ctx = await browser.newContext({ ...pixel, deviceScaleFactor: 1 });
  if (explore) await installExploreRouting(ctx, explore);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { throw new Error(`${name}: ${e.message}`); });
  return page;
}

const log: string[] = [];
const blocked: string[] = [];
const note = (s: string) => { log.push(s); console.log("PILOT " + s); };

test("pilot rehearsal: newcomers on a phone, invite to ballot", async ({ browser }) => {
  const org = await person(browser, "Alice");
  await onboard(org, "Alice");
  const invite = await startCommunity(org, `Pilot ${Date.now()}`);
  await settle(org);
  await open(org, "#/groups");
  await org.getByRole("button", { name: "＋ New group" }).click();
  await org.getByPlaceholder("e.g. Budget committee").fill("Intro demo");
  await org.getByRole("button", { name: "Create group" }).click();
  await settle(org);
  await org.getByRole("button", { name: "＋ New vote" }).click();
  await org.getByPlaceholder("e.g. Which venue for the spring meetup?").fill("Which format for the next RhoGov intro demo?");
  await org.getByPlaceholder("Option 1").fill("Live walkthrough");
  await org.getByPlaceholder("Option 2").fill("Recorded video");
  await org.getByRole("button", { name: "Open vote" }).click();
  await settle(org);
  const issueHash = await org.evaluate(() => location.hash);
  note(`vote ${issueHash}`);
  await open(org, "#/");

  const pages: Record<string, Page> = {};
  for (const who of ["Nia", "Omar", "Pita", "Quinn"]) {
    if (who === "Quinn") {
      // The organizer looks at the vote: the three are added; then Nia votes.
      await open(org, issueHash);
      await expect(org.getByText("Adding 3 new members to the vote")).toBeVisible({ timeout: 60_000 });
      await settle(org);
      note("organizer visit added the three");
      const nia = pages.Nia;
      await open(nia, issueHash);
      await nia.locator("label.choice", { hasText: "Live walkthrough" }).click();
      await nia.getByRole("button", { name: "Vote", exact: true }).click();
      await settle(nia);
      note("Nia voted after the organizer's visit");
    }
    const p = await phone(browser, who);
    pages[who] = p;
    const t0 = Date.now();
    const at = (step: string) => note(`${who} ${((Date.now() - t0) / 1000).toFixed(0)}s ${step}`);
    let n = 0;
    const shot = async (s: string) => p.screenshot({ path: `${SHOTS}/${who}-${String(++n).padStart(2, "0")}-${s}.png`, fullPage: true });

    await p.goto(APP + invite.slice(invite.indexOf("#")));
    await shot("invite");
    await p.getByRole("button", { name: "Get started" }).click();
    await p.getByPlaceholder("e.g. Ada").fill(who);
    await shot("identity");
    await p.getByRole("button", { name: "Continue" }).click(); // new key is the default
    at("key made");
    await shot("after-key");
    // What does the newcomer see now, and where is the faucet?
    const get = p.getByRole("button", { name: "Get test REV" }).first();
    await expect(get).toBeVisible();
    await get.click();
    at("faucet asked");
    await shot("faucet");
    await settle(p);
    await shot("after-faucet");
    await expect(p.getByText("Your balance: 0 REV")).toHaveCount(0, { timeout: 180_000 });
    at("REV landed");
    note(`${who} sees: ${(await p.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 600)}`);
    // Follow the screen to the group.
    await p.goto(APP + "#/groups");
    await shot("groups");
    await p.getByText("Intro demo").first().click();
    await shot("group");
    const join = p.getByRole("button", { name: "Join group" });
    await expect(join).toBeEnabled({ timeout: 180_000 });
    at("join enabled");
    await join.click();
    await settle(p);
    at("joined");
    await shot("joined");
    await p.goto(APP + issueHash);
    await p.reload();
    await expect(p.getByText("Reading the chain")).toHaveCount(0, { timeout: 120_000 });
    await p.waitForTimeout(2000);
    await shot("vote");
    note(`${who} vote page: ${(await p.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 600)}`);
    const choice = p.locator("label.choice", { hasText: "Live walkthrough" });
    if (await choice.count() === 0 || !(await p.getByRole("button", { name: "Vote", exact: true }).isVisible())) {
      at("CANNOT VOTE without help");
      blocked.push(`${who}: ${(await p.locator(".callout.warn").last().innerText().catch(() => "")).trim()}`);
      continue;
    }
    await choice.click();
    await p.getByRole("button", { name: "Vote", exact: true }).click();
    await settle(p);
    at("ballot recorded");
    await shot("voted");
  }
  await open(org, issueHash);
  await org.waitForTimeout(20_000);
  note(`organizer sees after Quinn: ${(await org.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 900)}`);
  await org.screenshot({ path: `${SHOTS}/organizer-end.png`, fullPage: true });
  console.log(log.join("\n"));
  expect(blocked, "newcomers who could not vote unassisted").toEqual([]);
});
