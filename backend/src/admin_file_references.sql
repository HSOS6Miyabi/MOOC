WITH RECURSIVE related(id) AS (
    SELECT $1::uuid
    UNION
    SELECT a.id FROM related r JOIN assets a ON EXISTS (
        SELECT 1 FROM retention_asset_dependencies(a.metadata) d(id) WHERE d.id=r.id)
), refs(kind,id,title,revision,asset_id) AS (
    SELECT 'item',i.id,i.title,NULL::integer,i.asset_id FROM items i
    UNION ALL SELECT 'subtitle',i.id,i.title,NULL,i.subtitle_asset_id FROM items i
    UNION ALL SELECT 'item_image',i.id,i.title,NULL,x.asset_id FROM item_images x JOIN items i ON i.id=x.item_id
    UNION ALL SELECT 'item',i.id,i.title,NULL,x.asset_id FROM item_block_assets x JOIN items i ON i.id=x.item_id
    UNION ALL SELECT 'item_history',i.id,COALESCE(NULLIF(r.snapshot->>'title',''),i.title),r.revision,r.asset_id FROM item_revisions r JOIN items i ON i.id=r.item_id
    UNION ALL SELECT 'item_history',i.id,COALESCE(NULLIF(r.snapshot->>'title',''),i.title),r.revision,retention_uuid(r.snapshot->>'asset_id') FROM item_revisions r JOIN items i ON i.id=r.item_id
    UNION ALL SELECT 'item_history',i.id,COALESCE(NULLIF(r.snapshot->>'title',''),i.title),r.revision,retention_uuid(r.snapshot->>'subtitle_asset_id') FROM item_revisions r JOIN items i ON i.id=r.item_id
    UNION ALL SELECT 'item_history',i.id,COALESCE(NULLIF(r.snapshot->>'title',''),i.title),x.revision,x.asset_id FROM item_revision_images x JOIN items i ON i.id=x.item_id JOIN item_revisions r ON r.item_id=x.item_id AND r.revision=x.revision
    UNION ALL SELECT 'item_history',i.id,COALESCE(NULLIF(r.snapshot->>'title',''),i.title),x.revision,x.asset_id FROM item_revision_block_assets x JOIN items i ON i.id=x.item_id JOIN item_revisions r ON r.item_id=x.item_id AND r.revision=x.revision
    UNION ALL SELECT 'item',i.id,i.title,NULL,x.id FROM items i CROSS JOIN LATERAL retention_link_assets(i.body_markdown) x(id) WHERE i.purged_at IS NULL
    UNION ALL SELECT 'item_history',i.id,COALESCE(NULLIF(r.snapshot->>'title',''),i.title),r.revision,x.id FROM item_revisions r JOIN items i ON i.id=r.item_id CROSS JOIN LATERAL retention_link_assets(r.body_markdown) x(id)
    UNION ALL SELECT 'comment',c.id,'讨论',NULL,x.asset_id FROM comment_images x JOIN comments c ON c.id=x.comment_id
    UNION ALL SELECT 'comment',c.id,'讨论',NULL,x.id FROM comments c CROSS JOIN LATERAL retention_link_assets(c.body) x(id) WHERE c.purged_at IS NULL
    UNION ALL SELECT 'question',b.id,left(COALESCE(NULLIF(b.spec->>'prompt',''),'题库试题'),120),NULL,x.id FROM question_bank b CROSS JOIN LATERAL retention_question_assets(jsonb_build_array(b.spec)) x(id)
    UNION ALL SELECT 'question',b.id,left(COALESCE(NULLIF(b.spec->>'prompt',''),'题库试题'),120),NULL,x.id FROM question_bank b CROSS JOIN LATERAL retention_link_assets(b.spec::text) x(id)
    UNION ALL SELECT 'assessment',e.id,e.title,NULL,x.id FROM assessments e CROSS JOIN LATERAL retention_question_assets(e.questions) x(id) WHERE e.purged_at IS NULL
    UNION ALL SELECT 'assessment',e.id,e.title,NULL,x.id FROM assessments e CROSS JOIN LATERAL retention_link_assets(e.questions::text) x(id) WHERE e.purged_at IS NULL
    UNION ALL SELECT 'attempt',t.id,e.title,NULL,x.id FROM attempts t JOIN assessments e ON e.id=t.assessment_id CROSS JOIN LATERAL retention_question_assets(t.questions) x(id)
    UNION ALL SELECT 'attempt',t.id,e.title,NULL,x.id FROM attempts t JOIN assessments e ON e.id=t.assessment_id CROSS JOIN LATERAL retention_link_assets(t.questions::text) x(id)
    UNION ALL SELECT 'draft',d.id,d.title,NULL,x.id FROM teaching_drafts d CROSS JOIN LATERAL retention_link_assets(d.body) x(id)
    UNION ALL SELECT 'faq',f.id,f.question,NULL,x.id FROM class_faq f CROSS JOIN LATERAL retention_link_assets(f.answer) x(id)
    UNION ALL SELECT 'conversation',c.id,'助教会话',NULL,x.id FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id CROSS JOIN LATERAL retention_link_assets(m.content) x(id) WHERE c.purged_at IS NULL
    UNION ALL SELECT 'template',t.id,t.name,NULL,x.asset_id FROM course_template_assets x JOIN course_templates t ON t.id=x.template_id
    UNION ALL SELECT 'avatar',u.id,u.display_name,NULL,u.avatar_asset_id FROM users u
    UNION ALL SELECT 'upload',u.id,'上传会话',NULL,u.asset_id FROM uploads u
    UNION ALL SELECT 'storage_upload',u.id,'对象存储上传会话',NULL,u.asset_id FROM storage_uploads u
    UNION ALL SELECT 'job',j.id,j.kind||' / '||j.status,NULL,retention_uuid(j.payload->>'asset_id') FROM jobs j
    UNION ALL SELECT 'job',j.id,j.kind||' / '||j.status,NULL,retention_uuid(j.payload->>'source_asset_id') FROM jobs j
    UNION ALL SELECT 'asset',a.id,a.name,NULL,x.id FROM assets a CROSS JOIN LATERAL retention_asset_dependencies(a.metadata) x(id)
    UNION ALL SELECT 'setting',NULL::uuid,s.key,NULL,x.id FROM system_settings s CROSS JOIN LATERAL retention_link_assets(s.value::text) x(id)
), matched_refs AS MATERIALIZED (
    SELECT DISTINCT refs.kind,refs.id,refs.title,refs.revision,refs.asset_id
    FROM refs JOIN related ON refs.asset_id=related.id
), page AS (
    SELECT * FROM matched_refs ORDER BY kind,title,id,revision,asset_id
    LIMIT $3 OFFSET $2
), enriched AS (
    SELECT p.*,CASE
        WHEN p.kind IN ('item','subtitle','item_image','item_history') THEN
            (SELECT c.name FROM items i JOIN collections c ON c.id=i.collection_id WHERE i.id=p.id)
        WHEN p.kind='comment' THEN
            (SELECT concat_ws(' / ',cl.name,i.title) FROM comments c JOIN classes cl ON cl.id=c.class_id LEFT JOIN items i ON i.id=c.item_id WHERE c.id=p.id)
        WHEN p.kind='question' THEN
            (SELECT c.name FROM question_bank b JOIN classes c ON c.id=b.class_id WHERE b.id=p.id)
        WHEN p.kind='assessment' THEN
            (SELECT c.name FROM assessments e JOIN classes c ON c.id=e.class_id WHERE e.id=p.id)
        WHEN p.kind='attempt' THEN
            (SELECT c.name FROM attempts t JOIN assessments e ON e.id=t.assessment_id JOIN classes c ON c.id=e.class_id WHERE t.id=p.id)
        WHEN p.kind='draft' THEN
            (SELECT c.name FROM teaching_drafts d JOIN classes c ON c.id=d.class_id WHERE d.id=p.id)
        WHEN p.kind='faq' THEN
            (SELECT c.name FROM class_faq f JOIN classes c ON c.id=f.class_id WHERE f.id=p.id)
        WHEN p.kind='conversation' THEN
            (SELECT cl.name FROM ai_conversations c JOIN classes cl ON cl.id=c.class_id WHERE c.id=p.id)
        WHEN p.kind='job' THEN
            (SELECT c.name FROM jobs j JOIN classes c ON c.id=j.class_id WHERE j.id=p.id)
        ELSE NULL
    END AS scope FROM page p
)
SELECT jsonb_build_object(
    'items',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.kind,p.title,p.id,p.revision,p.asset_id) FROM enriched p),'[]'::jsonb),
    'total',(SELECT count(*) FROM matched_refs)
)
