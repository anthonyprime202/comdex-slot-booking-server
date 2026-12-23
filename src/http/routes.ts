import { Elysia } from "elysia";
import { cancelCustomerOrder } from "../orders/cancellation";
import {
  checkoutOffers,
  checkoutAvailability,
  checkoutQuote,
  checkoutEstimate,
} from "../checkout/handlers";
import { firmNameLookup } from "../business/handlers";
import { verifyBusiness } from "../business/gst-verification";
import { createOrder, getOrderStatus } from "../orders/handlers";
import { verifyPayment, handleRazorpayWebhook } from "../payments/handlers";
import {
  BusinessLookupQuery,
  BusinessVerificationBody,
  QuoteBody,
  EstimateBody,
  CreateOrderBody,
  VerifyPaymentBody,
  OrderParams,
  CancelOrderBody,
} from "./schemas";

export const checkoutRoutes = new Elysia({ prefix: "/checkout" })
  .get("/offers", checkoutOffers)
  .get("/availability", checkoutAvailability)
  .post("/estimate", ({ body }) => checkoutEstimate(body), {
    body: EstimateBody,
  })
  .post("/quote", ({ body }) => checkoutQuote(body), { body: QuoteBody })
  .post("/order", ({ body }) => createOrder(body), { body: CreateOrderBody });

export const businessRoutes = new Elysia({ prefix: "/business" })
  .get("/lookup", ({ query }) => firmNameLookup(query.gstin), {
    query: BusinessLookupQuery,
  })
  .post("/verify", ({ body, set }) => {
    set.headers["Cache-Control"] = "no-store";
    return verifyBusiness(body.gstin);
  }, { body: BusinessVerificationBody });

export const paymentRoutes = new Elysia({
  prefix: "/payment",
}).post("/verify", ({ body }) => verifyPayment(body), {
  body: VerifyPaymentBody,
});

export const webhookRoutes = new Elysia({
  prefix: "/webhooks",
}).post(
  "/razorpay",
  async ({ request }) => {
    const rawBody = new Uint8Array(await request.arrayBuffer());

    const signature = request.headers.get("x-razorpay-signature") ?? "";

    return handleRazorpayWebhook(rawBody, signature);
  },
  {
    parse: "none",
  },
);

export const orderRoutes = new Elysia({
  prefix: "/orders",
})
  .post(
    "/:id/cancel",
    ({ params, body, set }) => {
      set.headers["Cache-Control"] = "no-store";
      return cancelCustomerOrder(params.id, body.cancellationToken);
    },
    { params: OrderParams, body: CancelOrderBody },
  )
  .get("/:id/status", ({ params }) => getOrderStatus(params.id), {
    params: OrderParams,
  });
