"""Normal failed-job notification lifecycle in the disposable native CI database."""
import json
import os
import time
import uuid
from urllib.parse import urlparse

from integrations_http import ORIGIN, ROOT, check, request, sql


def main():
    # This diagnostic has no production mode; the workflow owns its database/API.
    db = urlparse(os.environ["DATABASE_URL"])
    api = urlparse(ROOT)
    assert db.hostname in ("127.0.0.1", "localhost") and db.path == "/smartcourse"
    assert api.hostname in ("127.0.0.1", "localhost") and api.port == 18303
    assert os.environ.get("GITHUB_ACTIONS") == "true"
    assert os.environ.get("GITHUB_REPOSITORY") == "HSOS6Miyabi/MOOC"
    assert os.environ.get("SMARTCOURSE_FAILED_ALERT_FIXTURE") == "1"
    assert sql("SELECT current_database()") == "smartcourse"
    uid, session = str(uuid.uuid4()), uuid.uuid4().hex
    ids = {key: str(uuid.uuid4()) for key in ("commit", "rollback", "disabled", "reconnect")}
    sql(f"INSERT INTO users(id,username,display_name,platform_role) VALUES ('{uid}','failed-job-fixture-{uid}','Failed job fixture','admin');"
        f"INSERT INTO sessions(token,user_id,expires_at) VALUES ('{session}','{uid}',now()+interval '1 day');")
    initial = None

    def policy():
        return request("GET", "/admin/security/policy", 200, cookie=session, origin=ORIGIN)

    def update(**changes):
        before = policy()
        after = dict(before, **changes)
        assert request("PATCH", "/admin/security/policy", 200, cookie=session, origin=ORIGIN,
                       data={"previous": before, "policy": after}) == after

    def insert(key):
        sql(f"INSERT INTO jobs(id,kind,payload,status) VALUES('{ids[key]}','judge','{{}}','failed');")

    def count(key):
        return int(sql(f"SELECT count(*) FROM security_alerts WHERE kind='job_failed' AND dedup_key LIKE '{ids[key]}:%';"))

    def wait_for(predicate, description, seconds=12):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if predicate():
                return
            time.sleep(.1)
        raise AssertionError(description)

    def queries():
        # Only counts of the exact ordinary alert scan and direct delivery; never SQL text.
        raw = sql("""SELECT json_build_array(
          COALESCE(sum(calls) FILTER(WHERE q LIKE 'insert into security_alerts%' AND q LIKE '%from jobs where id=any(%'),0),
          COALESCE(sum(calls) FILTER(WHERE q LIKE 'with batch as materialized%' AND q LIKE '%insert into security_alerts%' AND q LIKE '%from jobs%'),0),
          COALESCE(sum(calls) FILTER(WHERE q LIKE 'insert into security_alerts%' AND q LIKE '%from jobs where status=%'),0)
        ) FROM (SELECT calls, lower(regexp_replace(query,'[[:space:]]+',' ','g')) q
          FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
            AND userid=(SELECT oid FROM pg_roles WHERE rolname=current_user)) s;""")
        return json.loads(raw)

    def listener_pid():
        # Scope to the dedicated CI database and the one existing application listener.
        raw = sql("""SELECT COALESCE(json_agg(pid),'[]'::json)
          FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user AND pid<>pg_backend_pid()
            AND backend_type='client backend' AND query ILIKE 'LISTEN%smartcourse_job_event_v1%';""")
        return json.loads(raw)

    try:
        initial = policy()
        update(alerts_enabled=True, alert_failed_jobs=True)
        insert("commit")
        wait_for(lambda: count("commit") == 1, "committed failed job was not delivered")
        wait_for(lambda: queries()[0] > 0, "direct delivery query counter absent")
        check(count("commit") == 1, "committed failure delivered exactly once")
        # The duplicate event is a synthetic replay of the ordinary committed wake.
        before = queries()[0]
        sql(f"SELECT public.smartcourse_signal_scope('security_job_failed','{ids['commit']}'::uuid);")
        wait_for(lambda: queries()[0] > before, "duplicate wake was not processed")
        check(count("commit") == 1, "duplicate committed wake did not create another alert")

        before_rollback = queries()
        sql(f"BEGIN; INSERT INTO jobs(id,kind,payload,status) VALUES('{ids['rollback']}','judge','{{}}','failed'); ROLLBACK;")
        time.sleep(1)
        check(count("rollback") == 0 and queries() == before_rollback,
              "rolled-back failure produced no alert or delivery query")

        update(alert_failed_jobs=False)
        insert("disabled")
        time.sleep(1)
        check(count("disabled") == 0, "disabled ordinary failure notifications emitted no alert")
        before_reconcile = queries()[1]
        update(alert_failed_jobs=True)
        wait_for(lambda: count("disabled") == 1 and queries()[1] > before_reconcile,
                 "re-enabled policy did not reconcile committed failures")
        check(count("disabled") == 1, "re-enabling failure notification reconciled exactly once")

        wait_for(lambda: len(listener_pid()) == 1, "unique synthetic state listener unavailable")
        old = listener_pid()[0]
        before_reconcile = queries()[1]
        # Deliberately disconnect only the identified listener in this disposable fixture.
        gap = sql(f"""SELECT pg_terminate_backend({old},5000);
          SELECT count(*) FROM pg_stat_activity WHERE pid={old} AND datname=current_database();
          INSERT INTO jobs(id,kind,payload,status) VALUES('{ids['reconnect']}','judge','{{}}','failed');""").splitlines()
        assert gap[0] == "t" and gap[1] == "0", "fixture did not observe listener disconnect"
        wait_for(lambda: len(listener_pid()) == 1 and listener_pid()[0] != old and
                 queries()[1] > before_reconcile and count("reconnect") == 1,
                 "listener reconnect did not reconcile committed failure")
        check(count("reconnect") == 1, "listener reconnected and reconciled without duplicate delivery")
        # Drain any already queued wakes, then check complete legacy 60s interval.
        time.sleep(2)
        before = queries()
        time.sleep(65)
        after = queries()
        check(before == after and after[2] == 0, "no ordinary failed-job alert queries across 65 idle seconds")
        print("FAILED_JOB_ALERT_QUERY_DELTA=" + json.dumps([a-b for a,b in zip(after,before)]),flush=True)
    finally:
        if initial is not None:
            before = policy()
            request("PATCH", "/admin/security/policy", 200, cookie=session, origin=ORIGIN,
                    data={"previous": before, "policy": initial})
        for ident in ids.values():
            sql(f"DELETE FROM jobs WHERE id='{ident}'; DELETE FROM security_alerts WHERE kind='job_failed' AND dedup_key LIKE '{ident}:%';")
        # Match the existing disposable security fixture cleanup. Restrict all rows
        # to this test's newly generated actor; the actual audit constraints remain.
        sql(f"DELETE FROM sessions WHERE user_id='{uid}';"
            f"DELETE FROM audit_log WHERE actor_id='{uid}';"
            f"UPDATE system_settings SET updated_by=NULL WHERE updated_by='{uid}';"
            f"DELETE FROM users WHERE id='{uid}';")


if __name__ == "__main__":
    main()
