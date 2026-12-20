-- no-transaction
-- Index only runs that opt into an owner and attempt scoped request identifier.
-- A missing/invalid leftover same-name index must fail loudly; do not edit the SQLx ledger.
CREATE UNIQUE INDEX CONCURRENTLY jobs_owned_run_request_idx
    ON jobs (owner_id, (payload->>'attempt_id'), (payload->>'run_request_id'))
    WHERE kind = 'java_run' AND payload ? 'run_request_id';
