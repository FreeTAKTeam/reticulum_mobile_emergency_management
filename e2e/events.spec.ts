import { expect, test } from "@playwright/test";

import { defaultSettings, gotoApp, seedAppStorage, stubNativeMecpEncoder } from "./support/app";

const GREEK_CALLSIGN_PATTERN = /^(Alpha|Beta|Gamma|Delta|Epsilon|Zeta|Eta|Theta|Iota|Kappa|Lambda|Mu|Nu|Xi|Omicron|Pi|Rho|Sigma|Tau|Upsilon|Phi|Chi|Psi|Omega)\d{3}$/;

test("the event form keeps what the operator typed when the event cannot be built", async ({ page }) => {
  await seedAppStorage(page);
  await gotoApp(page, "/events");

  await page.getByRole("button", { name: "Add event", exact: true }).click();

  const createForm = page.locator("form.create-form");
  const callsignInput = createForm.getByLabel("Configured call sign");
  await expect(callsignInput).toHaveValue(GREEK_CALLSIGN_PATTERN);

  await expect(createForm.getByRole("button", { name: /Severity/ })).toBeVisible();
  await createForm.getByRole("button", { name: /Severity/ }).click();
  await expect(createForm.getByRole("button", { name: /Mayday/ })).toBeVisible();
  await createForm.locator(".severity-menu").getByRole("button", { name: /Urgent/ }).click();
  await createForm.getByRole("button", { name: /Severity Urgent/ }).click();
  await createForm.locator(".severity-menu").getByRole("button", { name: /Safety/ }).click();
  await expect(createForm.getByRole("button", { name: /Position \/ Movement/ })).toBeVisible();
  await expect(createForm.getByRole("button", { name: /P01 Stranded \/ stuck/ })).toBeVisible();
  await expect(createForm.getByLabel("MECP reference")).toHaveCount(0);
  await expect(createForm.getByLabel("MECP pax count")).toHaveCount(0);
  await expect(createForm.getByLabel("MECP GPS coordinates")).toHaveCount(0);
  await expect(createForm.getByLabel("MECP ETA minutes")).toHaveCount(0);
  await createForm.getByLabel("Optional details").fill("north gate");

  // A browser has no native runtime, which is what builds MECP text.
  const preview = createForm.getByLabel("MECP body preview");
  await expect(preview).toContainText("MECP events need the Android app.");
  await createForm.getByRole("button", { name: "Add event" }).click();
  await expect(createForm.getByLabel("Optional details")).toHaveValue("north gate");
  await expect(page.locator("article.event")).toHaveCount(0);
});

test("the event form sends the text that the runtime builds", async ({ page }) => {
  await stubNativeMecpEncoder(page);
  await seedAppStorage(page);
  await gotoApp(page, "/events");
  await page.getByRole("button", { name: "Add event", exact: true }).click();
  const createForm = page.locator("form.create-form");
  await createForm.getByLabel("Optional details").fill("north gate");
  await expect(createForm.getByLabel("MECP body preview")).toContainText("runtime text for P01 north gate");
  await createForm.getByRole("button", { name: "Add event" }).click();

  await expect(page.getByRole("article").getByRole("heading", { name: "runtime text for P01 north gate" })).toBeVisible();
  await expect(createForm).toBeHidden();
});

test("operators can remove MECP event timeline entries", async ({ page }) => {
  await seedAppStorage(page, {
    events: [{ uid: "evt-1", summary: "MECP/2/P01 north gate", callsign: "Omega999", updatedAt: Date.now() }],
  });
  await gotoApp(page, "/events");

  const timelineEvent = page.getByRole("article").filter({ hasText: "MECP/2/P01 north gate" });
  await expect(timelineEvent.getByRole("heading", { name: "stranded / stuck" })).toBeVisible();
  await expect(timelineEvent.getByText("Position / Movement")).toBeVisible();
  await expect(timelineEvent.getByText("Omega999 |")).toBeVisible();

  await page.getByRole("button", { name: "Delete Omega999" }).click();
  await expect(page.getByText("No events yet. Add one locally or wait for a peer snapshot.")).toBeVisible();
});

test("operators can filter MECP events by severity and category", async ({ page }) => {
  const now = Date.now();
  await seedAppStorage(page, {
    events: [
      {
        uid: "evt-safety-road",
        type: "T",
        summary: "MECP/2/T01 C04 #BRAVO 2pax",
        callsign: "Omega999",
        updatedAt: now,
      },
      {
        uid: "evt-mayday-weather",
        type: "W",
        summary: "MECP/0/W01",
        callsign: "Omega999",
        updatedAt: now + 1,
      },
    ],
  });
  await gotoApp(page, "/events");

  await expect(page.getByRole("heading", { name: "road blocked + confirm received" })).toBeVisible();
  await expect(page.getByText("#bravo", { exact: true })).toBeVisible();
  await expect(page.getByText("2 pax")).toBeVisible();
  await expect(page.getByRole("heading", { name: "storm approaching" })).toBeVisible();

  await page.getByRole("button", { name: "Event filter status" }).click();
  await page.getByLabel("Filter by severity").selectOption("Mayday");
  await expect(page.getByRole("heading", { name: "storm approaching" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "road blocked + confirm received" })).toBeHidden();

  await page.getByLabel("Filter by severity").selectOption("All");
  await page.getByLabel("Filter by category").selectOption("T");
  await expect(page.getByRole("heading", { name: "road blocked + confirm received" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "storm approaching" })).toBeHidden();

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByRole("heading", { name: "road blocked + confirm received" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "storm approaching" })).toBeVisible();
});

test("events show the values MECP finds inside a sentence", async ({ page }) => {
  await seedAppStorage(page, {
    events: [{
      uid: "evt-dam",
      type: "T",
      summary: "MECP/1/T19 S07 water rising, 12 PAX leaving @6:30.",
      callsign: "Omega999",
      updatedAt: Date.now(),
    }],
  });
  await gotoApp(page, "/events");

  await expect(page.getByRole("heading", {
    name: "dam damaged / collapsed + need shelter / space for [N]pax",
  })).toBeVisible();
  await expect(page.getByText("12 pax", { exact: true })).toBeVisible();
  await expect(page.getByText("@0630", { exact: true })).toBeVisible();
  await expect(page.getByText("water rising, leaving .", { exact: true })).toBeVisible();
});

test("a Mayday with wrong spacing stays a Mayday, with a warning", async ({ page }) => {
  const updatedAt = Date.now();
  await seedAppStorage(page, {
    events: [
      { uid: "evt-spaces", type: "M", summary: "MECP/0/M01  trapped", callsign: "Omega999", updatedAt },
      { uid: "evt-break", type: "M", summary: "MECP/0/M01 trapped\nhelp", callsign: "Omega999", updatedAt },
      { uid: "evt-routine", type: "L", summary: "MECP/3/L02", callsign: "Omega999", updatedAt },
    ],
  });
  await gotoApp(page, "/events");
  await page.getByRole("button", { name: "Event filter status" }).click();
  await page.getByLabel("Filter by severity").selectOption("Mayday");
  await page.getByLabel("Filter by category").selectOption("M");

  await expect(page.locator("article.mecp-event-red")).toHaveCount(2);
  await expect(page.locator("article.event")).toHaveCount(2);
  // Only the line break: MECP allows repeated spaces before the text.
  await expect(page.locator(".mecp-warning")).toHaveText([/Not valid MECP/]);
});

test("received compact MECP event codes remain parseable when details follow", async ({ page }) => {
  await seedAppStorage(page, {
    events: [{
      uid: "event-h01-bolle",
      type: "Incident",
      summary: "H01 Bolle",
      callsign: "Poco",
      updatedAt: 1_784_564_964_000,
    }],
  });
  await gotoApp(page, "/events");

  const event = page.getByRole("article").filter({ hasText: "H01 Bolle" });
  await expect(event.getByText("SAFETY")).toBeVisible();
  await expect(event.getByText("HAVE / OFFER RESOURCES")).toBeVisible();
  await expect(event.getByRole("heading", { name: "have water available" })).toBeVisible();
  await expect(event.getByText("Bolle", { exact: true })).toBeVisible();
  await expect(event).toContainText("Poco");
});

test("header shows the connected peer count", async ({ page }) => {
  await seedAppStorage(page, {
    savedPeers: [
      {
        destination: "c3d4f7a6e01944ef8e620f5c5a146f1a",
        label: "Relay Alpha",
        savedAt: Date.now(),
      },
    ],
  });
  await gotoApp(page, "/peers");

  const connectedPeerCount = page.getByTestId("connected-peer-count");

  await expect(page.getByRole("heading", { name: "Peers", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Peers 1" }).click();
  const savedPeer = page.locator(".roster-list .roster-row").first();
  await expect(savedPeer).toBeVisible();
  await expect(connectedPeerCount).toHaveText("1/0/0");

  await savedPeer.getByRole("button", { name: "Connect" }).click();
  await expect(connectedPeerCount).toHaveText("1/1/1");

  await savedPeer.getByRole("button", { name: "Disconnect" }).click();
  await expect(connectedPeerCount).toHaveText("1/0/0");
});

test("household status events never show their raw REMCS1 code", async ({ page }) => {
  const source = "e6fcf8f02e290ed46f88a729460dfffc";
  const body = "MECP/2/B04 #HH_6521979f1165965b REMCS1:eyJhIjowLCJiIjpmYWxzZSwiYyI6MCwiaCI6IjY1MjE5NzlmMTE2NTk2NWIiLCJuIjoiRWxpb3BvbGkiLCJwIjowLCJyIjpbXSwicyI6ImFsbF9ob21lIiwidSI6MTc5MjQyMjU5MDA3NCwidiI6MX0";
  await seedAppStorage(page, {
    settings: defaultSettings,
    events: [
      {
        uid: `rem-community-status-v1:${source}`,
        entryUid: `rem-community-status-v1:${source}`,
        missionUid: "rem-community",
        callsign: "Eliopoli",
        summary: body,
        content: body,
        updatedAt: Date.now(),
      },
    ],
  });
  await gotoApp(page, "/events");

  const card = page.locator("article.event", { hasText: "Eliopoli" });
  await expect(card.getByRole("heading", { name: /Household status/ })).toBeVisible();
  await expect(card).not.toContainText("REMCS1");
  await expect(card).not.toContainText("#HH_");
});

test("SOS beacon events read as MECP B01 and B03", async ({ page }) => {
  const now = Date.now();
  await seedAppStorage(page, {
    settings: defaultSettings,
    events: [
      {
        uid: "rem-sos-b01-v1:e6fcf8f02e290ed46f88a729460dfffc:sos-e6fcf8f0-1",
        entryUid: "rem-sos-b01-v1:e6fcf8f02e290ed46f88a729460dfffc:sos-e6fcf8f0-1",
        missionUid: "r3akt-default-mission",
        callsign: "Pixelcorvo",
        summary: "MECP/0/B01 #SOS_e6fcf8f0_1",
        content: "MECP/0/B01 #SOS_e6fcf8f0_1",
        updatedAt: now - 60_000,
      },
      {
        uid: "rem-sos-b03-v1:e6fcf8f02e290ed46f88a729460dfffc:sos-e6fcf8f0-1",
        entryUid: "rem-sos-b03-v1:e6fcf8f02e290ed46f88a729460dfffc:sos-e6fcf8f0-1",
        missionUid: "r3akt-default-mission",
        callsign: "Pixelcorvo",
        summary: "MECP/2/B03 #SOS_e6fcf8f0_1",
        content: "MECP/2/B03 #SOS_e6fcf8f0_1",
        updatedAt: now,
      },
    ],
  });
  await gotoApp(page, "/events");

  await expect(page.getByRole("heading", { name: /automated distress beacon active/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /cancel beacon, I am OK/i })).toBeVisible();
});
