import { Elysia, t } from "elysia";
import { authenticate, checkOrigin, login, logout } from "./auth";
import { ApiError } from "../shared/api-error";
import { dashboard } from "./dashboard";
import {
  list,
  orderDetails,
  businessDetails,
  products,
  calendar,
  bookingDetails,
} from "./queries";
import {
  cancelOrder,
  updateBusiness,
  updateProduct,
  discounts,
  saveDiscount,
  paymentDetails,
  reconcile,
} from "./mutations";
import { report } from "./reports";
import * as S from "./schemas";
import { isAdminPath } from "../http/paths";

export const adminRoutes = new Elysia({ prefix: "/admin", normalize: false })
  .onError(({ request, error, code, set }) => {
    if (!isAdminPath(request)) return;
    set.headers["Cache-Control"] = "no-store";
    if (error instanceof ApiError) {
      set.status = error.status;
      return { code: error.code, message: error.message };
    }
    if (code === "VALIDATION" || code === "PARSE") {
      set.status = 422;
      return { code: "INVALID_INPUT", message: "Invalid request data." };
    }
    set.status = 500;
    return {
      code: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred.",
    };
  })
  .onRequest(async ({ request, set }) => {
    if (!isAdminPath(request)) return;
    set.headers["Cache-Control"] = "no-store";
    set.headers["X-Content-Type-Options"] = "nosniff";
    set.headers["Vary"] = "Origin";
    const origin = request.headers.get("origin");
    const allowed = (Bun.env.ADMIN_ALLOWED_ORIGINS ?? "").split(",").map(value => value.trim());
    if (origin && allowed.includes(origin)) {
      set.headers["Access-Control-Allow-Origin"] = origin;
      set.headers["Access-Control-Allow-Credentials"] = "true";
    }
    checkOrigin(request);
    if (request.method === "OPTIONS") {
      set.headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, OPTIONS";
      set.headers["Access-Control-Allow-Headers"] =
        "Content-Type, X-Admin-CSRF";
      set.status = 204;
      return "";
    }
  })
  .options("/*", () => "")
  .post(
    "/login",
    async ({ body, request, set }) => {
      const result = await login(body.password, request);
      set.headers["Set-Cookie"] = result.cookie;
      return { authenticated: true, expiresAt: result.expiresAt };
    },
    {
      body: t.Object(
        { password: t.String({ minLength: 1, maxLength: 256 }) },
        { additionalProperties: false },
      ),
    },
  )
  .onBeforeHandle(({ request }) => authenticate(request).then(() => undefined))
  .post(
    "/logout",
    async ({ request, set }) => {
      set.headers["Set-Cookie"] = await logout(request);
      return { authenticated: false };
    },
    { body: t.Object({}) },
  )
  .get("/session", async ({ request }) => {
    const session = await authenticate(request);
    return {
      authenticated: true,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
    };
  })
  .post(
    "/sessions/revoke-all",
    async ({ request, set }) => {
      set.headers["Set-Cookie"] = await logout(request, true);
      return { authenticated: false };
    },
    { body: t.Object({}) },
  )
  .get("/dashboard", ({ query }) => dashboard(query), { query: S.RangeQuery })
  .get("/orders", ({ query }) => list("orders", query), {
    query: S.OrdersQuery,
  })
  .get("/orders/:id", ({ params }) => orderDetails(params.id), { params: S.Id })
  .post(
    "/orders/:id/cancel",
    ({ params, body }) => cancelOrder(params.id, body.reason),
    { params: S.Id, body: S.Reason },
  )
  .post(
    "/orders/:id/items/:itemId/cancel",
    ({ params, body }) => cancelOrder(params.id, body.reason, params.itemId),
    { params: t.Object({ id: S.UUID, itemId: S.UUID }), body: S.Reason },
  )
  .get("/bookings", ({ query }) => list("bookings", query), {
    query: S.BookingsQuery,
  })
  .get("/bookings/calendar", ({ query }) => calendar(query.month), {
    query: t.Object({ month: S.Month }),
  })
  .get("/bookings/:id", ({ params }) => bookingDetails(params.id), {
    params: S.Id,
  })
  .get("/businesses", ({ query }) => list("businesses", query), {
    query: S.BusinessesQuery,
  })
  .get("/businesses/:id", ({ params }) => businessDetails(params.id), {
    params: S.Id,
  })
  .patch(
    "/businesses/:id",
    ({ params, body }) => updateBusiness(params.id, body),
    { params: S.Id, body: S.BusinessPatch },
  )
  .get(
    "/businesses/:id/orders",
    ({ params, query }) => list("orders", { ...query, businessId: params.id }),
    { params: S.Id, query: S.OrdersQuery },
  )
  .get(
    "/businesses/:id/bookings",
    ({ params, query }) =>
      list("bookings", { ...query, businessId: params.id }),
    { params: S.Id, query: S.BookingsQuery },
  )
  .get("/products", () => products())
  .get("/products/:id", ({ params }) => products(params.id), { params: S.Id })
  .patch(
    "/products/:id",
    ({ params, body }) => updateProduct(params.id, body),
    { params: S.Id, body: S.ProductPatch },
  )
  .get("/discounts", () => discounts())
  .get("/discounts/:id", ({ params }) => discounts(params.id), { params: S.Id })
  .post("/discounts", ({ body }) => saveDiscount(body), {
    body: S.DiscountBody,
  })
  .patch(
    "/discounts/:id",
    ({ params, body }) => saveDiscount(body, params.id),
    { params: S.Id, body: S.DiscountBody },
  )
  .get("/payments", ({ query }) => list("payments", query), {
    query: S.PaymentsQuery,
  })
  .get("/payments/:id", ({ params }) => paymentDetails(params.id), {
    params: S.Id,
  })
  .post("/payments/:id/reconcile", ({ params }) => reconcile(params.id), {
    params: S.Id,
    body: t.Object({}),
  })
  .get(
    "/payments/:id/refunds",
    async ({ params }) => (await paymentDetails(params.id)).refunds,
    { params: S.Id },
  )
  .get("/audit-logs", ({ query }) => list("audit-logs", query), {
    query: S.AuditQuery,
  })
  .get("/reports/orders.csv", ({ query }) => report("orders", query), {
    query: S.OrdersQuery,
  })
  .get("/reports/businesses.csv", ({ query }) => report("businesses", query), {
    query: S.BusinessesQuery,
  })
  .get("/reports/bookings.csv", ({ query }) => report("bookings", query), {
    query: S.BookingsQuery,
  })
  .get("/reports/payments.csv", ({ query }) => report("payments", query), {
    query: S.PaymentsQuery,
  });
