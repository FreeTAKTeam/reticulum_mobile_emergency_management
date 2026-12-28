import { expect, test, type Page } from "@playwright/test";

import { gotoApp, seedAppStorage, stubNativeMecpEncoder } from "./support/app";

const HUD_KEY = "reticulum.mobile.vehicleHud.v1";
const LANDSCAPE = { width: 844, height: 390 };

async function seedHud(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await page.addInitScript(([key, value]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, value);
  }, [HUD_KEY, JSON.stringify({ enabled: true, ...settings })] as const);
}

async function openHud(page: Page): Promise<void> {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: "Vehicle HUD" }).click();
  await expect(page.getByTestId("vehicle-hud")).toBeVisible();
}

test.use({ viewport: LANDSCAPE });

test("the HUD is a built-in plugin that is off until activated", async ({ page }) => {
  await seedAppStorage(page);
  await gotoApp(page, "/hud");
  await expect(page).toHaveURL(/\/settings\/plugins\/vehicle-hud$/);
  await expect(page.getByTestId("vehicle-hud")).toHaveCount(0);

  await page.getByRole("button", { name: "Activate" }).click();
  await page.getByLabel("Mirror for the windshield").check();
  await page.getByLabel(/Brightness \(/).fill("500");
  await expect(page.getByText("Enter a number within the range shown.")).toBeVisible();
  await page.getByLabel(/Brightness \(/).fill("70");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("Mirror for the windshield")).toBeChecked();
  await expect(page.getByLabel(/Brightness \(/)).toHaveValue("70");
  await openHud(page);
  await expect(page.getByTestId("hud-stage")).toHaveClass(/mirrored/);
});

test("live HUD shows stored events and chat, own items excluded, and gives the app back on exit", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 46.95, longitude: 7.44, accuracy: 5 });
  const now = Date.now();
  const chat = (id: string, direction: "Inbound" | "Outbound", bodyUtf8: string, ageMs: number) => ({
    messageIdHex: id, conversationId: "c1", direction, destinationHex: "a".repeat(32), sourceHex: "b".repeat(32),
    bodyUtf8, trafficClass: "Interactive", method: "Direct", state: "Delivered", transportState: "Delivered",
    applicationAckState: "NotRequested", receivedAtMs: now - ageMs, updatedAtMs: now - ageMs,
  });
  await seedAppStorage(page, {
    events: [{ uid: "in", callsign: "Bravo", content: "MECP/2/P01 near the river", updatedAt: now - 60_000 }],
    inboxMessages: [chat("m1", "Inbound", "Fuel is at the depot", 50_000), chat("m2", "Outbound", "my own reply", 1_000)],
  });
  await seedHud(page);
  await stubNativeMecpEncoder(page);
  // An event of the operator's own, newer than Bravo's.
  await gotoApp(page, "/events");
  await page.getByRole("button", { name: "Add event", exact: true }).first().click();
  await page.getByLabel("Optional details").fill("mine");
  await page.locator("form").getByRole("button", { name: "Add event" }).click();
  await expect(page.locator(".event")).toHaveCount(2);
  await openHud(page);

  const event = page.getByRole("article", { name: "Latest event" });
  await expect(event).toContainText("Bravo");
  await expect(event).not.toContainText("mine");
  await expect(event.getByRole("button")).toHaveCount(0);
  const message = page.getByRole("article", { name: "Latest chat message" });
  await expect(message).toContainText("Fuel is at the depot");
  await expect(message).not.toContainText("my own reply");
  // The browser has no course, speed or compass: the HUD must say so rather than guess.
  await expect(page.getByTestId("hud-heading")).toHaveText("---");
  await expect(page.getByTestId("hud-speed")).toHaveText("--");
  await expect(page.locator("#app")).toHaveAttribute("inert", "");

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/events$/);
  await expect(page.getByTestId("vehicle-hud")).toHaveCount(0);
  await expect(page.locator("#app")).not.toHaveAttribute("inert", "");
});

test("denied location is reported on the HUD", async ({ page }) => {
  await seedAppStorage(page);
  await seedHud(page);
  await page.addInitScript(() => {
    navigator.geolocation.watchPosition = (_success, failure) => {
      failure?.({ code: 1, PERMISSION_DENIED: 1, message: "denied" } as GeolocationPositionError);
      return 1;
    };
  });
  await gotoApp(page, "/hud");
  await expect(page.getByTestId("hud-status")).toHaveText("Location permission denied.");
});

test.describe("demonstration", () => {
  async function openDemo(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
    await page.clock.install();
    await seedAppStorage(page);
    await seedHud(page, { cardSeconds: 20, ...settings });
    await gotoApp(page, "/hud?demo=1");
    await expect(page.getByTestId("vehicle-hud")).toBeVisible();
  }

  test("drives past markers, survives GPS loss and never touches REM's data", async ({ page }) => {
    await openDemo(page);
    const before = await page.evaluate(() => JSON.stringify({ ...localStorage }));
    const markers = page.getByRole("list", { name: "Markers ahead" });

    await page.clock.runFor(16_000);
    await expect(page.getByTestId("hud-speed")).toHaveText("60");
    await expect(page.getByTestId("hud-heading-source")).toHaveText("GPS");
    await expect(markers).toContainText("Bridge");
    await expect(markers.getByText(/^~/).first()).toBeVisible();
    await expect(page.getByTestId("hud-status")).toContainText("straight-line");
    await expect(page.getByRole("article", { name: "Latest chat message" })).toContainText("Charlie");
    await expect(page.getByRole("article", { name: "Latest event" })).toContainText("Bravo");

    await page.clock.runFor(20_000);
    await expect(page.getByRole("article", { name: "Latest event" })).toContainText("Mayday");
    await expect(page.getByRole("article", { name: "Latest chat message" })).toHaveCount(0);

    await page.clock.runFor(17_000);
    await expect(page.getByTestId("hud-status")).toHaveText("GPS signal lost");
    await expect(page.getByTestId("hud-speed")).toHaveText("--");
    await expect(markers).not.toContainText("Bridge");
    await expect(markers.getByText(/^~/)).toHaveCount(0);

    await page.clock.runFor(8_000);
    await expect(page.getByTestId("hud-speed")).toHaveText("60");
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).toBe(before);
  });

  test("mirroring flips the picture top to bottom only, and labels never overlap", async ({ page }) => {
    await openDemo(page);
    await page.clock.runFor(16_000);
    const compass = page.locator(".hud-compass");
    const speed = page.getByTestId("hud-speed");
    expect((await compass.boundingBox())!.y).toBeLessThan((await speed.boundingBox())!.y);
    const boxes = await page.locator(".hud-marker").evaluateAll((items) => items.map((item) => {
      const { left, right, top, bottom } = item.getBoundingClientRect();
      return { left, right, top, bottom };
    }));
    expect(boxes.length).toBeGreaterThan(1);
    boxes.forEach((a, index) => boxes.slice(index + 1).forEach((b) => {
      const apart = a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
      expect(apart, JSON.stringify([a, b])).toBe(true);
    }));

    await page.getByTestId("vehicle-hud").click({ position: { x: 5, y: 200 } });
    await page.getByRole("button", { name: "Mirror on" }).click();
    await expect(page.getByTestId("hud-stage")).toHaveCSS("transform", "matrix(1, 0, 0, -1, 0, 0)");
    expect((await compass.boundingBox())!.y).toBeGreaterThan((await speed.boundingBox())!.y);
    await expect(page.locator(".vehicle-hud")).toHaveCSS("background-color", "rgb(0, 0, 0)");
    // Browsers report no light level, so switch the daylight look on by hand.
    await page.getByTestId("hud-stage").evaluate((stage) => stage.classList.add("daylight"));
    await expect(page.locator(".hud-speed strong")).toHaveCSS("color", "rgb(255, 255, 255)");
    // The tapped button keeps focus; the overlay must still clear the glass.
    await page.clock.runFor(6_000);
    await expect(page.locator(".hud-controls")).toHaveCSS("opacity", "0");
  });

  test("message text can be hidden", async ({ page }) => {
    await openDemo(page, { hideMessageContent: true });
    await page.clock.runFor(8_000);
    const chat = page.getByRole("article", { name: "Latest chat message" });
    await expect(chat).toContainText("New message");
    await expect(chat).not.toContainText("assembly");
  });
});
