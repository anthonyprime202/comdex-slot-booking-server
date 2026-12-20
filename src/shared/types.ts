import { slotTimeEnum, weekdayEnum } from "../db/schema";
export type {
  CreateOrderInput,
  EstimateInput,
  Promotion,
  QuoteInput,
} from "../http/schemas";

export const PRODUCT_CODES = {
  WEEKLY: "weekly_promo",
  MONTHLY: "daily_promo",
  GROUP: "group_membership",
} as const;

export const FIFTH_REEL_SURCHARGE = 50000;
export const RESERVATION_MINUTES = 10;
export const CURRENCY = "INR";

export type DiscountType = "fixed" | "percentage";

export type Weekday = (typeof weekdayEnum.enumValues)[number];
export type SlotTime = (typeof slotTimeEnum.enumValues)[number];

export type RazorpayOrder = {
  id: string;
  amount: number;
  currency: string;
  status: string;
};

export type RazorpayPayment = {
  id: string;
  order_id: string;
  amount: number;
  amount_refunded: number;
  currency: string;
  status: "created" | "authorized" | "captured" | "failed" | "refunded";
};

export type Slot = {
  month: string;
  day: Weekday;
  time: SlotTime;
};

export type QuoteItem = {
  includeFifthReel?: boolean;
  productId: string;
  productCode: string;
  discountId: string | null;
  discount: { code: string; type: DiscountType; value: number } | null;
  unitPrice: number;
  surchargeAmount: number;
  discountAmount: number;
  totalAmount: number;
  slots: Slot[];
};

export const PAYMENT_STATUS_MAP = {
  created: "pending",
  authorized: "authorized",
  captured: "captured",
  failed: "failed",
  refunded: "refunded",
} as const;

export type VerifyPaymentInput = {
  orderId: string;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};
