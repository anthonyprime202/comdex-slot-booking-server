import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  integer,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const discountTypeEnum = pgEnum("discount_type", [
  "fixed",
  "percentage",
]);
export const orderStatusEnum = pgEnum("order_status", [
  "pending",
  "paid",
  "cancelled",
]);
export const orderItemStatusEnum = pgEnum("order_item_status", [
  "placed",
  "cancelled",
]);
export const slotTimeEnum = pgEnum("slot_time", [
  "morning",
  "afternoon",
  "evening",
]);
export const paymentStatusEnum = pgEnum("payment_status", [
  "pending",
  "authorized",
  "captured",
  "failed",
  "refunded",
]);
export const weekdayEnum = pgEnum("weekday", [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);

export const businessTable = pgTable("business", {
  id: uuid("id").primaryKey().defaultRandom(),
  gstin: text("gstin").notNull().unique(),
  firmName: text("firm_name").notNull(),
  contactPerson: text("contact_person"),
  productsDealtIn: text("products_dealt_in"),
  whatsapp: text("whatsapp").notNull(),
  email: text("email").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const productTable = pgTable("product", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  price: integer("price").notNull(),
  isActive: boolean("is_active").notNull().default(true),
});

export const discountTable = pgTable("discount", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  once: boolean("once").notNull().default(true),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  isActive: boolean("is_active").notNull().default(false),
});

export const discountRequirementTable = pgTable(
  "discount_requirement",
  {
    productId: uuid("product_id")
      .notNull()
      .references(() => productTable.id),
    discountId: uuid("discount_id")
      .notNull()
      .references(() => discountTable.id),
  },
  (table) => [primaryKey({ columns: [table.discountId, table.productId] })],
);

export const discountRuleTable = pgTable(
  "discount_rule",
  {
    id: serial("id").primaryKey(),
    productId: uuid("product_id")
      .notNull()
      .references(() => productTable.id),
    discountId: uuid("discount_id")
      .notNull()
      .references(() => discountTable.id),
    maxQuantity: integer("max_quantity"),
    type: discountTypeEnum("type").notNull(),
    value: integer("value").notNull(),
  },
  (table) => [unique().on(table.discountId, table.productId)],
);

export const orderTable = pgTable(
  "order",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businessTable.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true })
      .notNull()
      .default(sql`now() + interval '10 minutes'`),

    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancellationReason: text("cancellation_reason"),

    subtotalAmount: integer("subtotal_amount").notNull(),
    discountAmount: integer("discount_amount").notNull(),
    totalAmount: integer("total_amount").notNull(),

    status: orderStatusEnum("status").notNull().default("pending"),
    razorpayOrderId: text("razorpay_order_id").unique(),
  },
  (t) => [
    index("order_created_idx").on(t.createdAt),
    index("order_business_idx").on(t.businessId),
    index("order_expiry_idx").on(t.status, t.expiresAt),
  ],
);

export const orderCancellationTable = pgTable("order_cancellation_capability", {
  orderId: uuid("order_id")
    .primaryKey()
    .references(() => orderTable.id),
  tokenHash: text("token_hash").notNull(),
});

export const orderItemTable = pgTable(
  "order_item",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => productTable.id),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orderTable.id),
    discountId: uuid("discount_id").references(() => discountTable.id),
    unitPrice: integer("unit_price").notNull(),
    surchargeAmount: integer("surcharge_amount").notNull().default(0),
    discountAmount: integer("discount_amount").notNull().default(0),
    includeFifthReel: boolean("include_fifth_reel"),
    bookingSnapshot:
      jsonb("booking_snapshot").$type<
        { month: string; day: string; time: string }[]
      >(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancellationReason: text("cancellation_reason"),
    status: orderItemStatusEnum("status").notNull().default("placed"),
  },
  (t) => [
    index("order_item_order_idx").on(t.orderId),
    index("order_item_product_idx").on(t.productId),
  ],
);

export const slotBookingTable = pgTable(
  "slot_booking",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderItemId: uuid("order_item_id")
      .notNull()
      .references(() => orderItemTable.id),
    month: date("month").notNull(),
    day: weekdayEnum("day").notNull(),
    time: slotTimeEnum("time").notNull(),
  },
  (table) => [
    unique().on(table.day, table.time, table.month),
    index("slot_booking_month_idx").on(table.month),
    index("slot_booking_item_idx").on(table.orderItemId),
  ],
);

export const paymentTable = pgTable(
  "payment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orderTable.id),
    razorpayPaymentId: text("razorpay_payment_id").unique(),
    amount: integer("amount").notNull(),
    amountRefunded: integer("amount_refunded").notNull().default(0),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    status: paymentStatusEnum("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("payment_order_idx").on(t.orderId),
    index("payment_created_idx").on(t.createdAt),
  ],
);

export const adminSessionTable = pgTable(
  "admin_session",
  {
    tokenHash: text("token_hash").primaryKey(),
    credentialVersion: text("credential_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("admin_session_expiry_idx").on(t.expiresAt)],
);

export const adminLoginLimitTable = pgTable("admin_login_limit", {
  key: text("key").primaryKey(),
  attempts: integer("attempts").notNull(),
  resetsAt: timestamp("resets_at", { withTimezone: true }).notNull(),
});

export const adminAuditTable = pgTable(
  "admin_audit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actor: text("actor").notNull().default("admin"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    changes: jsonb("changes"),
    reason: text("reason"),
    outcome: text("outcome").notNull().default("success"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("admin_audit_created_idx").on(t.createdAt),
    index("admin_audit_entity_idx").on(t.entityType, t.entityId),
  ],
);

export const refundTable = pgTable(
  "refund",
  {
    id: text("id").primaryKey(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => paymentTable.id),
    amount: integer("amount").notNull(),
    status: text("status").notNull(),
    gatewayCreatedAt: timestamp("gateway_created_at", {
      withTimezone: true,
    }).notNull(),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("refund_payment_idx").on(t.paymentId)],
);
