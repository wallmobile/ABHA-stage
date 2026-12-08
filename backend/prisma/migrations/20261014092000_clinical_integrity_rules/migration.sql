-- Integrity rules Prisma cannot express in schema.prisma. Enforced by PostgreSQL regardless of application bugs.

-- Stock can never go negative, even under concurrent dispensing.
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_quantity_nonneg_chk" CHECK ("quantityOnHand" >= 0);

-- Exactly one current (non-superseded) result per lab order.
CREATE UNIQUE INDEX "LabResult_one_live_per_order_key" ON "LabResult" ("labOrderId") WHERE "supersededAt" IS NULL;

-- Prescriptions
ALTER TABLE "PrescriptionItem" ADD CONSTRAINT "PrescriptionItem_positive_chk"
  CHECK ("quantity" > 0 AND "durationDays" > 0);
ALTER TABLE "DispensingItem" ADD CONSTRAINT "DispensingItem_positive_chk" CHECK ("quantity" > 0);

-- Billing: money is integer minor units and never negative / over-collected / over-refunded.
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_amounts_chk"
  CHECK ("quantity" > 0 AND "unitPrice" >= 0 AND "lineTotal" = "quantity" * "unitPrice");
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_amounts_chk"
  CHECK ("total" >= 0 AND "amountPaid" >= 0 AND "amountPaid" <= "total"
         AND "amountRefunded" >= 0 AND "amountRefunded" <= "amountPaid");
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_amount_chk" CHECK ("amount" > 0);
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_amount_chk" CHECK ("amount" > 0);
