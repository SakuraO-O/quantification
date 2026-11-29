import { assert, assertEquals } from "jsr:@std/assert@1";
let handler: (request: Request) => Promise<Response>;
const originalServe = Deno.serve;
Deno.env.set("SUPABASE_URL", "https://portfolio-test.invalid");
Deno.env.set(
  "SUPABASE_PUBLISHABLE_KEYS",
  JSON.stringify({ default: "sb_publishable_test" }),
);
Deno.env.set(
  "SUPABASE_SECRET_KEYS",
  JSON.stringify({ default: "sb_secret_test" }),
);
Deno.serve = ((callback: typeof handler) => {
  handler = callback;
  return {} as Deno.HttpServer;
}) as typeof Deno.serve;
let calls: { path: string; body: Record<string, unknown> }[] = [],
  failure = false,
  authFailure = false;
const allocation = {
  status: "partial",
  rows: [],
  target_data_date: "2026-11-29",
  actual_data_date: null,
};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== "https://portfolio-test.invalid") {
    throw new Error("Unexpected external request");
  }
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  calls.push({ path: url.pathname, body });
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  if (url.pathname === "/auth/v1/user") {
    return authFailure
      ? json({ message: "invalid token" }, 401)
      : json({ id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", app_metadata: {} });
  }
  if (url.pathname === "/rest/v1/rpc/save_portfolio_allocation_and_compute") {
    return failure
      ? json({ message: "compute unavailable", code: "XX000" }, 500)
      : json({
        version: 1,
        allocation,
        allocation_type: body.p_allocation_type,
        data_date: body.p_data_date,
      });
  }
  throw new Error(`Unexpected request ${url.pathname}`);
}) as typeof fetch;
await import("./index.ts");
Deno.serve = originalServe;
const categories = ["海外", "红利", "成长", "债券", "大宗商品", "现金"];
const payload = (values = [20, 20, 20, 25, 10, 5], type = "target_ratio") => ({
  allocation_type: type,
  data_date: "2026-11-29",
  values: categories.map((category, i) => ({ category, value: values[i] })),
});
async function call(body: unknown, auth = true) {
  calls = [];
  return await handler(
    new Request(
      "https://portfolio-test.invalid/functions/v1/portfolio-config",
      {
        method: "POST",
        headers: {
          ...(auth ? { Authorization: "Bearer test" } : {}),
          "Content-Type": "application/json",
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    ),
  );
}
Deno.test("single logged-in user saves through one atomic RPC with server-derived identity", async () => {
  failure = false;
  const result = await call({ ...payload(), created_by: "attacker" });
  assertEquals(result.status, 200);
  assertEquals((await result.json()).allocation, allocation);
  const rpc = calls.filter((c) => c.path.includes("/rpc/"));
  assertEquals(rpc.length, 1);
  assertEquals(
    rpc[0].path,
    "/rest/v1/rpc/save_portfolio_allocation_and_compute",
  );
  assertEquals(
    rpc[0].body.p_created_by,
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  );
});
Deno.test("invalid JSON, dates, types, categories and precision fail before any write", async () => {
  const nullValue = payload();
  (nullValue.values[0] as { value: unknown }).value = null;
  const badDate = payload();
  badDate.data_date = "2026-02-30";
  const duplicate = payload();
  duplicate.values[5] = duplicate.values[0];
  const numericString = payload();
  (numericString.values[0] as { value: unknown }).value = "20";
  for (
    const body of [
      "{",
      null,
      badDate,
      duplicate,
      nullValue,
      numericString,
      payload([20.01, 19.99, 20, 25, 10, 5]),
      payload([-1, 21, 20, 25, 10, 25]),
      payload([1.001, 1, 1, 1, 1, 1], "actual_amount"),
      payload([0, 0, 0, 0, 0, 0], "actual_amount"),
      payload([19, 20, 20, 25, 10, 5]),
    ]
  ) {
    const response = await call(body);
    assertEquals(response.status, 400);
    await response.body?.cancel();
    assert(!calls.some((c) => c.path.includes("/rpc/")));
  }
});
Deno.test("missing or invalid login never reaches configuration RPC", async () => {
  let response = await call(payload(), false);
  assertEquals(response.status, 401);
  await response.body?.cancel();
  assertEquals(calls.length, 0);
  authFailure = true;
  response = await call(payload());
  assertEquals(response.status, 401);
  await response.body?.cancel();
  assert(!calls.some((c) => c.path.includes("/rpc/")));
  authFailure = false;
});
Deno.test("failed atomic RPC reports failure without a second independent compute call", async () => {
  failure = true;
  const response = await call(payload([1, 2, 3, 4, 5, 6], "actual_amount"));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).error, "allocation_save_failed");
  assertEquals(calls.filter((c) => c.path.includes("/rpc/")).length, 1);
  failure = false;
});
