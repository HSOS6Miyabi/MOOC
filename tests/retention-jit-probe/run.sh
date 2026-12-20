#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "${GITHUB_REF:-}" == 'refs/heads/dot/verify-retention-jit-8b540bca' ]]
out="$PWD/retention-jit-output"
mkdir -p "$out"
image='timescale/timescaledb:2.29.1-pg18@sha256:373eb0fee9c0f8e0b4b0d4e74c7d0dd463dce05de6b49982701c4b540e94cba0'
name="sc-retention-jit-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
echo "::add-mask::$POSTGRES_PASSWORD"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run --detach --name "$name" --cpus 2 --memory 3g \
  -e POSTGRES_USER=fixture -e POSTGRES_PASSWORD -e POSTGRES_DB=retention \
  -e TIMESCALEDB_TELEMETRY=off "$image" \
  -c shared_preload_libraries=timescaledb,pg_stat_statements \
  -c pg_stat_statements.track=all -c track_io_timing=on \
  -c jit=on -c jit_above_cost=100000 -c jit_inline_above_cost=500000 \
  -c jit_optimize_above_cost=500000 -c timescaledb.telemetry_level=off >/dev/null
psql_probe() {
  docker exec -i -e PGPASSWORD="$POSTGRES_PASSWORD" "$name" \
    psql -XAtqw -h 127.0.0.1 -U fixture -d retention -v ON_ERROR_STOP=1 "$@"
}
ready=no
for ((i=0;i<60;i++)); do
  if [[ "$(psql_probe -c 'SELECT 1' 2>/dev/null)" == 1 ]]; then ready=yes; break; fi
  sleep 1
done
if [[ $ready != yes ]]; then echo 'Isolated PostgreSQL TCP readiness failed' | tee "$out/engine.txt"; exit 1; fi
psql_probe -c "SELECT version(), current_setting('jit'), current_setting('jit_provider'), pg_jit_available();" | tee "$out/engine.txt"
if [[ "$(psql_probe -c 'SELECT pg_jit_available()')" != t ]]; then
  echo 'Pinned image does not supply usable LLVM JIT; no latency test ran' | tee "$out/engine-limit.txt"
  exit 78
fi
psql_probe <<'SQL'
CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
CREATE ROLE scfixture_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT USAGE, CREATE ON SCHEMA public TO scfixture_app;
SQL
LC_ALL=C
for f in backend/migrations/*.sql; do
  { printf 'SET ROLE scfixture_app;\n'
    if grep -qx -- '-- no-transaction' "$f"; then cat "$f"; printf '\n'
    else printf 'BEGIN;\n'; cat "$f"; printf '\nCOMMIT;\n'; fi
  } | psql_probe >>"$out/migrations.txt" 
done
psql_probe -c "SELECT e.extversion FROM pg_extension e WHERE e.extname='timescaledb'" | tee -a "$out/engine.txt"
psql_probe -c 'SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$$public$$ AND proname=$$maintain_asset_retention$$' | sha256sum >"$out/function.sha256"
casefile() {
  case "$1" in
    empty) ;;
    linked) cat tests/retention-jit-probe/linked.sql ;;
    mixed) cat tests/retention-jit-probe/mixed.sql ;;
  esac
}
bench() {
  local sample="$1" state="$2" scenario="$3"
  psql_probe -c 'SELECT pg_stat_statements_reset()' >/dev/null
  {
    echo "BEGIN; SET LOCAL ROLE scfixture_app; SET LOCAL statement_timeout='25s'; SET LOCAL jit=on;"
    if [[ $state == candidate ]]; then
      echo 'ALTER FUNCTION maintain_asset_retention(bigint,bigint) SET jit TO off;'
    else
      echo 'ALTER FUNCTION maintain_asset_retention(bigint,bigint) RESET jit;'
    fi
    casefile "$scenario"
    printf '\\timing on\nSELECT maintain_asset_retention(48,30);\n\\timing off\n'
    if [[ $scenario == mixed ]]; then cat tests/retention-jit-probe/mixed-check.sql
    else cat <<'CHECK'
DO $check$ BEGIN IF EXISTS(SELECT FROM storage_deletions) THEN RAISE EXCEPTION 'unexpected deletion'; END IF; END $check$;
CHECK
    fi
    cat <<'SQL'
DO $guc$
BEGIN
  IF current_setting('jit') <> 'on' THEN
    RAISE EXCEPTION 'function setting leaked to its caller';
  END IF;
END
$guc$;
ROLLBACK;
SQL
  } | psql_probe | tee "$out/$sample-$state-$scenario.txt"
  psql_probe -c "SELECT coalesce(sum(jit_functions),0), coalesce(round(sum(jit_generation_time+jit_inlining_time+jit_optimization_time+jit_emission_time)::numeric,3),0), coalesce(round(sum(total_exec_time)::numeric,3),0) FROM pg_stat_statements WHERE query ~* '^\\s*WITH RECURSIVE (roots|protected)'" | tee "$out/$sample-$state-$scenario.jit"
}
slot=0
for mode in baseline candidate candidate baseline; do
  slot=$((slot+1))
  if (( slot % 2 )); then scenarios=(empty linked mixed); else scenarios=(mixed linked empty); fi
  for scenario in "${scenarios[@]}"; do
    bench "$slot" "$mode" "$scenario"
  done
done
python3 - "$out" <<'PY'
import json,pathlib,re,statistics,sys
d=pathlib.Path(sys.argv[1]);report={};positive=False
for scenario in ("empty","linked","mixed"):
 report[scenario]={}
 for mode in ("baseline","candidate"):
  paths=sorted(d.glob(f"*-{mode}-{scenario}.txt"))
  if len(paths)!=2:raise SystemExit("not enough paired samples")
  samples=[]
  for p in paths:
   found=re.findall(r"^Time: ([0-9.]+) ms",p.read_text(),re.M)
   if len(found)!=1:raise SystemExit("unexpected timing output")
   j,t,s=p.with_suffix(".jit").read_text().strip().split("|")
   samples.append({'ms':float(found[0]),'nested_jit_functions':int(j),'nested_jit_ms':float(t),'nested_exec_ms':float(s)})
  report[scenario][mode]={'samples':samples,'median_ms':round(statistics.median(x['ms'] for x in samples),3)}
  if mode=="candidate" and any(x["nested_jit_functions"] or x["nested_jit_ms"] for x in samples):raise SystemExit("per-function JIT setting did not apply")
  if mode=="baseline" and scenario=="mixed":positive=all(x["nested_jit_functions"]>0 and x["nested_jit_ms"]>0 for x in samples)
(d/"report.json").write_text(json.dumps(report,indent=2)+"\n")
print(json.dumps(report,indent=2))
if not positive:raise SystemExit("no measurable nested LLVM JIT on both mixed baseline samples")
PY
