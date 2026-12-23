import { expect, it, vi } from "vitest";
import { createApiClient } from "../src/api";
it("recovers missing catalog data with a GET rather than repeating a mutation", async () => {
  const fetcher = vi.fn<typeof fetch>(async (path, init) => {
    if (String(path) === "/api/bootstrap")
      return Response.json({ csrf: "fictional", noticeCursor: 0 });
    if (init?.method === "POST")
      return Response.json({ catalogRef: "unknown", tasks: [] });
    return Response.json({
      catalogRef: "restored",
      courses: [{ code: "C1" }],
      sections: {},
      tasks: [],
    });
  });
  const client = createApiClient(fetcher),
    value = await client.request<any>("/desktop/start-many", {
      ids: ["fixture"],
      confirm: true,
    });
  expect(value.courses).toHaveLength(1);
  expect(
    fetcher.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toHaveLength(1);
  expect(
    fetcher.mock.calls.some(
      ([path, init]) => path === "/api/state" && init?.method === "GET",
    ),
  ).toBe(true);
});
