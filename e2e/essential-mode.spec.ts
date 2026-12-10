import { expect, test } from "@playwright/test";

import { DEFAULT_TCP_COMMUNITY_ENDPOINT } from "../apps/mobile/src/utils/tcpCommunityServers";
import { defaultSettings, gotoApp, seedAppStorage } from "./support/app";

test("first-run setup in Essential mode lands on chat with the fixed network", async ({ page }) => {
  await seedAppStorage(page, {
    setupWizardCompleted: false,
    settings: {
      ...defaultSettings,
      tcpClients: ["mesh.example.org:5151"],
      rnode: { ...defaultSettings.rnode, enabled: true },
    },
  });
  await gotoApp(page, "/setup");

  await expect(page.getByTestId("setup-mode-essential")).toBeChecked();
  await page.getByRole("button", { name: "Start setup" }).click();
  await expect(page.getByText("Step 2 of 4")).toBeVisible();
  await page.getByLabel("Call sign").fill("Atlas-9");
  await expect(page.getByLabel("Household name")).toHaveCount(0);
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByRole("heading", { name: "SOS" })).toBeVisible();
  await expect(page.getByLabel("Enable SOS")).toBeChecked();
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByText("R3AKT Server · TCP only")).toBeVisible();
  await page.getByTestId("setup-finish").click();
  await expect(page).toHaveURL(/\/inbox$/);

  const stored = await page.evaluate(() => JSON.parse(window.localStorage.getItem("reticulum.mobile.settings.v1") ?? "{}"));
  expect(stored.tcpClients).toEqual([DEFAULT_TCP_COMMUNITY_ENDPOINT]);
  expect(stored.rnode.enabled).toBe(false);
  expect(stored.hub.mode).toBe("Autonomous");
  expect(stored.telemetry.enabled).toBe(false);
  expect(stored.teams.localTeamsInitialized).toBe(true);
  const sos = await page.evaluate(async () => {
    const mod = await import("/src/stores/sosStore.ts");
    const { enabled, floatingButton } = mod.useSosStore().settings;
    return { enabled, floatingButton };
  });
  expect(sos).toEqual({ enabled: true, floatingButton: true });
});

test("Essential mode shows only chat, peers and a short settings list", async ({ page }) => {
  await seedAppStorage(page, { settings: defaultSettings, appMode: "essential" });

  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByTestId("essential-no-peers")).toBeVisible();
  await page.goto("/settings/teams");
  await expect(page).toHaveURL(/\/inbox$/);

  const tabs = page.getByRole("navigation", { name: "Primary navigation" });
  await expect(tabs.getByRole("link")).toHaveText(["Chat", "Peers"]);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "More tools" }).getByRole("link")).toHaveCount(3);
  await page.getByRole("complementary", { name: "More tools" }).getByRole("link", { name: "Settings" }).click();

  await expect(page.getByRole("link", { name: /Identity/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /SOS/ })).toBeVisible();
  for (const hidden of [/Teams/, /Network interfaces/, /Routing/, /Location sharing/, /Plugins/]) {
    await expect(page.getByRole("link", { name: hidden })).toHaveCount(0);
  }

  await page.goto("/peers");
  await expect(page.getByRole("button", { name: /Discovered/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Hub/ })).toHaveCount(0);
  await expect(page.getByLabel("Active team")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage teams" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Announce/ })).toBeVisible();
});
