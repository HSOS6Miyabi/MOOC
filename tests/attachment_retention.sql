-- Run against a freshly migrated PostgreSQL database. All fixtures are rolled back.
BEGIN;
-- Acquire the maintenance locks before inserting fixtures so PostgreSQL background
-- maintenance cannot interrupt the NOWAIT operation during the test.
SET LOCAL lock_timeout = '30s';
LOCK TABLE collections, items, item_revisions, item_images, item_revision_images,
    comments, comment_images, question_bank, assessments, attempts, uploads,
    storage_uploads, jobs, assets, teaching_drafts, class_faq,
    ai_conversations, ai_messages, system_settings IN EXCLUSIVE MODE;
DO $$
DECLARE
    v_avatar uuid := gen_random_uuid();
    v_template uuid := gen_random_uuid();
    v_template_asset uuid := gen_random_uuid();
    v_owner uuid := gen_random_uuid();
    v_student uuid := gen_random_uuid();
    v_class uuid := gen_random_uuid();
    v_collection uuid := gen_random_uuid();
    v_live_collection uuid := gen_random_uuid();
    v_item uuid := gen_random_uuid();
    v_live_item uuid := gen_random_uuid();
    v_comment uuid := gen_random_uuid();
    v_reply uuid := gen_random_uuid();
    v_leaf uuid := gen_random_uuid();
    v_exam uuid := gen_random_uuid();
    v_attempt uuid := gen_random_uuid();
    v_question uuid := gen_random_uuid();
    v_faq uuid := gen_random_uuid();
    v_draft uuid := gen_random_uuid();
    v_chat uuid := gen_random_uuid();
    v_shared uuid := gen_random_uuid();
    v_file uuid := gen_random_uuid();
    v_subtitle uuid := gen_random_uuid();
    v_image uuid := gen_random_uuid();
    v_revision uuid := gen_random_uuid();
    v_comment_image uuid := gen_random_uuid();
    v_exam_file uuid := gen_random_uuid();
    v_attempt_file uuid := gen_random_uuid();
    v_bank_file uuid := gen_random_uuid();
    v_faq_file uuid := gen_random_uuid();
    v_draft_file uuid := gen_random_uuid();
    v_chat_file uuid := gen_random_uuid();
    v_source uuid := gen_random_uuid();
    v_compatible uuid := gen_random_uuid();
    v_orphan uuid := gen_random_uuid();
    v_job_file uuid := gen_random_uuid();
    v_new uuid := gen_random_uuid();
    v_upload_file uuid := gen_random_uuid();
    v_path_alias uuid := gen_random_uuid();
    v_held_asset uuid := gen_random_uuid();
    v_reused_asset uuid := gen_random_uuid();
    v_held_upload uuid := gen_random_uuid();
    v_reused_upload uuid := gen_random_uuid();
    v_assets uuid[];
    v_expired uuid[];
    v_questions jsonb;
    v_now timestamptz := now();
BEGIN
    INSERT INTO users(id,username,display_name,platform_role)
    VALUES (v_owner,'retention-teacher','Retention teacher','teacher'),
           (v_student,'retention-student','Retention student','student');
    INSERT INTO classes(id,owner_id,name) VALUES(v_class,v_owner,'Retention class');
    INSERT INTO members(class_id,user_id,role) VALUES(v_class,v_owner,'teacher'),(v_class,v_student,'student');
    INSERT INTO collections(id,owner_id,kind,name,published)
    VALUES(v_collection,v_owner,'resource','Deleted collection',true),
          (v_live_collection,v_owner,'course','Live collection',true);
    INSERT INTO class_collections(class_id,collection_id)
    VALUES(v_class,v_collection),(v_class,v_live_collection);

    v_assets := ARRAY[v_shared,v_file,v_subtitle,v_image,v_revision,v_comment_image,
        v_exam_file,v_attempt_file,v_bank_file,v_faq_file,v_draft_file,v_chat_file,
        v_source,v_compatible,v_orphan,v_job_file,v_new,v_upload_file,v_path_alias];
    INSERT INTO assets(id,owner_id,name,path,preview_path,media_type,state,created_at)
    SELECT a,v_owner,a::text,'retention/'||a::text,
        CASE WHEN a=v_file THEN 's3/provider/preview.pdf' END,
        'text/plain','ready',CASE WHEN a=v_new THEN v_now ELSE v_now-interval '100 days' END
    FROM unnest(v_assets) AS a;
    UPDATE assets SET path='s3/provider/'||id::text WHERE id=v_file;
    UPDATE assets SET path=(SELECT path FROM assets WHERE id=v_shared) WHERE id=v_path_alias;
    UPDATE assets SET metadata=jsonb_build_object('compatibility_asset_id',v_compatible) WHERE id=v_source;
    UPDATE assets SET metadata=jsonb_build_object('source_asset_id',v_source) WHERE id=v_compatible;
    UPDATE assets SET state='processing' WHERE id=v_job_file;
    INSERT INTO jobs(id,kind,payload,owner_id) VALUES(gen_random_uuid(),'document',jsonb_build_object('asset_id',v_job_file),v_owner);
    INSERT INTO uploads(id,owner_id,name,size,chunk_size,chunks,state,asset_id)
    VALUES(gen_random_uuid(),v_owner,'upload',1,1,1,'completed',v_upload_file);

    INSERT INTO items(id,collection_id,title,kind,asset_id,subtitle_asset_id,body_markdown)
    VALUES(v_item,v_collection,'Deleted item','file',v_file,v_subtitle,'[Shared](/api/v1/assets/'||v_shared::text||')'),
          (v_live_item,v_live_collection,'Live item','file',v_shared,NULL,'');
    INSERT INTO item_images(item_id,asset_id) VALUES(v_item,v_image);
    INSERT INTO item_revisions(item_id,revision,asset_id,body_markdown,snapshot)
    VALUES(v_item,1,v_revision,'',jsonb_build_object('subtitle_asset_id',v_subtitle));
    INSERT INTO item_revision_images(item_id,revision,asset_id) VALUES(v_item,1,v_image);
    INSERT INTO comments(id,class_id,author_id,body,target_kind)
    VALUES(v_comment,v_class,v_student,'Deleted comment','class');
    INSERT INTO comment_images(comment_id,asset_id) VALUES(v_comment,v_comment_image);
    INSERT INTO comments(id,class_id,author_id,body,target_kind,deleted,deleted_at)
    VALUES(v_leaf,v_class,v_student,'Expired standalone comment','class',true,v_now-interval '91 days');
    INSERT INTO comments(id,class_id,author_id,parent_id,body,target_kind)
    VALUES(v_reply,v_class,v_student,v_comment,'Retained reply','class');

    v_questions := jsonb_build_array(jsonb_build_object('id','q','attachments',jsonb_build_array(
        jsonb_build_object('id',v_exam_file),jsonb_build_object('id',v_attempt_file))));
    INSERT INTO assessments(id,class_id,title,mode,questions)
    VALUES(v_exam,v_class,'Deleted exam','exam',v_questions);
    INSERT INTO attempts(id,assessment_id,user_id,status,questions,deadline,session_token)
    VALUES(v_attempt,v_exam,v_student,'submitted',jsonb_build_array(jsonb_build_object('id','q','attachments',
        jsonb_build_array(jsonb_build_object('id',v_attempt_file)))),v_now,'retention-test');
    INSERT INTO question_bank(id,class_id,spec)
    VALUES(v_question,v_class,jsonb_build_object('prompt','Deleted question','attachments',
        jsonb_build_array(jsonb_build_object('id',v_bank_file))));
    INSERT INTO class_faq(id,class_id,question,answer)
    VALUES(v_faq,v_class,'Deleted FAQ','[File](/api/v1/assets/'||v_faq_file::text||')');
    INSERT INTO teaching_drafts(id,class_id,author_id,kind,title,body)
    VALUES(v_draft,v_class,v_owner,'lesson','Deleted draft','![File](/api/v1/assets/'||v_draft_file::text||')');
    INSERT INTO ai_conversations(id,user_id,class_id,title) VALUES(v_chat,v_student,v_class,'Deleted chat');
    INSERT INTO ai_messages(id,conversation_id,role,content)
    VALUES(gen_random_uuid(),v_chat,'user','[File](/api/v1/assets/'||v_chat_file::text||')');

    UPDATE collections SET deleted=true WHERE id=v_collection;
    UPDATE collections SET deleted_at=v_now-interval '89 days' WHERE id=v_collection;
    UPDATE comments SET deleted=true WHERE id=v_comment;
    UPDATE comments SET deleted_at=v_now-interval '89 days' WHERE id=v_comment;
    UPDATE assessments SET deleted=true WHERE id=v_exam;
    UPDATE assessments SET deleted_at=v_now-interval '89 days' WHERE id=v_exam;
    UPDATE question_bank SET deleted_at=v_now-interval '89 days' WHERE id=v_question;
    UPDATE class_faq SET deleted_at=v_now-interval '89 days' WHERE id=v_faq;
    UPDATE teaching_drafts SET deleted_at=v_now-interval '89 days' WHERE id=v_draft;
    UPDATE ai_conversations SET deleted_at=v_now-interval '89 days' WHERE id=v_chat;
    PERFORM maintain_asset_retention(24,90);

    IF EXISTS(SELECT 1 FROM assets WHERE id=ANY(ARRAY[v_shared,v_file,v_subtitle,v_image,v_revision,
        v_comment_image,v_exam_file,v_attempt_file,v_bank_file,v_faq_file,v_draft_file,v_chat_file,
        v_job_file,v_new,v_upload_file]) AND recycle_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Live, recoverable, historical or in-flight references must protect their assets';
    END IF;
    IF (SELECT count(*) FROM content_recycle_entries WHERE id=ANY(ARRAY[
        v_collection,v_comment,v_exam,v_question,v_faq,v_draft,v_chat]))<>7 THEN
        RAISE EXCEPTION 'All recoverable content types must appear before the retention cutoff';
    END IF;
    IF (SELECT count(*) FROM assets WHERE id=ANY(ARRAY[v_source,v_compatible,v_orphan,v_path_alias]) AND recycle_at IS NOT NULL)<>4 THEN
        RAISE EXCEPTION 'Unreachable cyclic assets and orphan uploads must enter the recycle bin';
    END IF;

    -- Restore a comment and a media dependency tree. The restored files receive a fresh association grace period.
    UPDATE comments SET deleted=false WHERE id=v_comment;
    IF NOT restore_asset_tree(v_source,v_owner,false) THEN RAISE EXCEPTION 'Asset restoration failed'; END IF;
    IF restore_asset_tree(v_orphan,v_student,false) THEN RAISE EXCEPTION 'Unauthorized asset restoration succeeded'; END IF;
    PERFORM maintain_asset_retention(24,90);
    IF EXISTS(SELECT 1 FROM assets WHERE id=ANY(ARRAY[v_source,v_compatible,v_comment_image]) AND recycle_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Restoration must retain attachments and media dependencies';
    END IF;
    IF EXISTS(SELECT 1 FROM content_recycle_entries WHERE id=v_comment) THEN RAISE EXCEPTION 'Restored comment still appears in recycle bin'; END IF;

    -- A stale concurrent attachment validation must not introduce a recycled reference.
    BEGIN
        INSERT INTO item_images(item_id,asset_id) VALUES(v_live_item,v_orphan);
        RAISE EXCEPTION 'Expected rejected recycled attachment';
    EXCEPTION WHEN SQLSTATE 'MO002' THEN NULL;
    END;
    BEGIN
        INSERT INTO question_bank(id,class_id,spec)
        VALUES(gen_random_uuid(),v_class,jsonb_build_object('attachments',jsonb_build_array(jsonb_build_object('id',v_orphan))));
        RAISE EXCEPTION 'Expected rejected recycled JSON attachment';
    EXCEPTION WHEN SQLSTATE 'MO002' THEN NULL;
    END;

    -- Move the previously restored comment back to the recycle bin and advance past the retention cutoff.
    UPDATE comments SET deleted=true WHERE id=v_comment;
    UPDATE comments SET deleted_at=v_now-interval '91 days' WHERE id=v_comment;
    UPDATE collections SET deleted_at=v_now-interval '91 days' WHERE id=v_collection;
    UPDATE assessments SET deleted_at=v_now-interval '91 days' WHERE id=v_exam;
    UPDATE question_bank SET deleted_at=v_now-interval '91 days' WHERE id=v_question;
    UPDATE class_faq SET deleted_at=v_now-interval '91 days' WHERE id=v_faq;
    UPDATE teaching_drafts SET deleted_at=v_now-interval '91 days' WHERE id=v_draft;
    UPDATE ai_conversations SET deleted_at=v_now-interval '91 days' WHERE id=v_chat;
    UPDATE assets SET retention_grace_at=v_now-interval '100 days',recycle_at=v_now-interval '91 days',
        purge_after=v_now-interval '1 day' WHERE id=ANY(ARRAY[v_source,v_compatible,v_orphan,v_path_alias]);
    PERFORM maintain_asset_retention(24,90);

    v_expired := ARRAY[v_file,v_subtitle,v_image,v_revision,v_comment_image,v_exam_file,v_bank_file,
        v_faq_file,v_draft_file,v_chat_file,v_source,v_compatible,v_orphan,v_path_alias];
    IF EXISTS(SELECT 1 FROM assets WHERE id=ANY(v_expired)) THEN
        RAISE EXCEPTION 'Expired unreferenced assets must be removed in the same sweep';
    END IF;
    IF (SELECT count(*) FROM assets WHERE id=ANY(ARRAY[v_shared,v_attempt_file,v_job_file,v_new,v_upload_file]))<>5 THEN
        RAISE EXCEPTION 'Shared, historical, active-job and upload assets must survive expiry';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM storage_deletions WHERE path='s3/provider/'||v_file::text)
        OR NOT EXISTS(SELECT 1 FROM storage_deletions WHERE path='s3/provider/preview.pdf') THEN
        RAISE EXCEPTION 'The original and preview must be queued for storage deletion';
    END IF;
    IF EXISTS(SELECT 1 FROM storage_deletions WHERE path='retention/'||v_shared::text) THEN
        RAISE EXCEPTION 'A storage path still referenced by another asset must be retained';
    END IF;
    IF EXISTS(SELECT 1 FROM content_recycle_entries WHERE id=ANY(ARRAY[
        v_collection,v_item,v_comment,v_exam,v_question,v_faq,v_draft,v_chat])) THEN
        RAISE EXCEPTION 'Expired content must no longer appear in the recycle bin';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM comments WHERE id=v_reply AND parent_id=v_comment AND NOT deleted) THEN
        RAISE EXCEPTION 'Deleting a parent comment must preserve its active replies';
    END IF;
    IF EXISTS(SELECT 1 FROM comments WHERE id=v_leaf) THEN
        RAISE EXCEPTION 'An expired standalone comment must be removed';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM ai_messages WHERE conversation_id=v_chat AND role='user')
        OR EXISTS(SELECT 1 FROM ai_messages WHERE conversation_id=v_chat
            AND (content<>'' OR sources<>'[]' OR context<>'{}')) THEN
        RAISE EXCEPTION 'Expiry must erase conversation contents and preserve request statistics';
    END IF;
    IF EXISTS(SELECT 1 FROM item_revisions WHERE item_id=v_item)
        OR EXISTS(SELECT 1 FROM item_revision_images WHERE item_id=v_item)
        OR EXISTS(SELECT 1 FROM item_images WHERE item_id=v_item) THEN
        RAISE EXCEPTION 'Expired collection descendants must release all revision references';
    END IF;
    BEGIN
        UPDATE collections SET deleted=false WHERE id=v_collection;
        RAISE EXCEPTION 'Expected rejected expired content restoration';
    EXCEPTION WHEN SQLSTATE 'MO001' THEN NULL;
    END;

    -- Temporary upload references defer physical removal without renewing expired content.
    INSERT INTO assets(id,owner_id,name,path,media_type,state,created_at)
    VALUES(v_held_asset,v_owner,'Held attachment','retention/'||v_held_asset::text,'text/plain','ready',v_now-interval '100 days'),
          (v_reused_asset,v_owner,'Reused attachment','retention/'||v_reused_asset::text,'text/plain','ready',v_now-interval '100 days');
    INSERT INTO items(id,collection_id,title,kind,asset_id,deleted,deleted_at)
    VALUES(gen_random_uuid(),v_live_collection,'Expired held item','file',v_held_asset,true,v_now-interval '91 days'),
          (gen_random_uuid(),v_live_collection,'Expired reusable item','file',v_reused_asset,true,v_now-interval '91 days');
    INSERT INTO uploads(id,owner_id,name,size,chunk_size,chunks,state,asset_id)
    VALUES(v_held_upload,v_owner,'Held upload',1,1,1,'completed',v_held_asset),
          (v_reused_upload,v_owner,'Reusable upload',1,1,1,'completed',v_reused_asset);
    PERFORM maintain_asset_retention(24,90);
    IF (SELECT count(*) FROM assets WHERE id=ANY(ARRAY[v_held_asset,v_reused_asset])
        AND recycle_at IS NULL AND retention_content_expired)<>2 THEN
        RAISE EXCEPTION 'Temporary upload references must protect expired content attachments';
    END IF;
    INSERT INTO items(id,collection_id,title,kind,asset_id)
    VALUES(gen_random_uuid(),v_live_collection,'Reused attachment','file',v_reused_asset);
    DELETE FROM uploads WHERE id=ANY(ARRAY[v_held_upload,v_reused_upload]);
    PERFORM maintain_asset_retention(24,90);
    IF EXISTS(SELECT 1 FROM assets WHERE id=v_held_asset)
        OR NOT EXISTS(SELECT 1 FROM storage_deletions WHERE path='retention/'||v_held_asset::text) THEN
        RAISE EXCEPTION 'Expired content attachments must be removed when their final temporary reference ends';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM assets WHERE id=v_reused_asset AND recycle_at IS NULL AND NOT retention_content_expired) THEN
        RAISE EXCEPTION 'A new content reference must retain its attachment and reset expiry eligibility';
    END IF;

    -- A shorter administrator setting applies to existing recycle entries.
    UPDATE assets SET recycle_at=v_now-interval '2 days',purge_after=v_now+interval '88 days'
        WHERE id=v_new;
    PERFORM maintain_asset_retention(24,1);
    IF EXISTS(SELECT 1 FROM assets WHERE id=v_new) THEN
        RAISE EXCEPTION 'Changing the administrator retention period must update existing expiry';
    END IF;
    -- Course templates and avatars both protect their independent attachment references.
    INSERT INTO course_templates(id,owner_id,name,snapshot) VALUES(v_template,v_owner,'Retention template','{}');
    INSERT INTO assets(id,owner_id,name,path,media_type,state,created_at)
    VALUES(v_template_asset,v_owner,'Template attachment','retention/'||v_template_asset::text,'text/plain','ready',v_now-interval '100 days');
    INSERT INTO course_template_assets(template_id,asset_id) VALUES(v_template,v_template_asset);
    PERFORM maintain_asset_retention(24,90);
    IF NOT EXISTS(SELECT 1 FROM assets WHERE id=v_template_asset AND recycle_at IS NULL) THEN
        RAISE EXCEPTION 'Course template attachments must be retained alongside avatars';
    END IF;
    -- A current user avatar remains a live attachment, and replacing it releases its reference.
    INSERT INTO assets(id,owner_id,name,path,media_type,state,metadata,created_at)
    VALUES(v_avatar,v_student,'avatar.avif','retention/'||v_avatar::text,'image/avif','ready','{"purpose":"user_avatar"}',v_now-interval '100 days');
    UPDATE users SET avatar_asset_id=v_avatar WHERE id=v_student;
    PERFORM maintain_asset_retention(24,90);
    IF NOT EXISTS(SELECT 1 FROM assets WHERE id=v_avatar AND recycle_at IS NULL) THEN
        RAISE EXCEPTION 'Current avatar must be retained';
    END IF;
    UPDATE users SET avatar_asset_id=NULL WHERE id=v_student;
    PERFORM maintain_asset_retention(24,90);
    IF NOT EXISTS(SELECT 1 FROM assets WHERE id=v_avatar AND recycle_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Detached avatar must enter the attachment recycle lifecycle';
    END IF;
    RAISE NOTICE 'Recycle retention: shared references, history, expiry, restoration, permissions, dependencies and deletion queue passed';
END;
$$;
ROLLBACK;

BEGIN;
-- Acquire the maintenance locks before inserting fixtures so PostgreSQL background
-- maintenance cannot interrupt the NOWAIT operation during the test.
SET LOCAL lock_timeout = '30s';
LOCK TABLE collections, items, item_revisions, item_images, item_revision_images,
    comments, comment_images, question_bank, assessments, attempts, uploads,
    storage_uploads, jobs, assets, teaching_drafts, class_faq,
    ai_conversations, ai_messages, system_settings IN EXCLUSIVE MODE;
DO $$
DECLARE
    v_admin uuid := gen_random_uuid();
    v_teacher uuid := gen_random_uuid();
    v_student uuid := gen_random_uuid();
    v_other uuid := gen_random_uuid();
    v_class uuid;
    v_copy uuid;
    v_org uuid;
    v_year uuid;
    v_term uuid;
    v_assessment uuid := gen_random_uuid();
    v_asset_collection uuid := gen_random_uuid();
    v_result jsonb;
    v_joined timestamptz;
BEGIN
    INSERT INTO users(id,username,display_name,platform_role) VALUES
        (v_admin,'academic-test-admin','Admin','admin'),
        (v_teacher,'academic-test-teacher','Teacher','teacher'),
        (v_student,'academic-test-student','Student','student'),
        (v_other,'academic-test-other','Other','teacher');
    v_result := management_command(v_admin,'catalog',NULL,'{"kind":"college","name":"Academic test"}');
    v_org := (v_result->'ids'->>0)::uuid;
    v_result := management_command(v_admin,'catalog',NULL,'{"kind":"year","name":"Academic test year","starts_on":"2098-01-01","ends_on":"2098-12-31"}');
    v_year := (v_result->'ids'->>0)::uuid;
    v_result := management_command(v_admin,'catalog',NULL,jsonb_build_object('kind','term','name','Term','parent_id',v_year,'starts_on','2098-01-01','ends_on','2098-06-30'));
    v_term := (v_result->'ids'->>0)::uuid;
    BEGIN
        PERFORM management_command(v_admin,'user_import',NULL,'{"rows":[{"username":"academic-test-import","display_name":"Import"},{"username":"academic-test-import","display_name":"Duplicate"}]}');
        RAISE EXCEPTION 'Duplicate user import should fail';
    EXCEPTION WHEN SQLSTATE 'MO003' THEN NULL;
    END;
    IF EXISTS(SELECT 1 FROM users WHERE username='academic-test-import') THEN RAISE EXCEPTION 'Import must roll back'; END IF;
    PERFORM management_command(v_admin,'user_import',NULL,'{"rows":[{"username":"academic-test-import","display_name":"Import","student_no":"001"}]}');
    PERFORM management_command(v_admin,'user_bulk',NULL,jsonb_build_object('user_ids',jsonb_build_array(v_student),'organization_id',v_org,'enabled',false,'confirm_accounts',jsonb_build_array(jsonb_build_object('id',v_student,'username','academic-test-student','expected_role','student','expected_enabled',true))));
    IF EXISTS(SELECT 1 FROM users WHERE id=v_student AND enabled) THEN RAISE EXCEPTION 'Account disable failed'; END IF;
    PERFORM management_command(v_admin,'user_bulk',NULL,jsonb_build_object('user_ids',jsonb_build_array(v_student),'enabled',true,'confirm_accounts',jsonb_build_array(jsonb_build_object('id',v_student,'username','academic-test-student','expected_role','student','expected_enabled',false))));
    v_result := management_command(v_teacher,'classes_bulk',NULL,jsonb_build_object('rows',jsonb_build_array(jsonb_build_object('name','Academic class','period_id',v_term,'organization_id',v_org))));
    v_class := (v_result->'ids'->>0)::uuid;
    PERFORM management_command(v_teacher,'members_bulk',v_class,'{"rows":[{"username":"academic-test-student","status":"pending"}]}');
    PERFORM management_command(v_teacher,'members_bulk',v_class,'{"rows":[{"username":"academic-test-student","status":"active","approve_only":true}]}');
    SELECT joined_at INTO v_joined FROM members WHERE class_id=v_class AND user_id=v_student;
    INSERT INTO collections(id,owner_id,kind,name,published) VALUES(v_asset_collection,v_teacher,'course','Shared course',true);
    INSERT INTO class_collections(class_id,collection_id) VALUES(v_class,v_asset_collection);
    INSERT INTO question_bank(id,class_id,spec) VALUES(gen_random_uuid(),v_class,'{"prompt":"Question"}');
    INSERT INTO assessments(id,class_id,title,mode,config,questions,published) VALUES
        (v_assessment,v_class,'Homework','homework','{"score_policy":"highest"}','[{"id":"q","points":10}]',true);
    INSERT INTO attempts(id,assessment_id,user_id,status,questions,score,deadline,submitted_at,session_token) VALUES
        (gen_random_uuid(),v_assessment,v_student,'graded','[{"id":"q","points":10}]',9,now(),now()-interval '1 hour','academic-test'),
        (gen_random_uuid(),v_assessment,v_student,'graded','[{"id":"q","points":10}]',5,now(),now(),'academic-test');
    v_result := class_gradebook(v_class);
    IF (v_result->'students'->0->>'total_score')::double precision IS DISTINCT FROM 9.0 THEN RAISE EXCEPTION 'Gradebook must choose highest grade: %',v_result; END IF;
    v_result := management_command(v_teacher,'class_copy',v_class,jsonb_build_object('name','Academic copy','period_id',v_term));
    v_copy := (v_result->'ids'->>0)::uuid;
    IF NOT EXISTS(SELECT 1 FROM assessments WHERE class_id=v_copy AND NOT published)
        OR NOT EXISTS(SELECT 1 FROM question_bank WHERE class_id=v_copy)
        OR EXISTS(SELECT 1 FROM members WHERE class_id=v_copy AND role='student') THEN
        RAISE EXCEPTION 'Class copy must retain teaching content, not students';
    END IF;
    PERFORM management_command(v_teacher,'class_transfer',v_class,'{"username":"academic-test-other"}');
    PERFORM management_command(v_teacher,'collection_transfer',v_asset_collection,'{"username":"academic-test-other","retain_collaboration":true}');
    BEGIN
        PERFORM management_command(v_teacher,'class_delete',v_class,'{}');
        RAISE EXCEPTION 'Former owner should not delete the class';
    EXCEPTION WHEN SQLSTATE 'MO004' THEN NULL;
    END;
    PERFORM management_command(v_other,'class_delete',v_class,'{}');
    IF EXISTS(SELECT 1 FROM members WHERE class_id=v_class AND status='active') THEN RAISE EXCEPTION 'Deleted class must disable member access'; END IF;
    IF NOT EXISTS(SELECT 1 FROM content_recycle_entries WHERE kind='class' AND id=v_class) THEN RAISE EXCEPTION 'Class must appear in recycle bin'; END IF;
    IF restore_teaching_class(v_class,v_teacher,false) OR NOT restore_teaching_class(v_class,v_other,false) THEN RAISE EXCEPTION 'Class restoration permissions failed'; END IF;
    IF NOT EXISTS(SELECT 1 FROM members WHERE class_id=v_class AND user_id=v_student AND status='active' AND joined_at=v_joined) THEN RAISE EXCEPTION 'Restoration must retain original membership'; END IF;
    PERFORM management_command(v_other,'class_delete',v_class,'{}');
    UPDATE classes SET deleted_at=now()-interval '91 days' WHERE id=v_class;
    PERFORM maintain_class_retention(90);
    PERFORM maintain_asset_retention(24,90);
    IF NOT EXISTS(SELECT 1 FROM classes WHERE id=v_class AND purged_at IS NOT NULL) OR restore_teaching_class(v_class,v_other,false) THEN RAISE EXCEPTION 'Expired teaching class cannot be restored'; END IF;
    IF NOT EXISTS(SELECT 1 FROM class_collections WHERE class_id=v_copy AND collection_id=v_asset_collection) THEN RAISE EXCEPTION 'Shared collection association must be preserved'; END IF;
    RAISE NOTICE 'Academic administration: catalog, atomic import, bulk users, members, gradebook, copy, ownership, recycle and expiry passed';
END;
$$;
ROLLBACK;


-- Advanced administration uses the same transactional retention rules.
BEGIN;
-- Acquire the maintenance locks before inserting fixtures so PostgreSQL background
-- maintenance cannot interrupt the NOWAIT operation during the test.
SET LOCAL lock_timeout = '30s';
LOCK TABLE collections, items, item_revisions, item_images, item_revision_images,
    comments, comment_images, question_bank, assessments, attempts, uploads,
    storage_uploads, jobs, assets, teaching_drafts, class_faq,
    ai_conversations, ai_messages, system_settings IN EXCLUSIVE MODE;
DO $$
DECLARE
    v_admin uuid := gen_random_uuid();
    v_teacher uuid := gen_random_uuid();
    v_class uuid := gen_random_uuid();
    v_faq uuid := gen_random_uuid();
    v_asset1 uuid := gen_random_uuid();
    v_asset2 uuid := gen_random_uuid();
    v_asset3 uuid := gen_random_uuid();
    v_before bigint;
    v_logical bigint;
    v_stored bigint;
BEGIN
    INSERT INTO users(id,username,display_name,platform_role)
    VALUES(v_admin,'advanced-retention-admin','Administrator','admin'),
          (v_teacher,'advanced-retention-teacher','Teacher','teacher');
    INSERT INTO classes(id,owner_id,name) VALUES(v_class,v_teacher,'Advanced retention');
    INSERT INTO class_faq(id,class_id,question,answer,published,deleted_at)
    VALUES(v_faq,v_class,'Delete me','Answer',true,now());
    BEGIN
        PERFORM admin_clean_recycle(v_teacher,jsonb_build_array(jsonb_build_object('kind','faq','id',v_faq)),24,90);
        RAISE EXCEPTION 'Non-administrator cleanup succeeded';
    EXCEPTION WHEN SQLSTATE 'MO004' THEN NULL;
    END;
    PERFORM admin_clean_recycle(v_admin,jsonb_build_array(jsonb_build_object('kind','faq','id',v_faq)),24,90);
    IF EXISTS(SELECT 1 FROM class_faq WHERE id=v_faq) THEN RAISE EXCEPTION 'Manual cleanup did not purge FAQ'; END IF;
    SELECT stored_bytes INTO v_before FROM storage_usage_current WHERE provider_key='local';
    INSERT INTO assets(id,owner_id,name,path,media_type,state,size)
    VALUES(v_asset1,v_teacher,'First','advanced/duplicate.txt','text/plain','ready',10),
          (v_asset2,v_teacher,'Second','advanced/duplicate.txt','text/plain','ready',10),
          (v_asset3,v_teacher,'Third','advanced/different.txt','text/plain','ready',20);
    SELECT logical_bytes,stored_bytes INTO v_logical,v_stored FROM storage_usage_current WHERE provider_key='local';
    IF v_logical-v_stored<>10 OR v_stored-v_before<>30 THEN RAISE EXCEPTION 'Unique-path storage capacity calculation failed'; END IF;
    INSERT INTO job_scheduling(kind,paused) VALUES('document',true)
    ON CONFLICT(kind) DO UPDATE SET paused=EXCLUDED.paused;
    IF NOT EXISTS(SELECT 1 FROM job_scheduling WHERE kind='document' AND paused) THEN RAISE EXCEPTION 'Scheduling policy was not persisted'; END IF;
    RAISE NOTICE 'Advanced administration: manual cleanup authorization, storage capacity and scheduling persistence passed';
END;
$$;
ROLLBACK;
