
DO $verify$
BEGIN
 IF EXISTS(SELECT FROM items WHERE id IN (SELECT md5('item-fixture-'||i)::uuid FROM generate_series(1,1170) i) AND (purged_at IS NOT NULL OR asset_id IS NULL)) THEN RAISE EXCEPTION 'live linked content altered'; END IF;
 IF (SELECT count(*) FROM items WHERE purged_at IS NOT NULL AND asset_id IS NULL)<>30 THEN RAISE EXCEPTION 'expected 30 content expiries'; END IF;
 IF (SELECT count(*) FROM assets WHERE path ~ '^fixture/' AND purge_after IS NULL AND recycle_at IS NULL)<>1180 THEN RAISE EXCEPTION 'expected linked and grace-protected assets'; END IF;
 IF (SELECT count(*) FROM assets WHERE path ~ '^fixture/' AND recycle_at IS NOT NULL AND purge_after>now())<>20 THEN RAISE EXCEPTION 'aged unlinked grace/recycle results differ'; END IF;
 IF (SELECT count(*) FROM storage_deletions WHERE path ~ '^fixture/')<>50 THEN RAISE EXCEPTION 'expected 30 expired-content plus 20 due unreferenced paths'; END IF;
END
$verify$;
