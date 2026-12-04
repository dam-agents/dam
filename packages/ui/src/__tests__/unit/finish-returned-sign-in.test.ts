// @vitest-environment happy-dom
// TEST_OVERVIEW: a sign-in that comes back with a one-time ticket is finished by the page that received it, once. The ticket leaves the link before the request goes out, so a view that mounts again cannot send it a second time; what the link carries afterwards is the finished Connection, or the reason it did not finish, which is what the pages that follow read.
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  toasts: [] as { kind: string; message: string }[],
  finishOAuth: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  emitToast: (t: { kind: string; message: string }) => fake.toasts.push(t),
}));
vi.mock("../../api.js", () => ({
  api: { connections: { finishOAuth: { mutate: fake.finishOAuth } } },
}));
vi.mock("../../query-client.js", () => ({
  queryClient: { invalidateQueries: fake.invalidate },
}));
vi.mock("../../trpc.js", () => ({
  trpc: { connections: { list: { queryKey: () => ["connections"] } } },
}));

const { finishReturnedSignIn } =
  await import("../../modules/connections/lib/finish-returned-sign-in.js");

function arrive(search: string): void {
  window.history.replaceState({}, "", `/settings/connections${search}`);
}

beforeEach(() => {
  fake.toasts.length = 0;
  fake.finishOAuth.mockReset();
  fake.invalidate.mockReset();
  vi.resetModules();
});

describe("finishing a sign-in that came back", () => {
  // TEST_SCENARIO: two views of the returning page ask at once, as a remount or a second consumer does. The one-time ticket is sent once, and the link afterwards carries the finished Connection and no ticket.
  it("sends the ticket once and leaves the finished link", async () => {
    arrive("?oauth=success&ticket=t-1&connection=conn-1");
    fake.finishOAuth.mockResolvedValue({ connectionId: "conn-1" });

    const [first, second] = await Promise.all([
      finishReturnedSignIn(),
      finishReturnedSignIn(),
    ]);

    expect(fake.finishOAuth).toHaveBeenCalledTimes(1);
    expect(fake.finishOAuth).toHaveBeenCalledWith({ ticket: "t-1" });
    expect([first, second]).toEqual(["conn-1", "conn-1"]);
    expect(window.location.search).toBe("?oauth=success&connection=conn-1");
  });

  // TEST_SCENARIO: the ticket is gone from the link from the moment the request leaves, so a page that mounts in between reads a link without it and sends nothing.
  it("takes the ticket out of the link before the request goes out", async () => {
    arrive("?oauth=success&ticket=t-2");
    let linkWhilePending = "";
    fake.finishOAuth.mockImplementation(async () => {
      linkWhilePending = window.location.search;
      return { connectionId: "conn-2" };
    });

    await finishReturnedSignIn();

    expect(linkWhilePending).not.toContain("ticket");
    expect(window.location.search).toBe("?oauth=success&connection=conn-2");
  });

  // TEST_SCENARIO: the finish is refused. The link then says why, and no Connection is reported.
  it("leaves the reason in the link when the finish is refused", async () => {
    arrive("?oauth=success&ticket=t-3");
    fake.finishOAuth.mockRejectedValue(new Error("This sign-in has expired."));

    const finished = await finishReturnedSignIn();

    expect(finished).toBeNull();
    expect(window.location.search).toContain("oauth=error");
    expect(window.location.search).not.toContain("ticket");
    expect(fake.toasts).toEqual([
      { kind: "error", message: "This sign-in has expired." },
    ]);
  });

  // TEST_SCENARIO: an ordinary return with no ticket asks nothing.
  it("asks nothing when the link carries no ticket", async () => {
    arrive("?oauth=success&connection=conn-1");
    expect(await finishReturnedSignIn()).toBeNull();
    expect(fake.finishOAuth).not.toHaveBeenCalled();
  });
});
