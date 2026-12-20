import { OptionalBusinessFields } from "../http/schemas";
import { t } from "elysia";
import {
  weekdayEnum,
  slotTimeEnum,
  orderStatusEnum,
  paymentStatusEnum,
} from "../db/schema";

function enumValues<const T extends readonly [string, ...string[]]>(values: T) {
  const schema = t.UnionEnum(values);
  delete schema.default;
  return schema;
}
export const UUID = t.String({ format: "uuid" });
export const Id = t.Object({ id: UUID });
export const DateOnly = t.String({ format: "date" });
export const Month = t.String({
  pattern: "^[1-9][0-9]{3}-(0[1-9]|1[0-2])-01$",
});
const pagination = {
  page: t.Optional(t.Integer({ minimum: 1, maximum: 1000000 })),
  pageSize: t.Optional(t.Integer({ minimum: 1, maximum: 100 })),
};
const dates = { from: t.Optional(DateOnly), to: t.Optional(DateOnly) };
const search = { search: t.Optional(t.String({ maxLength: 200 })) };
const ordering = {
  sort: t.Optional(enumValues(["date", "value"])),
  direction: t.Optional(enumValues(["asc", "desc"])),
};
export const OrdersQuery = t.Object({
  ...pagination,
  ...dates,
  ...search,
  ...ordering,
  status: t.Optional(enumValues(orderStatusEnum.enumValues)),
  paymentStatus: t.Optional(enumValues(paymentStatusEnum.enumValues)),
  productId: t.Optional(UUID),
  businessId: t.Optional(UUID),
  month: t.Optional(Month),
});
export const BusinessesQuery = t.Object({
  ...pagination,
  ...dates,
  ...search,
  ...ordering,
});
export const PaymentsQuery = t.Object({
  ...pagination,
  ...dates,
  ...search,
  ...ordering,
  status: t.Optional(enumValues(paymentStatusEnum.enumValues)),
});
export const BookingsQuery = t.Object({
  ...pagination,
  ...dates,
  ...ordering,
  month: t.Optional(Month),
  day: t.Optional(enumValues(weekdayEnum.enumValues)),
  time: t.Optional(enumValues(slotTimeEnum.enumValues)),
  businessId: t.Optional(UUID),
  productId: t.Optional(UUID),
  status: t.Optional(enumValues(["pending", "confirmed"])),
});
export const AuditQuery = t.Object({
  ...pagination,
  ...dates,
  action: t.Optional(t.String({ maxLength: 100 })),
  entityType: t.Optional(t.String({ maxLength: 100 })),
  entityId: t.Optional(t.String({ maxLength: 100 })),
});
export const RangeQuery = t.Object(dates);
export const Reason = t.Object(
  { reason: t.String({ minLength: 3, maxLength: 500, pattern: "\\S" }) },
  { additionalProperties: false },
);
export const ProductPatch = t.Object(
  {
    price: t.Optional(t.Integer({ minimum: 1, maximum: 100000000 })),
    isActive: t.Optional(t.Boolean()),
  },
  { minProperties: 1, additionalProperties: false },
);
export const BusinessPatch = t.Object(
  {
    ...OptionalBusinessFields,
    firmName: t.Optional(
      t.String({ minLength: 1, maxLength: 200, pattern: "\\S" }),
    ),
    email: t.Optional(t.String({ format: "email", maxLength: 254 })),
    whatsapp: t.Optional(t.String({ pattern: "^\\+?[0-9]{10,15}$" })),
  },
  { minProperties: 1, additionalProperties: false },
);
export const DiscountBody = t.Object(
  {
    code: t.String({
      minLength: 1,
      maxLength: 100,
      pattern: "^[A-Za-z0-9_-]+$",
    }),
    once: t.Boolean(),
    expiresAt: t.Union([t.String({ format: "date-time" }), t.Null()]),
    isActive: t.Boolean(),
    requirements: t.Array(UUID, {
      minItems: 1,
      maxItems: 3,
      uniqueItems: true,
    }),
    rules: t.Array(
      t.Object(
        {
          productId: UUID,
          type: enumValues(["fixed", "percentage"]),
          value: t.Integer({ minimum: 0, maximum: 100000000 }),
          maxQuantity: t.Union([
            t.Integer({ minimum: 1, maximum: 100 }),
            t.Null(),
          ]),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 3 },
    ),
  },
  { additionalProperties: false },
);
