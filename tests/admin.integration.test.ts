import { beforeAll, afterAll, describe, test, expect } from "bun:test";
import { SQL } from "bun";
import { readdir } from "node:fs/promises";
import { Elysia } from "elysia";

const uri = Bun.env.ADMIN_TEST_DATABASE_URI;
const suite = uri ? describe : describe.skip;
suite("admin PostgreSQL integration (dedicated empty database only)", () => {
  let client: SQL, app: Elysia<any, any, any, any, any, any, any>;
  let cookie = "",
    productId = "",
    groupId = "",
    businessId = "",
    orderId = "",
    itemId = "",
    otherItemId = "",
    paymentId = "";
  const secret = "integration-only-password-123456";
  const origin = "http://localhost:5173";
  const id = () => crypto.randomUUID();
  const headers = () => ({
    "content-type": "application/json",
    origin,
    "x-admin-csrf": "1",
    cookie,
  });
  const request = (path: string, method = "GET", body?: unknown) =>
    app.handle(
      new Request("http://localhost/api/admin" + path, {
        method,
        headers: headers(),
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  beforeAll(async () => {
    const parsed = new URL(uri!);
    if (!parsed.pathname.endsWith("_test"))
      throw Error("Test database name must end in _test.");
    Bun.env.DATABASE_URI = uri;
    Bun.env.ADMIN_PASSWORD_HASH = await Bun.password.hash(secret, {
      algorithm: "argon2id",
    });
    Bun.env.ADMIN_ALLOWED_ORIGINS = origin;
    Bun.env.NODE_ENV = "test";
    client = new SQL(uri!);
    const tables =
      await client`SELECT tablename FROM pg_tables WHERE schemaname='public'`;
    if (tables.length)
      throw Error(
        "Integration database must be empty. Create a fresh test database; this suite never resets existing data.",
      );
    for (const folder of (await readdir("migrations")).sort()) {
      const file = Bun.file(`migrations/${folder}/migration.sql`);
      if (await file.exists())
        for (const statement of (await file.text()).split(
          "--> statement-breakpoint",
        ))
          if (statement.trim()) await client.unsafe(statement);
    }
    const { adminRoutes } = await import("../src/admin/routes");
    app = new Elysia({ prefix: "/api" }).use(adminRoutes);
    productId = id();
    groupId = id();
    businessId = id();
    orderId = id();
    itemId = id();
    otherItemId = id();
    paymentId = id();
    await client`INSERT INTO product(id,code,price) VALUES (${productId},'weekly_promo',500000),(${groupId},'group_membership',100000),(${id()},'daily_promo',2000000)`;
    await client`INSERT INTO business(id,gstin,firm_name,whatsapp,email) VALUES (${businessId},'22AAAAA0000A1ZC','Test business','9999999999','test@example.com')`;
    await client`INSERT INTO "order"(id,business_id,subtotal_amount,discount_amount,total_amount,status,razorpay_order_id) VALUES (${orderId},${businessId},1000000,0,1000000,'paid','order_test')`;
    await client`INSERT INTO order_item(id,order_id,product_id,unit_price,include_fifth_reel,booking_snapshot) VALUES (${itemId},${orderId},${productId},500000,false,'[{"month":"2027-03-01","day":"monday","time":"morning"}]'),(${otherItemId},${orderId},${productId},500000,true,'[{"month":"2027-03-01","day":"tuesday","time":"morning"}]')`;
    await client`INSERT INTO slot_booking(order_item_id,month,day,time) VALUES (${itemId},'2027-03-01','monday','morning'),(${otherItemId},'2027-03-01','tuesday','morning')`;
    await client`INSERT INTO payment(id,order_id,razorpay_payment_id,amount,status) VALUES (${paymentId},${orderId},'pay_test',1000000,'captured')`;
  });
  afterAll(async () => {
    if (client) await client.close();
  });
  test("anonymous estimate shares pricing, excludes once offers, and performs no writes", async () => {
    const { app: publicApp } = await import("../src/app");
    const { getMonths, getFifthWeekdays } =
      await import("../src/booking/slots");
    const { FIFTH_REEL_SURCHARGE } = await import("../src/shared/types");
    const month = getMonths(1, 1)[0];
    const day = getFifthWeekdays(month)[0];
    const selection = {
      promotions: [
        {
          productCode: "weekly_promo",
          month,
          day,
          time: "afternoon",
          includeFifthReel: true,
        },
        {
          productCode: "weekly_promo",
          month,
          day,
          time: "evening",
          includeFifthReel: false,
        },
      ],
      includeGroupMembership: true,
    };
    const repeat = id(),
      once = id(),
      expired = id();
    await client`INSERT INTO discount(id,code,once,is_active,expires_at) VALUES (${repeat},'EST_REPEAT',false,true,null),(${once},'EST_ONCE',true,true,null),(${expired},'EST_EXPIRED',false,true,now()-interval '1 day')`;
    for (const discount of [repeat, once, expired])
      await client`INSERT INTO discount_requirement(discount_id,product_id) VALUES (${discount},${productId})`;
    await client`INSERT INTO discount_rule(discount_id,product_id,type,value,max_quantity) VALUES (${repeat},${productId},'percentage',10,1),(${repeat},${groupId},'percentage',100,1),(${once},${productId},'percentage',80,null),(${expired},${productId},'percentage',90,null)`;
    const send = (path: string, body: unknown) =>
      publicApp.handle(
        new Request("http://localhost/api/checkout/" + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    const counts = () =>
      client`SELECT (SELECT count(*) FROM business)::int businesses,(SELECT count(*) FROM "order")::int orders,(SELECT count(*) FROM slot_booking)::int slots,(SELECT count(*) FROM payment)::int payments`;
    const before = await counts();
    const hash = Bun.env.ADMIN_PASSWORD_HASH,
      origins = Bun.env.ADMIN_ALLOWED_ORIGINS;
    delete Bun.env.ADMIN_PASSWORD_HASH;
    delete Bun.env.ADMIN_ALLOWED_ORIGINS;
    try {
      const response = await send("estimate", selection);
      expect(response.status).toBe(200);
      const estimate = await response.json();
      expect(estimate.isEstimate).toBe(true);
      expect(estimate.items.map((i: any) => i.discountAmount)).toEqual([
        50000, 0, 100000,
      ]);
      expect(estimate.items[0].surchargeAmount).toBe(FIFTH_REEL_SURCHARGE);
      expect(estimate.totalAmount).toBe(950000 + FIFTH_REEL_SURCHARGE);
      expect(estimate.currency).toBe("INR");
      expect(await counts()).toEqual(before);
      expect((await send("quote", selection)).status).toBe(422);
      expect((await send("order", selection)).status).toBe(422);
      const quote = await (
        await send("quote", { ...selection, gstin: "22AAAAA0000A1ZC" })
      ).json();
      expect(quote.items[0].discountAmount).toBe(400000);
      expect(quote.isEstimate).toBeUndefined();
      expect((await send("estimate", {})).status).toBe(422);
      expect(
        (
          await send("estimate", {
            promotions: [],
            includeGroupMembership: false,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await send("estimate", {
            ...selection,
            promotions: [selection.promotions[0], selection.promotions[0]],
          })
        ).status,
      ).toBe(400);
      await client`UPDATE product SET price=600000 WHERE id=${productId}`;
      expect(
        (await (await send("estimate", selection)).json()).items[0].unitPrice,
      ).toBe(600000);
      await client`UPDATE product SET is_active=false WHERE id=${productId}`;
      expect((await send("estimate", selection)).status).toBe(409);
      await client`UPDATE product SET price=500000,is_active=true WHERE id=${productId}`;
      await client`UPDATE discount SET is_active=false WHERE id=${repeat}`;
      const noOffer = await (
        await send("estimate", { ...selection, includeGroupMembership: false })
      ).json();
      expect(noOffer.discountAmount).toBe(0);
      expect((await send("estimate", selection)).status).toBe(409);
      const blocked = {
        promotions: [
          {
            productCode: "weekly_promo",
            month: "2027-03-01",
            day: "monday",
            time: "morning",
            includeFifthReel: false,
          },
        ],
        includeGroupMembership: false,
      };
      expect((await send("estimate", blocked)).status).toBe(409);
    } finally {
      Bun.env.ADMIN_PASSWORD_HASH = hash;
      Bun.env.ADMIN_ALLOWED_ORIGINS = origins;
      await client`UPDATE product SET price=500000,is_active=true WHERE id=${productId}`;
      for (const discount of [repeat, once, expired]) {
        await client`DELETE FROM discount_rule WHERE discount_id=${discount}`;
        await client`DELETE FROM discount_requirement WHERE discount_id=${discount}`;
        await client`DELETE FROM discount WHERE id=${discount}`;
      }
    }
  });
  test("invalid login, shared throttling, login rotation and logout", async () => {
    expect(
      (await request("/login", "POST", { password: "wrong" })).status,
    ).toBe(401);
    await client`UPDATE admin_login_limit SET attempts=10`;
    expect((await request("/login", "POST", { password: secret })).status).toBe(
      429,
    );
    await client`UPDATE admin_login_limit SET resets_at=now()-interval '1 minute'`;
    let response = await request("/login", "POST", { password: secret });
    expect(response.status).toBe(200);
    cookie = response.headers.get("set-cookie")!.split(";")[0];
    const old = cookie;
    response = await request("/login", "POST", { password: secret });
    cookie = response.headers.get("set-cookie")!.split(";")[0];
    expect(cookie).not.toBe(old);
    expect(
      (
        await app.handle(
          new Request("http://localhost/api/admin/session", {
            headers: { cookie: old },
          }),
        )
      ).status,
    ).toBe(401);
    expect((await request("/logout", "POST", {})).status).toBe(200);
    expect((await request("/session")).status).toBe(401);
    response = await request("/login", "POST", { password: secret });
    cookie = response.headers.get("set-cookie")!.split(";")[0];
    await client`UPDATE admin_session SET expires_at=now()-interval '1 minute'`;
    expect((await request("/session")).status).toBe(401);
    response = await request("/login", "POST", { password: secret });
    cookie = response.headers.get("set-cookie")!.split(";")[0];
    const protectedResponse = await app.handle(
      new Request(`http://localhost/api/admin/products/${productId}`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
        body: '{"price":1}',
      }),
    );
    expect(protectedResponse.status).toBe(403);
  });
  test("all read endpoints, filters, calendar and CSV execute against PostgreSQL", async () => {
    for (const path of [
      "/dashboard",
      "/orders?page=1&pageSize=1&search=Test",
      "/orders/" + orderId,
      "/bookings?month=2027-03-01",
      "/bookings/calendar?month=2027-03-01",
      "/businesses/" + businessId,
      "/businesses/" + businessId + "/orders",
      "/products",
      "/products/" + productId,
      "/discounts",
      "/payments",
      "/payments/" + paymentId,
      "/payments/" + paymentId + "/refunds",
      "/audit-logs",
      "/reports/orders.csv",
      "/reports/businesses.csv",
      "/reports/bookings.csv",
      "/reports/payments.csv",
    ]) {
      const response = await request(path);
      if (response.status !== 200) console.log(path, await response.text());
      expect(response.status).toBe(200);
    }
    const page = await (await request("/orders?pageSize=1")).json();
    expect(page.total).toBe(1);
    expect(page.items).toHaveLength(1);
    expect((await request("/orders?pageSize=101")).status).toBe(422);
    expect(
      (await (await request("/orders?search=nonexistent")).json()).total,
    ).toBe(0);
  });
  test("price changes and disabled products affect new quotes only", async () => {
    const { checkoutQuote } = await import("../src/checkout/handlers");
    const { getMonths } = await import("../src/booking/slots");
    const input = {
      gstin: "22AAAAA0000A1ZC",
      promotions: [
        {
          productCode: "weekly_promo" as const,
          month: getMonths(1, 1)[0],
          day: "wednesday" as const,
          time: "afternoon" as const,
          includeFifthReel: false,
        },
      ],
      includeGroupMembership: false,
    };
    expect((await checkoutQuote(input)).totalAmount).toBe(500000);
    expect(
      (await request("/products/" + productId, "PATCH", { price: 600000 }))
        .status,
    ).toBe(200);
    expect((await checkoutQuote(input)).totalAmount).toBe(600000);
    expect(
      (await client`SELECT total_amount FROM "order" WHERE id=${orderId}`)[0]
        .total_amount,
    ).toBe(1000000);
    expect(
      (await request("/products/" + productId, "PATCH", { isActive: false }))
        .status,
    ).toBe(200);
    await expect(checkoutQuote(input)).rejects.toThrow("unavailable");
    await request("/products/" + productId, "PATCH", { isActive: true });
  });
  test("discount create/update atomicity and immutable identity", async () => {
    const offer = {
      code: "INTRO",
      once: false,
      expiresAt: null,
      isActive: true,
      requirements: [productId],
      rules: [
        { productId: groupId, type: "percentage", value: 100, maxQuantity: 1 },
      ],
    };
    let response = await request("/discounts", "POST", offer);
    expect(response.status).toBe(200);
    const saved = await response.json();
    response = await request("/discounts/" + saved.id, "PATCH", {
      ...offer,
      rules: [{ ...offer.rules[0], productId: id() }],
    });
    expect(response.status).toBe(422);
    expect(
      (
        await client`SELECT product_id FROM discount_rule WHERE discount_id=${saved.id}`
      )[0].product_id,
    ).toBe(groupId);
    expect(
      (
        await request("/discounts/" + saved.id, "PATCH", {
          ...offer,
          once: true,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await request("/discounts", "POST", {
          ...offer,
          code: "BAD",
          rules: [{ ...offer.rules[0], value: 101 }],
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await client`SELECT count(*)::int AS count FROM discount WHERE code='BAD'`
      )[0].count,
    ).toBe(0);
  });
  test("item and order cancellation preserve snapshots and release only affected inventory", async () => {
    expect(
      (
        await request(`/orders/${orderId}/items/${itemId}/cancel`, "POST", {
          reason: "Customer requested cancellation",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await client`SELECT count(*)::int AS count FROM slot_booking WHERE order_item_id=${otherItemId}`
      )[0].count,
    ).toBe(1);
    expect(
      (
        await client`SELECT count(*)::int AS count FROM slot_booking WHERE order_item_id=${itemId}`
      )[0].count,
    ).toBe(0);
    await request(`/orders/${orderId}/cancel`, "POST", {
      reason: "Cancel remaining booking",
    });
    await request(`/orders/${orderId}/cancel`, "POST", {
      reason: "Retry cancellation",
    });
    expect(
      (
        await client`SELECT count(*)::int AS count FROM admin_audit WHERE action='order.cancel' AND entity_id=${orderId}`
      )[0].count,
    ).toBe(1);
    expect(
      (
        await client`SELECT total_amount,status FROM "order" WHERE id=${orderId}`
      )[0],
    ).toMatchObject({ total_amount: 1000000, status: "cancelled" });
  });
  test("authoritative reconciliation, repeated webhooks and dashboard refunds", async () => {
    const { reconcilePayment } = await import("../src/payments/service");
    const payment = {
      id: "pay_test",
      order_id: "order_test",
      amount: 1000000,
      amount_refunded: 0,
      currency: "INR",
      status: "captured" as const,
    };
    expect((await reconcilePayment(payment)).requiresRefund).toBe(true);
    await expect(reconcilePayment({ ...payment, amount: 1 })).rejects.toThrow(
      "does not match",
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any) =>
      new Response(
        JSON.stringify(
          String(input).includes("/refunds")
            ? {
                items: [
                  {
                    id: "rfnd_test",
                    payment_id: "pay_test",
                    amount: 1000000,
                    status: "processed",
                    created_at: 1700000000,
                  },
                ],
              }
            : { ...payment, amount_refunded: 1000000, status: "refunded" },
        ),
        { headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    Bun.env.RAZORPAY_KEY_ID = "rzp_test_mock";
    Bun.env.RAZORPAY_KEY_SECRET = "mock";
    Bun.env.RAZORPAY_WEBHOOK_SECRET = "mock_webhook";
    try {
      expect(
        (await request(`/payments/${paymentId}/reconcile`, "POST", {})).status,
      ).toBe(200);
      expect(
        (await request(`/payments/${paymentId}/reconcile`, "POST", {})).status,
      ).toBe(200);
      const { handleRazorpayWebhook } =
        await import("../src/payments/handlers");
      const payload = new TextEncoder().encode(
        JSON.stringify({
          event: "refund.processed",
          payload: { refund: { entity: { payment_id: "pay_test" } } },
        }),
      );
      const signature = new Bun.CryptoHasher("sha256", "mock_webhook")
        .update(payload)
        .digest("hex");
      await handleRazorpayWebhook(payload, signature);
      await handleRazorpayWebhook(payload, signature);
      expect(
        (await client`SELECT count(*)::int AS count FROM refund`)[0].count,
      ).toBe(1);
      const result = await (await request("/dashboard")).json();
      expect(result.revenue).toMatchObject({
        captured_paise: "1000000",
        confirmed_refunds_paise: "1000000",
        net_collected_paise: "0",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
  test("expired capture cannot confirm released inventory and authorization is not revenue", async () => {
    const expiredId = id(),
      expiredItem = id();
    await client`INSERT INTO "order"(id,business_id,subtotal_amount,discount_amount,total_amount,status,razorpay_order_id,expires_at) VALUES (${expiredId},${businessId},100,0,100,'pending','order_expired',now()-interval '1 minute')`;
    await client`INSERT INTO order_item(id,order_id,product_id,unit_price) VALUES (${expiredItem},${expiredId},${productId},100)`;
    await client`INSERT INTO slot_booking(order_item_id,month,day,time) VALUES (${expiredItem},'2027-04-01','monday','morning')`;
    const { reconcilePayment } = await import("../src/payments/service");
    const late = {
      id: "pay_expired",
      order_id: "order_expired",
      amount: 100,
      amount_refunded: 0,
      currency: "INR",
      status: "captured" as const,
    };
    expect((await reconcilePayment(late)).requiresRefund).toBe(true);
    await reconcilePayment(late);
    expect(
      (await client`SELECT status FROM "order" WHERE id=${expiredId}`)[0]
        .status,
    ).toBe("cancelled");
    expect(
      (
        await client`SELECT count(*)::int AS count FROM slot_booking WHERE order_item_id=${expiredItem}`
      )[0].count,
    ).toBe(0);
    await client`INSERT INTO payment(order_id,razorpay_payment_id,amount,status) VALUES (${expiredId},'pay_authorized',100,'authorized'),(${expiredId},'pay_failed',100,'failed')`;
    const metrics = await (await request("/dashboard")).json();
    expect(metrics.revenue.captured_paise).toBe("1000100");
  });
  test("concurrent checkout cannot double book", async () => {
    const { createOrder } = await import("../src/orders/handlers");
    const { getMonths } = await import("../src/booking/slots");
    const { normalizeGstin } = await import("../src/business/gstin");
    let second = "";
    for (const char of "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      try {
        second = normalizeGstin("22BBBBB0000B1Z" + char);
        break;
      } catch {}
    }
    const input = {
      gstin: "22AAAAA0000A1ZC",
      firmName: "Test",
      whatsapp: "9999999999",
      email: "test@example.com",
      expectedTotalAmount: 600000,
      cancellationToken: "ab".repeat(32),
      includeGroupMembership: false,
      promotions: [
        {
          productCode: "weekly_promo" as const,
          month: getMonths(1, 1)[0],
          day: "friday" as const,
          time: "evening" as const,
          includeFifthReel: false,
        },
      ],
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: any, init: any) => {
      const body = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          id: "order_" + body.receipt,
          amount: body.amount,
          currency: "INR",
          status: "created",
        }),
      );
    }) as typeof fetch;
    try {
      const results = await Promise.allSettled([
        createOrder({ ...input, checkoutId: id() }),
        createOrder({ ...input, gstin: second, checkoutId: id() }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const { cancellationHash } = await import("../src/orders/capability");
      expect(
        (await client`SELECT token_hash FROM order_cancellation_capability`)[0]
          .token_hash,
      ).toBe(cancellationHash("ab".repeat(32)));
      expect(JSON.stringify(results)).not.toContain("ab".repeat(32));
      expect(
        (
          await client`SELECT count(*)::int AS count FROM slot_booking WHERE day='friday' AND time='evening'`
        )[0].count,
      ).toBe(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
  test("customer cancellation capability, gateway safety, retries and late capture", async () => {
    const { cancelCustomerOrder } = await import("../src/orders/cancellation");
    const { cancellationHash } = await import("../src/orders/capability");
    const { reconcilePayment } = await import("../src/payments/service");
    const { createOrder } = await import("../src/orders/handlers");
    const { app: publicApp } = await import("../src/app");
    const token = crypto.getRandomValues(new Uint8Array(32)).toHex();
    const originalFetch = globalThis.fetch;
    Bun.env.RAZORPAY_KEY_ID = "rzp_test_mock";
    Bun.env.RAZORPAY_KEY_SECRET = "mock";
    let active = "",
      mode = "empty",
      calls = 0;
    const payment = () => ({
      id: "pay_" + active,
      order_id: "order_" + active,
      amount: 100,
      amount_refunded: 0,
      currency: "INR",
      status: mode,
    });
    globalThis.fetch = (async (input: any) => {
      calls++;
      if (mode === "error") throw Error("simulated network failure");
      if (mode === "race" && String(input).endsWith("/payments"))
        await reconcilePayment({ ...payment(), status: "captured" });
      const entries = ["authorized", "captured", "created", "failed"].includes(
        mode,
      )
        ? [payment()]
        : [];
      return new Response(
        JSON.stringify(
          String(input).endsWith("/payments")
            ? { entity: "collection", count: entries.length, items: entries }
            : {
                id: "order_" + active,
                status:
                  mode === "captured"
                    ? "paid"
                    : entries.length
                      ? "attempted"
                      : "created",
                amount: 100,
                amount_paid: mode === "captured" ? 100 : 0,
                amount_due: mode === "captured" ? 0 : 100,
                currency: "INR",
                attempts: mode === "ambiguous" ? 1 : entries.length,
              },
        ),
      );
    }) as typeof fetch;
    async function fixture(bound = true) {
      active = id();
      const item = id();
      await client`INSERT INTO "order"(id,business_id,subtotal_amount,discount_amount,total_amount,status,razorpay_order_id) VALUES (${active},${businessId},100,0,100,'pending',${"order_" + active})`;
      await client`INSERT INTO order_item(id,order_id,product_id,unit_price) VALUES (${item},${active},${productId},100)`;
      await client`INSERT INTO slot_booking(order_item_id,month,day,time) VALUES (${item},'2028-01-01','monday','morning')`;
      if (bound)
        await client`INSERT INTO order_cancellation_capability(order_id,token_hash) VALUES (${active},${cancellationHash(token)})`;
      return item;
    }
    async function clearSlot(item: string) {
      await client`DELETE FROM slot_booking WHERE order_item_id=${item}`;
    }
    try {
      let item = await fixture();
      await expect(cancelCustomerOrder(active, "0".repeat(64))).rejects.toThrow(
        "token",
      );
      expect(calls).toBe(0);
      const retry = {
        gstin: "22AAAAA0000A1ZC",
        checkoutId: active,
        expectedTotalAmount: 100,
        firmName: "Test",
        email: "test@example.com",
        whatsapp: "9999999999",
        promotions: [],
        includeGroupMembership: true,
      };
      await expect(createOrder(retry)).rejects.toThrow("token");
      expect(
        (await createOrder({ ...retry, cancellationToken: token })).orderId,
      ).toBe(active);
      const response = await publicApp.handle(
        new Request(`http://localhost/api/orders/${active}/cancel`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cancellationToken: token }),
        }),
      );
      expect(response.status).toBe(200);
      expect((await response.json()).status).toBe("cancelled");
      expect((await cancelCustomerOrder(active, token)).status).toBe(
        "cancelled",
      );
      expect(
        (
          await client`SELECT count(*)::int n FROM slot_booking WHERE order_item_id=${item}`
        )[0].n,
      ).toBe(0);
      expect(
        (await reconcilePayment({ ...payment(), status: "captured" }))
          .requiresRefund,
      ).toBe(true);
      expect(
        (
          await client`SELECT status,total_amount FROM "order" WHERE id=${active}`
        )[0],
      ).toMatchObject({ status: "cancelled", total_amount: 100 });
      for (const scenario of [
        "authorized",
        "captured",
        "created",
        "ambiguous",
        "error",
        "race",
      ]) {
        mode = scenario;
        item = await fixture();
        await expect(cancelCustomerOrder(active, token)).rejects.toThrow();
        expect(
          (await client`SELECT status FROM "order" WHERE id=${active}`)[0]
            .status,
        ).toBe(["captured", "race"].includes(mode) ? "paid" : "pending");
        expect(
          (
            await client`SELECT count(*)::int n FROM slot_booking WHERE order_item_id=${item}`
          )[0].n,
        ).toBe(1);
        await clearSlot(item);
      }
      mode = "failed";
      item = await fixture();
      const duplicates = await Promise.all([
        cancelCustomerOrder(active, token),
        cancelCustomerOrder(active, token),
      ]);
      expect(duplicates.every((result) => result.status === "cancelled")).toBe(
        true,
      );
      item = await fixture(false);
      await expect(cancelCustomerOrder(active, token)).rejects.toThrow("token");
      expect(
        (await createOrder({ ...retry, checkoutId: active })).orderId,
      ).toBe(active);
      await clearSlot(item);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
  test("revoke-all invalidates every session", async () => {
    expect((await request("/sessions/revoke-all", "POST", {})).status).toBe(
      200,
    );
    expect((await request("/session")).status).toBe(401);
    expect(
      (await client`SELECT count(*)::int AS count FROM admin_session`)[0].count,
    ).toBe(0);
  });
});
