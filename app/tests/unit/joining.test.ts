import { beforeEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  liveViews: vi.fn<() => Promise<object[]>>(),
  liveJoin: vi.fn<() => Promise<void>>(),
}));
vi.mock("../../src/host/bridge", async (original) => {
  const real = await original<typeof import("../../src/host/bridge")>();
  const more = {
    liveNetwork: async () => ({ state: "running" }),
    liveFolder: async () => "/joined/shop",
    liveViews: host.liveViews,
    liveJoin: host.liveJoin,
  };
  return { ...real, host: { ...real.host, ...more } };
});

const { joinServer, refreshLive, useLive } = await import("../../src/live/store");
const { useNotifications } = await import("../../src/stores/notifications");

const server = { project: "p1", name: "shop", host: "Ana", address: "127.0.0.1:1" };

beforeEach(() => useLive.setState({ joining: [], projects: {} }));

it("does not take a list from before the request for a no", async () => {
  // The list is on its way while the user clicks, and does not have the project yet.
  let give: (views: object[]) => void = () => undefined;
  host.liveViews.mockReturnValueOnce(new Promise((resolve) => (give = resolve)));
  let sent: () => void = () => undefined;
  host.liveJoin.mockReturnValueOnce(new Promise<void>((resolve) => (sent = resolve)));
  const reading = refreshLive();
  const joining = joinServer(server as never);
  await vi.waitFor(() => expect(host.liveJoin).toHaveBeenCalled());
  give([]);
  await reading;
  expect(useLive.getState().joining.map(({ id }) => id)).toEqual(["p1"]);

  // Once it was asked, a list without the project means no.
  host.liveViews.mockResolvedValue([]);
  sent();
  await joining;
  expect(useLive.getState().joining).toEqual([]);
  const said = useNotifications.getState().items.map(({ message }) => message);
  expect(said).toEqual(["Ana did not let you into shop."]);
});
