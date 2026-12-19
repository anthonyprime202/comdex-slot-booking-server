import { timingSafeEqual } from "node:crypto";
import { requireEnv } from "../config/env";
import { CURRENCY, RazorpayOrder, RazorpayPayment } from "../shared/types";
import { ApiError } from "../shared/api-error";

export async function razorpayRequest<T>(
  path: string,
  method: "GET" | "POST" = "GET",
  body?: unknown
): Promise<T> {
  const keyId = requireEnv("RAZORPAY_KEY_ID");
  const keySecret = requireEnv("RAZORPAY_KEY_SECRET");

  const credentials = Buffer.from(
    `${keyId}:${keySecret}`
  ).toString("base64");

  const response = await fetch(
    `https://api.razorpay.com/v1${path}`,
    {
      method,
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/json",
      },
      body: body === undefined
        ? undefined
        : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    }
  );

  if (!response.ok) {
    throw new ApiError(
      502,
      "PAYMENT_GATEWAY_ERROR",
      "Unable to communicate with the payment gateway."
    );
  }

  return await response.json() as T;
}

export async function createRazorpayOrder(
  orderId: string,
  amount: number
) {
  return razorpayRequest<RazorpayOrder>(
    "/orders",
    "POST",
    {
      amount,
      currency: CURRENCY,
      receipt: orderId,
      partial_payment: false,
    }
  );
}

export async function fetchRazorpayPayment(
  paymentId: string
) {
  return razorpayRequest<RazorpayPayment>(
    `/payments/${encodeURIComponent(paymentId)}`
  );
}

export function verifyHmac(
  data: string | Uint8Array,
  signature: string,
  secret: string
): boolean {
  if (!/^[0-9a-f]{64}$/i.test(signature)) {
    return false;
  }

  const hasher = new Bun.CryptoHasher("sha256", secret);

  hasher.update(data);

  const expected = hasher.digest();
  const provided = Buffer.from(signature, "hex");

  return timingSafeEqual(expected, provided);
}
