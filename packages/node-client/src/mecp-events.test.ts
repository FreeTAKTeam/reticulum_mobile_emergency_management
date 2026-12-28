import { beforeEach, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({ addListener: vi.fn(), encodeMecp: vi.fn(), getEvents: vi.fn() }));
vi.mock("./capacitor-plugin", () => ({ ReticulumNodePluginInstance: plugin }));

import { CapacitorReticulumNodeClient } from "./capacitor-client";
import decodedByRust from "./fixtures/mecp-events.json";
import { eventProjectionRecordToPlugin } from "./projection-converters";
import { WebReticulumNodeClient } from "./web-client";

const DRAFT = { severity: 2, code: "P01", details: "north gate" } as const;

beforeEach(() => {
  vi.clearAllMocks();
  plugin.addListener.mockResolvedValue({ remove: vi.fn() });
});

it("gets the text of an MECP event from the runtime, or the reason it cannot be sent", async () => {
  const client = new CapacitorReticulumNodeClient("auto");
  plugin.encodeMecp.mockResolvedValueOnce({ content: "MECP/2/P01 north gate" });
  await expect(client.encodeMecp(DRAFT)).resolves.toBe("MECP/2/P01 north gate");
  expect(plugin.encodeMecp).toHaveBeenCalledWith(DRAFT);

  plugin.encodeMecp.mockRejectedValueOnce(new Error("the message is 214 bytes"));
  await expect(client.encodeMecp(DRAFT)).rejects.toThrow("214 bytes");
  await expect(new WebReticulumNodeClient().encodeMecp(DRAFT)).rejects.toThrow("Android app");
});

it("reads the decoded message of an event and never sends it back", async () => {
  const mecp = decodedByRust["MECP/2/P01"];
  plugin.getEvents.mockResolvedValue({ items: [
    { args: { entry_uid: "a", content: "MECP/2/P01" }, mecp },
    { args: { entry_uid: "b", content: "Note" }, mecp: null },
  ] });
  const [event, note] = await new CapacitorReticulumNodeClient("auto").getEvents();
  expect(event.mecp).toEqual(mecp);
  expect(note).not.toHaveProperty("mecp");
  expect(eventProjectionRecordToPlugin(event)).not.toHaveProperty("mecp");
});
