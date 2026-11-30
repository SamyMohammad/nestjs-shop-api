-- Expand step: an index only adds, so the release that is still running keeps working.
-- CREATE INDEX blocks writes to the table while it builds, and it has to wait for the writes that
-- are in progress. Without a limit it would queue behind a long transaction and make every later
-- write queue behind it. After 5 s it fails instead (then see docs/migration-spikes.md).
SET lock_timeout = '5s';

-- CreateIndex
CREATE INDEX "OrderLine_orderId_idx" ON "OrderLine"("orderId");
