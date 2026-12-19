import { expect, test } from "@playwright/test";

import { gotoApp, seedAppStorage } from "./support/app";

test("operators can create a checklist and open its task detail", async ({ page }) => {
  await seedAppStorage(page);
  await gotoApp(page, "/checklists");

  await page.getByRole("button", { name: "Create checklist" }).click();
  await page.getByLabel("Checklist title").fill("Field readiness");
  await page.getByLabel("Checklist subtitle").fill("Metadata survives replication");
  await page.getByLabel("Checklist template").selectOption({ index: 1 });
  await page.locator(".create-submit").click();

  const openChecklist = page.getByRole("button", { name: "Open Field readiness" }).first();
  await expect(openChecklist).toBeVisible();
  await expect(openChecklist).toContainText("Metadata survives replication");
  await openChecklist.click();

  await expect(page).toHaveURL(/\/checklists\/chk-/);
  await expect(page.getByRole("heading", { name: "Field readiness" })).toBeVisible();
  await expect(page.locator(".task-card")).not.toHaveCount(0);
});

test("ticking a checklist task asks first and can be undone", async ({ page }) => {
  await seedAppStorage(page);
  await gotoApp(page, "/checklists");

  await page.getByRole("button", { name: "Create checklist" }).click();
  await page.getByLabel("Checklist title").fill("Tick safety");
  await page.getByLabel("Checklist template").selectOption({ index: 1 });
  await page.locator(".create-submit").click();
  await page.getByRole("button", { name: "Open Tick safety" }).first().click();

  const toggle = page.locator(".task-toggle").first();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  page.once("dialog", (dialog) => dialog.dismiss());
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  page.once("dialog", (dialog) => dialog.accept());
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");

  page.once("dialog", (dialog) => dialog.accept());
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});

test("operators can clone, edit and delete a checklist template", async ({ page }) => {
  await seedAppStorage(page);
  await gotoApp(page, "/checklists/tmpl-web-autonomous-emergency");

  // Built-in templates are read-only: the native rule is shown, not hidden.
  await page.getByRole("button", { name: "Edit template" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("read-only");
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Clone" }).click();
  await page.getByLabel("Name of the copy").fill("Team readiness");
  await page.getByRole("button", { name: "Create copy" }).click();
  await expect(page).toHaveURL(/\/checklists\/tmpl-\d+/);
  await expect(page.getByRole("heading", { name: "Team readiness", exact: true })).toBeVisible();
  await expect(page.locator(".task-card")).not.toHaveCount(0);

  await page.getByRole("button", { name: "Edit template" }).click();
  await page.getByLabel("Template name").fill("Team readiness v2");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Team readiness v2", exact: true })).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/checklists$/);
});
