-- Catch-up: tables and columns that the Prisma schema has had for a while but
-- that no earlier migration created (they were added with `prisma db push`).
-- Everything here is IF NOT EXISTS, so it is safe on a database that already
-- has them (pushed by hand) and builds them on a fresh database.
--
-- It also creates expenses and credit_notes when missing: their migration
-- (20250623_...) is dated before the init migration, so on a fresh database it
-- ran before the users table existed and now skips itself there.

-- From 20250623_add_expenses_and_credit_notes
-- CreateTable
CREATE TABLE IF NOT EXISTS "expenses" (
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
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "credit_notes" (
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
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "credit_notes_user_id_credit_note_number_key" ON "credit_notes"("user_id", "credit_note_number");

-- AddForeignKey
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expenses_user_id_fkey') THEN
        ALTER TABLE "expenses" ADD CONSTRAINT "expenses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'credit_notes_user_id_fkey') THEN
        ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;


-- Schema added without a migration
-- AlterTable
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "invoice_type" TEXT NOT NULL DEFAULT 'tax_invoice';

-- AlterTable
ALTER TABLE "tenants" ALTER COLUMN "currency" SET DEFAULT 'INR';

-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "user_code" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "delivery_challans" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "client_id" INTEGER NOT NULL,
    "challan_number" TEXT NOT NULL,
    "challan_type" TEXT NOT NULL DEFAULT 'supply',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "items" JSONB NOT NULL DEFAULT '[]',
    "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "place_of_supply" TEXT,
    "supply_type" TEXT DEFAULT 'intra',
    "transport_mode" TEXT,
    "vehicle_number" TEXT,
    "transporter_name" TEXT,
    "transporter_gstin" TEXT,
    "distance_km" INTEGER,
    "eway_bill_number" TEXT,
    "converted_to_invoice_id" INTEGER,
    "issue_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_date" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "delivery_challans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "purchase_invoices" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "supplier_id" INTEGER,
    "supplier_name" TEXT NOT NULL,
    "supplier_gstin" TEXT,
    "invoice_number" TEXT NOT NULL,
    "purchase_type" TEXT NOT NULL DEFAULT 'purchase',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "items" JSONB NOT NULL DEFAULT '[]',
    "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "place_of_supply" TEXT,
    "supply_type" TEXT DEFAULT 'intra',
    "payment_status" TEXT NOT NULL DEFAULT 'unpaid',
    "amount_paid" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "payment_method" TEXT,
    "payment_reference" TEXT,
    "eway_bill_number" TEXT,
    "invoice_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_date" TIMESTAMP(3),
    "due_date" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purchase_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "staff_members" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "role" TEXT NOT NULL DEFAULT 'staff',
    "salary" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "salary_type" TEXT NOT NULL DEFAULT 'monthly',
    "joining_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "staff_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "attendance" (
    "id" SERIAL NOT NULL,
    "staff_id" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "clock_in" TIMESTAMP(3),
    "clock_out" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'present',
    "hours_worked" DECIMAL(5,2),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "stock_transfers" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "transfer_number" TEXT NOT NULL,
    "from_outlet_id" INTEGER NOT NULL,
    "to_outlet_id" INTEGER NOT NULL,
    "from_outlet_name" TEXT NOT NULL,
    "to_outlet_name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "items" JSONB NOT NULL DEFAULT '[]',
    "total_items" INTEGER NOT NULL DEFAULT 0,
    "total_quantity" DECIMAL(15,4) NOT NULL DEFAULT 0,
    "transport_mode" TEXT,
    "vehicle_number" TEXT,
    "driver_name" TEXT,
    "notes" TEXT,
    "transfer_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_date" TIMESTAMP(3),
    "received_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "delivery_challans_challan_number_key" ON "delivery_challans"("challan_number");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_invoices_user_id_invoice_number_key" ON "purchase_invoices"("user_id", "invoice_number");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_staff_id_date_key" ON "attendance"("staff_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "stock_transfers_transfer_number_key" ON "stock_transfers"("transfer_number");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "users_user_code_key" ON "users"("user_code");

-- AddForeignKey
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_staff_id_fkey') THEN
        ALTER TABLE "attendance" ADD CONSTRAINT "attendance_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staff_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

