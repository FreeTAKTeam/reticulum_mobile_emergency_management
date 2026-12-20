import { expect, test } from "@playwright/test";
import { defaultSettings, gotoApp, seedAppStorage } from "./support/app";

test("Library shares files and images by peer name while sending the selected destination", async ({ page }) => {
  await seedAppStorage(page, { settings: defaultSettings });
  await gotoApp(page, "/library");
  await page.getByRole("searchbox").waitFor();
  const destination = "a".repeat(32);
  await page.evaluate(async (destination) => {
    const node = (await import("/src/stores/nodeStore.ts")).useNodeStore();
    const library = (await import("/src/stores/libraryStore.ts")).useLibraryStore();
    const saved = "b".repeat(32);
    node.savedByDestination[saved] = { destination: saved, savedAt: Date.now(), displayName: "Base" };
    const client = await node.pluginMapSessionClient();
    client.listPeers = async () => [{
      destinationHex: destination, displayName: "Mobile", activeLink: true,
      saved: false, stale: false, lastSeenAtMs: Date.now(), state: "Connected",
    }];
    library.items = ["file", "image"].map((kind) => ({
      item_id: kind, name: kind, kind, source: "local", availability: "local", mission_uids: [], size: 12,
    }));
    library.share = async (item, target) => {
      document.body.dataset.sent = JSON.stringify([item, target]);
    };
  }, destination);
  for (const kind of ["file", "image"]) {
    const row = page.locator("article").filter({ has: page.getByText(kind, { exact: true }) });
    await row.getByRole("button", { name: "Share", exact: true }).click();
    const picker = row.getByLabel("Share with");
    await expect(picker.locator("option")).toHaveText(["Choose a peer", "Mobile", "Base"]);
    await expect(row.getByRole("button", { name: "Send" })).toBeDisabled();
    await picker.selectOption({ label: "Mobile" });
    await row.getByRole("button", { name: "Send" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-sent", JSON.stringify([kind, destination]));
  }
});

test("Shared With Me stays live across client replacement and late list responses", async ({ page }) => {
  await seedAppStorage(page, { settings: defaultSettings });
  await gotoApp(page, "/library");
  await page.getByRole("button", { name: "Shared With Me" }).click();
  await page.evaluate(async () => {
    const node = (await import("/src/stores/nodeStore.ts")).useNodeStore();
    const library = (await import("/src/stores/libraryStore.ts")).useLibraryStore();
    await node.reinitializeClient();
    const client = await node.pluginMapSessionClient();
    const empty = { items: [], missions: [], page: 1, perPage: 20, total: 0, hasNext: false };
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>((resolve) => { started = resolve; });
    let first = true;
    client.listLibraryItems = async (query) => {
      if (query.source !== "peer") throw new Error("Expected the peer catalog");
      if (first) {
        first = false;
        started();
        await new Promise<void>((resolve) => { release = resolve; });
        return empty;
      }
      return {
        ...empty, total: 1, items: [{
          item_id: "offer:1", name: "Shared by Base", kind: "file", source: "peer",
          availability: "remote", size: 0, mission_uids: [], created_ts_ms: 1, updated_ts_ms: 1,
        }],
      };
    };
    const earlier = library.refresh();
    await pending;
    client.emitter.emit("projectionInvalidated", {
      scope: "Library", key: "offer:1", reason: "library-share", revision: 2, updatedAtMs: 2,
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    release();
    await earlier;
  });
  await expect(page.getByText("Shared by Base")).toBeVisible();
  await expect(page.getByRole("button", { name: "Download" })).toBeEnabled();
});
