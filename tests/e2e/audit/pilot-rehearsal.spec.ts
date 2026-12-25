// Pilot rehearsal (#116): an organizer opens one decision, then newcomers on a phone
// follow only the invite link and what the screen tells them.
//
// This is a rehearsal with scripted browsers on a local node. It is NOT the #116
// acceptance, which is 7 of 10 consenting real newcomers on the Playground.
//
// The unassisted path counts only what #116 counts: a ballot recorded within five
// minutes of opening the invite, with no help from anyone. "Recorded" is confirmed
// independently, from a fresh read of the vote by an observer who is not its opener
// (the opener's visit would add people to the roll, which is help), not from the
// newcomer's screen settling. That read is the vote's ballot count, so it confirms a
// newcomer's ballot only because attempts here run one at a time: a serialized
// local-fixture observation, not participant-specific evidence for #116 acceptance.
// Each attempt gets one outcome from #116's list:
//   completed    ballot confirmed within the deadline, unassisted
//   interrupted  a step the newcomer can't pass alone, or the deadline passed (reason kept)
//   unknown      the attempt failed in a way the script didn't anticipate
// "confused" and "withdrawn" need a person to observe, so a script never reports them.
// The unassisted record is printed and written to unassisted.json before anything else
// runs. Only then does an organizer diagnostic help those interrupted at the roll (and
// nobody else); its ballots are recorded as "assisted" and never count toward the
// unassisted result, and a failure in it can't lose the unassisted record.
//
// Red by design while newcomers who join after a vote opens wait for its opener to add
// them to the roll (#6). It turns green when every unassisted attempt completes.
//   RHOGOV_AUDIT=1 npx playwright test audit/pilot-rehearsal
// Screenshots go to test-results/pilot (PILOT_SHOTS); the per-attempt record is printed.
import { expect, devices, type Browser, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "../fixtures";
import { APP, installExploreRouting, explore, onboard, open, person, settle, startCommunity } from "../helpers";

const SHOTS = process.env.PILOT_SHOTS ?? "test-results/pilot";
const DEADLINE_MS = 5 * 60_000;
const NEWCOMERS = ["Nia", "Omar", "Pita", "Quinn"];
const OPTION = "Live walkthrough";

type Outcome = "completed" | "interrupted" | "unknown" | "assisted";
interface Attempt { who: string; outcome: Outcome; seconds: number | null; detail: string; roll?: boolean; }

async function phone(browser: Browser, name: string): Promise<Page> {
  const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
  const ctx = await browser.newContext({ ...pixel, deviceScaleFactor: 1 });
  if (explore) await installExploreRouting(ctx, explore);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { throw new Error(`${name}: ${e.message}`); });
  return page;
}

/** A fresh read of the vote by someone else: how many ballots the chain holds. */
async function ballotsOnChain(org: Page, issueHash: string): Promise<number> {
  await open(org, issueHash);
  const line = org.getByText(/\d+ of \d+ voted/).first();
  await expect(line).toBeVisible();
  return Number(/(\d+) of/.exec(await line.innerText())![1]);
}

const idle = (p: Page, timeout: number) =>
  p.waitForFunction(() => !document.querySelector(".toast .spinner"), null, { timeout });

// Every newcomer may use their whole five minutes, plus setup and the diagnostic.
test.setTimeout(NEWCOMERS.length * (DEADLINE_MS + 2 * 60_000) + 15 * 60_000);

test("pilot rehearsal: newcomers on a phone, invite to a recorded ballot", async ({ browser }) => {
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
  await org.getByPlaceholder("Option 1").fill(OPTION);
  await org.getByPlaceholder("Option 2").fill("Recorded video");
  await org.getByRole("button", { name: "Open vote" }).click();
  await settle(org);
  const issueHash = await org.evaluate(() => location.hash);
  await open(org, "#/");
  // The observer reads ballots; not the opener, and never a member, so a read changes nothing.
  const observer = await person(browser, "Bob");
  await onboard(observer, "Bob", invite);
  await settle(observer);

  const attempts: Attempt[] = [];
  const pages: Record<string, Page> = {};

  // --- Unassisted: nobody else acts while a newcomer is trying. ---
  for (const who of NEWCOMERS) {
    const p = await phone(browser, who);
    pages[who] = p;
    let n = 0;
    const shot = (s: string) => p.screenshot({ path: `${SHOTS}/${who}-${String(++n).padStart(2, "0")}-${s}.png` });
    const t0 = Date.now();
    const left = () => Math.max(1, DEADLINE_MS - (Date.now() - t0));
    const steps: string[] = [];
    const at = (s: string) => steps.push(`${((Date.now() - t0) / 1000).toFixed(0)}s ${s}`);
    const record = (outcome: Outcome, detail: string, seconds: number | null = null, roll = false) =>
      attempts.push({ who, outcome, seconds, roll, detail: `${detail} [${steps.join("; ")}]` });
    try {
      await p.goto(APP + invite.slice(invite.indexOf("#")));
      await shot("invite");
      await p.getByRole("button", { name: "Get started" }).click({ timeout: left() });
      await p.getByPlaceholder("e.g. Ada").fill(who, { timeout: left() });
      await p.getByRole("button", { name: "Continue" }).click({ timeout: left() }); // a new key is the default
      at("key made");
      await p.getByRole("button", { name: "Get test REV" }).first().click({ timeout: left() });
      at("test REV asked");
      await expect(p.getByText("Your balance: 0 REV")).toHaveCount(0, { timeout: left() });
      at("test REV landed");
      await shot("funded");
      await p.goto(APP + "#/groups");
      await p.getByText("Intro demo").first().click({ timeout: left() });
      await p.getByRole("button", { name: "Join group" }).click({ timeout: left() });
      await idle(p, left());
      at("joined");
      await p.goto(APP + issueHash);
      await p.reload();
      await expect(p.getByText("Reading the chain")).toHaveCount(0, { timeout: left() });
      await shot("vote");
      const choice = p.locator("label.choice", { hasText: OPTION });
      if (!(await choice.isVisible())) {
        const why = (await p.locator(".callout.warn").last().innerText().catch(() => "no ballot shown")).trim();
        record("interrupted", why, null, /after this vote opened/.test(why)); // waiting to be put on the roll

        continue;
      }
      const before = await ballotsOnChain(observer, issueHash);
      await choice.click({ timeout: left() });
      await p.getByRole("button", { name: "Vote", exact: true }).click({ timeout: left() });
      await idle(p, left());
      at("ballot sent");
      const after = await ballotsOnChain(observer, issueHash);
      const seconds = (Date.now() - t0) / 1000;
      if (after !== before + 1) record("unknown", `the observer's read shows ${after} ballots, expected ${before + 1}`, seconds);
      else if (seconds * 1000 > DEADLINE_MS) record("interrupted", "ballot recorded after the five-minute deadline", seconds);
      else record("completed", "ballot confirmed by the observer's read", seconds);
    } catch (e) {
      const late = Date.now() - t0 >= DEADLINE_MS;
      record(late ? "interrupted" : "unknown", late ? "five-minute deadline passed" : String(e).split("\n")[0]);
    }
  }

  // --- Keep the unassisted record before anything else can fail. ---
  const unassisted = [...attempts];
  const completed = unassisted.filter((a) => a.outcome === "completed").length;
  for (const a of unassisted) console.log(`PILOT ${a.who}: ${a.outcome}${a.seconds !== null ? ` in ${a.seconds.toFixed(0)}s` : ""} — ${a.detail}`);
  console.log(`PILOT unassisted: ${completed} of ${NEWCOMERS.length} completed within five minutes (rehearsal, not #116 acceptance)`);
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(`${SHOTS}/unassisted.json`, JSON.stringify({ deadlineSeconds: DEADLINE_MS / 1000, completed, of: NEWCOMERS.length, attempts: unassisted }, null, 2));

  // --- Organizer diagnostic: help only those waiting for the roll. Never counts as unassisted. ---
  const stuck = unassisted.filter((a) => a.outcome === "interrupted" && a.roll);
  const assisted: Attempt[] = [];
  if (stuck.length) try {
    await open(org, issueHash);
    const add = org.getByRole("button", { name: /^Add \d+ new members? to the vote$/ });
    // Before any ballot the opener's visit adds them by itself; after one it takes a press.
    const auto = org.getByText(/^Adding .* to the vote$/);
    await expect(auto.or(add).first()).toBeVisible();
    if (await add.isVisible() && !(await auto.isVisible())) { org.once("dialog", (d) => d.accept()); await add.click(); }
    await settle(org);
    for (const a of stuck) {
      const p = pages[a.who];
      await open(p, issueHash);
      const choice = p.locator("label.choice", { hasText: OPTION });
      if (!(await choice.waitFor({ timeout: 60_000 }).then(() => true, () => false))) { console.log(`PILOT ${a.who}: still no ballot after the organizer's help`); continue; }
      const before = await ballotsOnChain(observer, issueHash);
      await choice.click();
      await p.getByRole("button", { name: "Vote", exact: true }).click();
      await settle(p);
      if (await ballotsOnChain(observer, issueHash) === before + 1)
        assisted.push({ who: a.who, outcome: "assisted", seconds: null, detail: "voted after the organizer added them to the roll" });
    }
  } catch (e) {
    console.log(`PILOT diagnostic stopped: ${String(e).split("\n")[0]}`);
  }
  for (const a of assisted) console.log(`PILOT ${a.who}: assisted — ${a.detail}`);
  writeFileSync(`${SHOTS}/assisted.json`, JSON.stringify(assisted, null, 2));
  expect(unassisted.filter((a) => a.outcome !== "completed").map((a) => `${a.who}: ${a.outcome} — ${a.detail}`),
    "every unassisted attempt ends in a confirmed ballot within five minutes").toEqual([]);
});
