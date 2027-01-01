-- Integrity rules the application also enforces; the database is the last line of defence.
ALTER TABLE "StockBatch" ADD CONSTRAINT stock_not_negative CHECK (qty >= 0);
ALTER TABLE "JournalLine" ADD CONSTRAINT journal_line_sides CHECK (debit >= 0 AND credit >= 0 AND (debit = 0 OR credit = 0));
ALTER TABLE "SalesInvoice" ADD CONSTRAINT sales_not_oversettled CHECK (paid >= 0 AND credited >= 0 AND paid + credited <= total);
ALTER TABLE "PurchaseInvoice" ADD CONSTRAINT purchase_not_oversettled CHECK (paid >= 0 AND returned >= 0 AND paid + returned <= total);
ALTER TABLE "Payment" ADD CONSTRAINT payment_amounts CHECK (amount > 0 AND unallocated >= 0 AND unallocated <= amount);

-- Every journal entry must balance at commit time.
CREATE FUNCTION check_journal_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE diff numeric;
BEGIN
  SELECT COALESCE(SUM(debit) - SUM(credit), 0) INTO diff FROM "JournalLine" WHERE "entryId" = COALESCE(NEW."entryId", OLD."entryId");
  IF diff <> 0 THEN RAISE EXCEPTION 'Unbalanced journal entry %', COALESCE(NEW."entryId", OLD."entryId"); END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT OR UPDATE OR DELETE ON "JournalLine"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balance();
