CREATE INDEX "order_item_order_idx" ON "order_item" ("order_id");--> statement-breakpoint
CREATE INDEX "order_item_product_idx" ON "order_item" ("product_id");--> statement-breakpoint
CREATE INDEX "order_created_idx" ON "order" ("created_at");--> statement-breakpoint
CREATE INDEX "order_business_idx" ON "order" ("business_id");--> statement-breakpoint
CREATE INDEX "order_expiry_idx" ON "order" ("status","expires_at");--> statement-breakpoint
CREATE INDEX "payment_order_idx" ON "payment" ("order_id");--> statement-breakpoint
CREATE INDEX "payment_created_idx" ON "payment" ("created_at");--> statement-breakpoint
CREATE INDEX "slot_booking_month_idx" ON "slot_booking" ("month");--> statement-breakpoint
CREATE INDEX "slot_booking_item_idx" ON "slot_booking" ("order_item_id");