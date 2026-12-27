import { expect, test, type Page } from "@playwright/test";
import { defaultSettings, gotoApp, seedAppStorage } from "./support/app";

interface HubSetup {
  network?: boolean;
  /** The hub's refusal of a request to watch. Without it, a video server in the page answers. */
  refusal?: string;
}

/** Opens the Videos tab of the Library with a hub that lists two videos, one of them long unconfirmed. */
async function openVideos(page: Page, setup: HubSetup = {}): Promise<void> {
  await seedAppStorage(page, { settings: defaultSettings });
  await gotoApp(page, "/library");
  await page.getByRole("navigation", { name: "Library source" }).getByRole("button", { name: "Videos" }).click();
  await page.getByRole("heading", { name: "Live videos" }).waitFor();
  await page.evaluate(async ({ network = true, refusal }) => {
    const node = (await import("/src/stores/nodeStore.ts")).useNodeStore();
    const videos = (await import("/src/stores/videosStore.ts")).useVideosStore();
    const client = await node.pluginMapSessionClient();
    const now = Date.now();
    const video = (streamId: string, name: string, confirmed: boolean) => ({
      streamId, name, confirmed, startedAtMs: now - 3_600_000, confirmedAtMs: now - (confirmed ? 0 : 2_400_000),
    });
    const listing = {
      hub: true, network, items: [video("01", "Drone 1", true), video("02", "Binox 1", false)],
      request: { state: "answered", askedAtMs: now },
    };
    const changed = (): void => client.emitter.emit("projectionInvalidated", {
      scope: "Videos", reason: "video", revision: 1, updatedAtMs: Date.now(),
    });
    let answer: string | undefined;
    client.listVideos = async () => ({ ...listing, items: [...listing.items] });
    client.refreshVideos = async () => changed();
    client.requestVideoPlay = async (_streamId: string, offer: string) => {
      if (refusal) return "play-1";
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const context = canvas.getContext("2d")!;
      window.setInterval(() => {
        context.fillStyle = `hsl(${Date.now() % 360} 80% 50%)`;
        context.fillRect(0, 0, 320, 180);
      }, 50);
      const server = new RTCPeerConnection();
      canvas.captureStream(20).getTracks().forEach((track) => server.addTrack(track));
      await server.setRemoteDescription({ type: "offer", sdp: offer });
      await server.setLocalDescription(await server.createAnswer());
      void new Promise<void>((resolve) => {
        if (server.iceGatheringState === "complete") resolve();
        server.onicegatheringstatechange = () => { if (server.iceGatheringState === "complete") resolve(); };
      }).then(() => {
        answer = server.localDescription?.sdp;
        changed();
      });
      return "play-1";
    };
    client.takeVideoPlay = async () => {
      if (refusal) return { state: "refused", reason: refusal };
      return answer ? { state: "answered", answer } : { state: "waiting" };
    };
    Object.assign(window, { endVideo: (streamId: string) => {
      listing.items = listing.items.filter((item) => item.streamId !== streamId);
      changed();
    } });
    videos.init();
    node.status = { ...node.status, running: true };
    await videos.askHub();
  }, setup);
}

test("a listed video plays, fills the screen and goes when the hub says that it ended", async ({ page, context }) => {
  await context.grantPermissions(["camera"]);
  await openVideos(page);
  await expect(page.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByText(/^Live since/)).toBeVisible();
  await expect(page.getByText(/^Not confirmed since/)).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);

  await page.getByRole("button", { name: "Watch Drone 1" }).click();
  const player = page.getByRole("region", { name: "Video Drone 1" });
  await expect(player.getByText("Live", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => page.locator("video").evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0);

  await player.getByRole("button", { name: "Maximize" }).click();
  const viewport = page.viewportSize()!;
  await expect.poll(() => player.boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
  // Nothing of the app may lie over the picture.
  const top = await page.evaluate(({ width, height }) => [[width / 2, 8], [width / 2, height - 8]]
    .every(([x, y]) => document.elementFromPoint(x, y)?.closest(".player")), viewport);
  expect(top).toBe(true);
  await page.keyboard.press("Escape");
  await expect(player.getByRole("button", { name: "Maximize" })).toBeVisible();

  await page.evaluate(() => (window as unknown as { endVideo(id: string): void }).endVideo("01"));
  await expect(page.getByText("Drone 1 has ended.")).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);
  await expect(page.getByRole("listitem")).toHaveCount(1);
});

test("over a radio alone REM lists videos but offers none to watch", async ({ page }) => {
  await openVideos(page, { network: false });
  await expect(page.getByText("Needs a network connection to the video server.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Watch Drone 1" })).toBeDisabled();
});

test("a refusal of the hub is told in words and can be tried again", async ({ page }) => {
  await openVideos(page, { refusal: "busy" });
  await page.getByRole("button", { name: "Watch Drone 1" }).click();
  await expect(page.getByText("The hub is busy. Try again in a moment.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await page.getByRole("button", { name: "Stop watching" }).click();
  await expect(page.locator("video")).toHaveCount(0);
});

test("the old address opens the Videos tab, and another tab leaves it", async ({ page }) => {
  await seedAppStorage(page, { settings: defaultSettings });
  await gotoApp(page, "/videos");
  await expect(page).toHaveURL(/\/library\/videos$/);
  await expect(page.getByRole("heading", { name: "Live videos" })).toBeVisible();
  await page.getByRole("button", { name: "On Device" }).click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByRole("heading", { name: "Live videos" })).toHaveCount(0);
  await expect(page.getByLabel("Search the library")).toBeVisible();
});

test("only a running plugin that may send video can be opened, and it is told why it does not open", async ({ page }) => {
  await openVideos(page);
  await expect(page.getByText("A plugin sends the video, for example Phone Camera.")).toBeVisible();
  await page.evaluate(async () => {
    const node = (await import("/src/stores/nodeStore.ts")).useNodeStore();
    const client = await node.pluginMapSessionClient();
    const plugin = (pluginId: string, displayName: string, videoPublish: boolean, state = "Running") => ({
      pluginId, displayName, state, version: "1.0.0", apiMajor: 1, apiMinor: 6, trusted: true, enabled: true,
      packageName: pluginId, serviceClassName: "Service", publisherFingerprint: "ab", publisherHistory: [],
      androidPermissions: [], messages: [], updatedAtMs: 1,
      declaredCapabilities: { videoPublish }, grantedCapabilities: { videoPublish },
    });
    node.plugins = [
      plugin("org.example.camera", "Phone Camera", true),
      plugin("org.example.binox", "Binox", true, "Stopped"),
      plugin("org.example.heart", "Heart Rate", false),
    ];
    client.openVideoPlugin = async (pluginId: string) => { throw new Error(`${pluginId} has no video screen.`); };
  });
  const senders = page.getByRole("list", { name: "Plugins that send video" });
  await expect(senders.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Open Binox" })).toBeDisabled();
  await page.getByRole("button", { name: "Open Phone Camera" }).click();
  await expect(page.getByRole("alert")).toHaveText("org.example.camera has no video screen.");
});
