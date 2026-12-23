import { Static, t } from "elysia";
import { slotTimeEnum, weekdayEnum } from "../db/schema";

const GSTIN = t.String({
  pattern: "^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$",
});

const Month = t.String({
  pattern: "^[1-9][0-9]{3}-(0[1-9]|1[0-2])-01$",
});

const UUID = t.String({
  format: "uuid",
});

export const BusinessLookupQuery = t.Object({
  gstin: GSTIN,
});

export const BusinessVerificationBody = t.Object({
  gstin: t.String({ maxLength: 64 }),
});

const Weekday = t.UnionEnum(weekdayEnum.enumValues);
const SlotTime = t.UnionEnum(slotTimeEnum.enumValues);
const DailySlotTime = t.UnionEnum(slotTimeEnum.enumValues);
delete DailySlotTime.default;

export const WeeklyPromotion = t.Object({
  productCode: t.Literal("weekly_promo"),
  month: Month,
  day: Weekday,
  time: SlotTime,
  includeFifthReel: t.Boolean(),
});

export const MonthlyPromotion = t.Object({
  productCode: t.Literal("daily_promo"),
  month: Month,
  time: DailySlotTime,
});

export const PromotionSchema = t.Union([WeeklyPromotion, MonthlyPromotion]);

export type Promotion = Static<typeof PromotionSchema>;

const QuoteProperties = {
  gstin: GSTIN,

  promotions: t.Array(PromotionSchema, {
    maxItems: 100,
  }),

  includeGroupMembership: t.Boolean(),
};

export const QuoteBody = t.Object(QuoteProperties);
export const EstimateBody = t.Omit(QuoteBody, ["gstin"]);

export type QuoteInput = Static<typeof QuoteBody>;
export type EstimateInput = Static<typeof EstimateBody>;

export const CancellationToken = t.String({ pattern: "^[a-f0-9]{64}$" });
export const CancelOrderBody = t.Object({
  cancellationToken: CancellationToken,
});

export const OptionalBusinessFields = {
  contactPerson: t.Optional(t.String({ maxLength: 120, pattern: "\\S" })),
  productsDealtIn: t.Optional(t.String({ maxLength: 500, pattern: "\\S" })),
};

export const CreateOrderBody = t.Object({
  cancellationToken: t.Optional(CancellationToken),
  ...QuoteProperties,

  ...OptionalBusinessFields,
  checkoutId: UUID,

  expectedTotalAmount: t.Integer({
    minimum: 1,
  }),

  firmName: t.String({
    minLength: 1,
    maxLength: 200,
  }),

  whatsapp: t.String({
    pattern: "^\\+?[0-9]{10,15}$",
  }),

  email: t.String({
    format: "email",
    maxLength: 254,
  }),
});

export type CreateOrderInput = Static<typeof CreateOrderBody>;

export const VerifyPaymentBody = t.Object({
  orderId: UUID,

  razorpay_order_id: t.String({
    minLength: 1,
  }),

  razorpay_payment_id: t.String({
    minLength: 1,
  }),

  razorpay_signature: t.String({
    pattern: "^[a-fA-F0-9]{64}$",
  }),
});

export const OrderParams = t.Object({
  id: UUID,
});

export type OrderParamsInput = Static<typeof OrderParams>;

export type VerifyPaymentInput = Static<typeof VerifyPaymentBody>;
