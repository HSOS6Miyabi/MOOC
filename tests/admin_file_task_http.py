"""Administrator file and batch job API regression against PostgreSQL."""
import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from integrations_http import check, request, sql, ORIGIN


def verify_media_state(teacher, cookie, admin_cookie):
    source, derived, processing, first, second = [str(uuid.uuid4()) for _ in range(5)]
    sql(f"""
        INSERT INTO assets(id,owner_id,name,path,media_type,state,metadata) VALUES
        ('{source}','{teacher}','Source','{source}.mp4','video/mp4','ready','{{}}'),
        ('{derived}','{teacher}','Derived','{derived}.mp4','video/mp4','ready',jsonb_build_object('source_asset_id','{source}','compatibility',true)),
        ('{processing}','{teacher}','Processing','{processing}.mp4','video/mp4','processing','{{}}');
        UPDATE assets SET metadata=jsonb_build_object('compatibility_asset_id','{derived}') WHERE id='{source}';
        INSERT INTO jobs(id,kind,payload,status,owner_id,available_at) VALUES
        ('{first}','probe',jsonb_build_object('asset_id','{processing}'),'queued','{teacher}',now()+interval '1 day'),
        ('{second}','probe',jsonb_build_object('asset_id','{processing}'),'queued','{teacher}',now()+interval '1 day');
    """)
    try:
        endpoint = f"/assets/{source}/compatibility"
        check(request("GET", endpoint, 200, cookie=cookie)["asset_id"] == derived, "valid compatibility cache is reused")
        sql(f"UPDATE assets SET recycle_at=now(),purge_after=now()+interval '1 day' WHERE id='{derived}'")
        check(request("GET", endpoint, 200, cookie=cookie)["status"] == "missing", "recycled compatibility file is not advertised as ready")
        for options in ({"compatibility": True, "encoder": "libx264", "sample_seconds": 1}, {"crf": "22"}, {"sample_seconds": 1.5}, {"encoder": False}):
            request("POST", f"/assets/{source}/encode", 400, cookie=cookie, origin=ORIGIN, data=options)
        sql(f"UPDATE assets SET recycle_at=now(),purge_after=now()+interval '1 day' WHERE id='{source}'")
        request("GET", endpoint, 404, cookie=cookie)
        def cancel(job):
            return request("POST", f"/jobs/{job}/cancel", 200, cookie=admin_cookie, origin=ORIGIN, data={})
        cancel(first)
        check(sql(f"SELECT state FROM assets WHERE id='{processing}'") == "processing", "one cancelled task does not fail an asset with another active task")
        request("POST", f"/jobs/{first}/retry", 200, cookie=admin_cookie, origin=ORIGIN, data={})
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(cancel, [first, second]))
        check(sql(f"SELECT count(*) FROM jobs WHERE id IN ('{first}','{second}') AND status='cancelled'") == "2", "both media jobs are cancelled")
        check(sql(f"SELECT state FROM assets WHERE id='{processing}'") == "failed", "last concurrent cancellation marks the file failed")
    finally:
        sql(f"""
            DELETE FROM audit_log WHERE details->>'job_id' IN ('{first}','{second}');
            DELETE FROM jobs WHERE id IN ('{first}','{second}');
            DELETE FROM assets WHERE id IN ('{source}','{derived}','{processing}');
        """)


def main():
    ids = [str(uuid.uuid4()) for _ in range(14)]
    teacher, student, collection, item, asset, history_asset, queued, failed, complete, missing, broken, deleted_class, deleted_job, processing_asset = ids
    name = "admin-file-" + asset
    tc, sc, ac = [uuid.uuid4().hex for _ in range(3)]
    sql(f"""
        INSERT INTO users(id,username,display_name,platform_role) VALUES
            ('{teacher}','files-{teacher}','File owner','teacher'),
            ('{student}','files-{student}','Student','student');
        INSERT INTO sessions(token,user_id,expires_at) VALUES
            ('{tc}','{teacher}',now()+interval '1 hour'),
            ('{sc}','{student}',now()+interval '1 hour');
        INSERT INTO sessions(token,user_id,expires_at)
            SELECT '{ac}',id,now()+interval '1 hour' FROM users WHERE username='admin';
        INSERT INTO classes(id,owner_id,name,archived,deleted_at) VALUES ('{deleted_class}','{teacher}','Deleted class',true,now());
        INSERT INTO collections(id,owner_id,kind,name) VALUES ('{collection}','{teacher}','course','File test course');
        INSERT INTO assets(id,owner_id,name,path,media_type,size) VALUES
            ('{asset}','{teacher}','{name}','{asset}.pdf','application/pdf',42),
            ('{history_asset}','{teacher}','Historical image','{history_asset}.avif','image/avif',12);
        INSERT INTO assets(id,owner_id,name,path,media_type,size,state) VALUES
            ('{processing_asset}','{teacher}','Processing document','{processing_asset}.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document',42,'processing');
        INSERT INTO items(id,collection_id,title,kind,asset_id) VALUES
            ('{item}','{collection}','File test content','document','{asset}');
        INSERT INTO item_revisions(item_id,revision,asset_id,body_markdown,snapshot)
            VALUES ('{item}',1,'{history_asset}','History','{{"title":"Previous title"}}');
        INSERT INTO jobs(id,kind,payload,status,owner_id,available_at) VALUES
            ('{queued}','probe','{{"asset_id":"{processing_asset}"}}','queued','{teacher}',now()+interval '1 day'),
            ('{failed}','probe','{{"asset_id":"{asset}"}}','failed','{teacher}',now()+interval '1 day'),
            ('{complete}','probe','{{}}','completed','{teacher}',now()+interval '1 day'),
            ('{broken}','probe','{{"asset_id":"{missing}"}}','failed','{teacher}',now()+interval '1 day');
        INSERT INTO jobs(id,kind,payload,status,owner_id,class_id,available_at) VALUES
            ('{deleted_job}','judge','{{}}','queued','{teacher}','{deleted_class}',now()+interval '1 day');
    """)
    try:
        for cookie in (tc, sc):
            request("GET", "/admin/files", 403, cookie=cookie)
            request("GET", "/admin/files/" + asset, 403, cookie=cookie)
            request("PATCH", "/admin/files/" + asset, 403, cookie=cookie, origin=ORIGIN,
                    data={"name": "changed", "expected_name": name})
            request("POST", "/admin/jobs/batch", 403, cookie=cookie, origin=ORIGIN,
                    data={"ids": [queued], "action": "cancel"})
            request("GET", "/admin/maintenance", 403, cookie=cookie)
        request("GET", "/admin/files", 401)
        page = request("GET", "/admin/files?search=" + asset + "&state=ready&media=application%2F&provider=local", 200, cookie=ac)
        check(page["total"] == 1 and page["items"][0]["id"] == asset, "combined file search and filters")
        check(any(p["id"] == "local" for p in page["providers"]), "available storage providers")
        check(request("GET", "/admin/files?search=" + asset + "&media=image%2F", 200, cookie=ac)["total"] == 0, "media mismatch excluded")
        current = request("GET", "/admin/files/" + asset, 200, cookie=ac)
        check(current["file"]["owner_id"] == teacher and current["file"]["size"] == 42, "file detail")
        check(current["file"]["preview_ready"] and current["file"]["download_ready"], "original PDF is previewable and downloadable")
        check(any(r["kind"] == "item" and r["id"] == item and r["scope"] == "File test course" for r in current["references"]), "current teaching reference and collection")
        history = request("GET", "/admin/files/" + history_asset, 200, cookie=ac)
        check(any(r["kind"] == "item_history" and r["id"] == item and r["revision"] == 1 and r["title"] == "Previous title" and r["scope"] == "File test course" for r in history["references"]), "historical reference")
        check(request("GET", "/admin/files/" + history_asset + "?reference_page=2", 200, cookie=ac)["references"] == [], "reference pagination")
        for invalid_name in ("../unsafe", ".", "..", "文" * 86):
            request("PATCH", "/admin/files/" + asset, 400, cookie=ac, origin=ORIGIN, data={"name": invalid_name, "expected_name": name})
        request("PATCH", "/admin/files/" + asset, 200, cookie=ac, origin=ORIGIN, data={"name": name + ".renamed", "expected_name": name})
        request("PATCH", "/admin/files/" + asset, 400, cookie=ac, origin=ORIGIN, data={"name": "stale", "expected_name": name})
        check(sql(f"SELECT name FROM assets WHERE id='{asset}'") == name + ".renamed", "rename and optimistic concurrency")
        sql(f"UPDATE jobs SET created_at=now()-interval '10 minutes',updated_at=now()-interval '10 minutes' WHERE id='{queued}'")
        waiting = request("GET", "/jobs/" + queued, 200, cookie=tc)
        check(waiting["queue_ms"] >= 600_000 and waiting["execution_ms"] is None, "queued job reports elapsed waiting time")
        request("GET", "/admin/maintenance", 200, cookie=ac)
        request("POST", "/admin/jobs/batch", 400, cookie=ac, origin=ORIGIN, data={"ids": [], "action": "cancel"})
        cancelled = request("POST", "/admin/jobs/batch", 200, cookie=ac, origin=ORIGIN,
                            data={"ids": [queued, queued, complete, missing], "action": "cancel"})
        check(cancelled["succeeded"] == 1 and cancelled["failed"] == 2, "partial cancellation and duplicate IDs")
        check(sql(f"SELECT status FROM jobs WHERE id='{queued}'") == "cancelled", "cancelled state persisted")
        check(sql(f"SELECT state FROM assets WHERE id='{processing_asset}'") == "failed", "cancelled media file stops showing processing")
        request("GET", "/jobs/" + deleted_job, 200, cookie=ac)
        orphan_cancel = request("POST", "/admin/jobs/batch", 200, cookie=ac, origin=ORIGIN,
                                data={"ids": [deleted_job], "action": "cancel"})
        check(orphan_cancel["succeeded"] == 1, "administrator can cancel a task in a deleted class")
        orphan_retry = request("POST", "/admin/jobs/batch", 200, cookie=ac, origin=ORIGIN,
                               data={"ids": [deleted_job], "action": "retry"})
        check(orphan_retry["failed"] == 1, "cannot retry a task in a deleted class")
        retried = request("POST", "/admin/jobs/batch", 200, cookie=ac, origin=ORIGIN,
                         data={"ids": [queued, failed, complete, broken], "action": "retry"})
        check(retried["succeeded"] == 2 and retried["failed"] == 2, "partial retry and missing source protection")
        check(sql(f"SELECT count(*) FROM jobs WHERE id IN ('{queued}','{failed}') AND status='queued' AND tries=0") == "2", "retry resets job state")
        check(sql(f"SELECT state FROM assets WHERE id='{processing_asset}'") == "processing", "retry restores processing state")
        check(sql(f"SELECT count(*) FROM audit_log WHERE action IN ('job_cancelled','job_retried') AND details->>'job_id' IN ('{queued}','{failed}')") == "3", "per-task audit records")
        check(sql(f"SELECT count(*) FROM audit_log WHERE action='admin_file_renamed' AND details->>'asset_id'='{asset}'") == "1", "rename audit record")
        verify_media_state(teacher, tc, ac)
    finally:
        sql(f"""
            DELETE FROM audit_log WHERE details->>'job_id' IN ('{queued}','{failed}','{complete}','{broken}','{deleted_job}') OR details->>'asset_id'='{asset}';
            DELETE FROM jobs WHERE id IN ('{queued}','{failed}','{complete}','{broken}','{deleted_job}');
            DELETE FROM classes WHERE id='{deleted_class}';
            DELETE FROM item_revisions WHERE item_id='{item}';
            DELETE FROM items WHERE id='{item}';
            DELETE FROM collections WHERE id='{collection}';
            DELETE FROM assets WHERE id IN ('{asset}','{history_asset}','{processing_asset}');
            DELETE FROM sessions WHERE token IN ('{ac}','{tc}','{sc}');
            DELETE FROM users WHERE id IN ('{teacher}','{student}');
        """)


if __name__ == "__main__":
    main()
