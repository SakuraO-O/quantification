// Single-user configuration writes. SQL owns validation, calculations and commit.
import { authorizedClients, corsHeaders } from "../_shared/supabase.ts";

const categories = ["海外", "红利", "成长", "债券", "大宗商品", "现金"];
function json(request: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json" },
  });
}
function validDate(value: unknown): value is string {
  if (
    typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith("0000")
  ) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}
Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(request) });
  }
  if (request.method !== "POST") {
    return json(request, { error: "method_not_allowed" }, 405);
  }
  const authHeader = request.headers.get("Authorization");
  if (!authHeader) return json(request, { error: "unauthorized" }, 401);
  const authorized = await authorizedClients(authHeader);
  if ("error" in authorized) {
    return json(request, { error: authorized.error }, authorized.status);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json(request, { error: "invalid_payload" }, 400);
  }
  if (!body || typeof body !== "object") {
    return json(request, { error: "invalid_payload" }, 400);
  }
  const { allocation_type: type, data_date: date, values } = body;
  if (
    !["target_ratio", "actual_amount"].includes(type) || !validDate(date) ||
    !Array.isArray(values)
  ) return json(request, { error: "invalid_payload" }, 400);
  const precision = type === "target_ratio" ? 1 : 2;
  if (
    values.length !== 6 || new Set(values.map((item) =>
        item?.category
      )).size !== 6 ||
    values.some((item) =>
      !item || !categories.includes(item.category) ||
      typeof item.value !== "number" || !Number.isFinite(item.value) ||
      item.value < 0 || (type === "target_ratio" && item.value > 100) ||
      Number(item.value.toFixed(precision)) !== item.value
    )
  ) return json(request, { error: "invalid_categories_or_values" }, 400);
  const total = values.reduce((sum, item) => sum + item.value, 0);
  if (!Number.isFinite(total)) {
    return json(request, { error: "invalid_categories_or_values" }, 400);
  }
  if (type === "target_ratio" && Math.abs(total - 100) > 1e-8) {
    return json(request, { error: "target_ratio_must_total_100" }, 400);
  }
  if (type === "actual_amount" && total <= 0) {
    return json(request, { error: "actual_amount_must_not_be_all_zero" }, 400);
  }
  const { data, error } = await authorized.admin.rpc(
    "save_portfolio_allocation_and_compute",
    {
      p_allocation_type: type,
      p_data_date: date,
      p_values: values,
      p_created_by: authorized.user.id,
    },
  );
  if (error) {
    return json(request, {
      error: error.code === "22023"
        ? "invalid_configuration"
        : "allocation_save_failed",
    }, error.code === "22023" ? 400 : 500);
  }
  if (!data?.allocation || !Number.isInteger(data.version)) {
    return json(request, { error: "allocation_response_invalid" }, 500);
  }
  return json(request, data);
});
