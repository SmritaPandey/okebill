-- Dated before the init migration by mistake. On a database that already has
-- the users table (where this ran long ago) it behaves as before; on a fresh
-- database it skips itself, and 20261222100000_catch_up_schema creates these
-- tables after init instead.
DO $guard$
BEGIN
IF to_regclass('public.users') IS NOT NULL AND to_regclass('public.expenses') IS NULL THEN
    EXECUTE $sql$-- CreateTable
CREATE TABLE "expenses" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'misc',
    "amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "gst" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "vendor" TEXT NOT NULL DEFAULT '',
    "payment_mode" TEXT NOT NULL DEFAULT 'cash',
    "receipt" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
)$sql$;
    EXECUTE $sql$-- CreateTable
CREATE TABLE "credit_notes" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "client_id" INTEGER,
    "invoice_id" INTEGER,
    "credit_note_number" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'credit',
    "items" JSONB NOT NULL DEFAULT '[]',
    "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "issue_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
)$sql$;
    EXECUTE $sql$-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_user_id_credit_note_number_key" ON "credit_notes"("user_id", "credit_note_number")$sql$;
    EXECUTE $sql$-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE$sql$;
    EXECUTE $sql$-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE$sql$;
END IF;
END
$guard$;
