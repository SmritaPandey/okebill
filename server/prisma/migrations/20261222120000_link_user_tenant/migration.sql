-- Give every user their own tenant so POS, products, customers, suppliers
-- and inventory are no longer shared between accounts.
ALTER TABLE "users" ADD COLUMN "tenant_id" INTEGER;
CREATE UNIQUE INDEX "users_tenant_id_key" ON "users"("tenant_id");
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- Existing rows in tenant 1 (the old shared tenant) are NOT assigned to anyone here.
-- Decide who owns them, then run e.g.:
--   UPDATE "users" SET "tenant_id" = 1 WHERE "email" = '<owner email>';
-- Every other user gets a fresh tenant automatically on their next request.

-- Proposals: unguessable share link and a stored e-signature record
ALTER TABLE "proposals" ADD COLUMN "public_token" TEXT;
ALTER TABLE "proposals" ADD COLUMN "signed_at" TIMESTAMP(3);
ALTER TABLE "proposals" ADD COLUMN "signer_name" TEXT;
ALTER TABLE "proposals" ADD COLUMN "signature_image" TEXT;
ALTER TABLE "proposals" ADD COLUMN "signer_ip" TEXT;
CREATE UNIQUE INDEX "proposals_public_token_key" ON "proposals"("public_token");

-- Document numbers (INV-00001, DC-00001, ST-00001) are now unique per user, not
-- across every OkeBill account. Before this, a second account's first invoice
-- collided with the first account's INV-00001.
DROP INDEX IF EXISTS "invoices_invoice_number_key";
CREATE UNIQUE INDEX "invoices_user_id_invoice_number_key" ON "invoices"("user_id", "invoice_number");
DROP INDEX IF EXISTS "delivery_challans_challan_number_key";
CREATE UNIQUE INDEX "delivery_challans_user_id_challan_number_key" ON "delivery_challans"("user_id", "challan_number");
DROP INDEX IF EXISTS "stock_transfers_transfer_number_key";
CREATE UNIQUE INDEX "stock_transfers_user_id_transfer_number_key" ON "stock_transfers"("user_id", "transfer_number");
