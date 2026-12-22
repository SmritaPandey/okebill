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
