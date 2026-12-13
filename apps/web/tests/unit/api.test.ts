import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({
  supabase: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "user-token" } } }) } }),
}));

import { api, ApiError, qs } from "@/lib/api";

afterEach(() => vi.unstubAllGlobals());

function respond(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("api client", () => {
  it("sends the user's token, never a service key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await api("/me");
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer user-token");
  });

  it("turns a server error into a readable message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(403, { detail: "Only preparers on this engagement can raise review items" })));
    await expect(api("/reviews", { body: {} })).rejects.toMatchObject({ status: 403, message: "Only preparers on this engagement can raise review items" });
  });

  it("flattens validation errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(422, { detail: [{ loc: ["body", "label"], msg: "Field required" }] })));
    const err = (await api("/periods", { body: {} }).catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("label: Field required");
  });

  it("builds query strings without empty values", () => {
    expect(qs({ a: "1", b: "", c: undefined, d: null, e: 0 })).toBe("?a=1&e=0");
    expect(qs({})).toBe("");
  });
});
