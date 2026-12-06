WITH RECURSIVE related(id) AS (
    SELECT $1::uuid
    UNION
    SELECT a.id FROM related r JOIN assets a ON EXISTS (
        SELECT 1 FROM retention_asset_dependencies(a.metadata) d(id) WHERE d.id=r.id)
), refs(kind,id,title,revision,asset_id) AS (
    SELECT 'item',i.id,i.title,NULL::integer,i.asset_id FROM items i
    UNION ALL SELECT 'subtitle',i.id,i.title,NULL,i.subtitle_asset_id FROM items i
    UNION ALL SELECT 'item_image',i.id,i.title,NULL,x.asset_id FROM item_images x JOIN items i ON i.id=x.item_id
    UNION ALL SELECT 'item_history',i.id,i.title,r.revision,r.asset_id FROM item_revisions r JOIN items i ON i.id=r.item_id
    UNION ALL SELECT 'item_history',i.id,i.title,r.revision,retention_uuid(r.snapshot->>'asset_id') FROM item_revisions r JOIN items i ON i.id=r.item_id
    UNION ALL SELECT 'item_history',i.id,i.title,r.revision,retention_uuid(r.snapshot->>'subtitle_asset_id') FROM item_revisions r JOIN items i ON i.id=r.item_id
    UNION ALL SELECT 'item_history',i.id,i.title,x.revision,x.asset_id FROM item_revision_images x JOIN items i ON i.id=x.item_id
    UNION ALL SELECT 'item',i.id,i.title,NULL,x.id FROM items i CROSS JOIN LATERAL retention_link_assets(i.body_markdown) x(id) WHERE i.purged_at IS NULL
    UNION ALL SELECT 'item_history',i.id,i.title,r.revision,x.id FROM item_revisions r JOIN items i ON i.id=r.item_id CROSS JOIN LATERAL retention_link_assets(r.body_markdown) x(id)
    UNION ALL SELECT 'comment',c.id,'讨论',NULL,x.asset_id FROM comment_images x JOIN comments c ON c.id=x.comment_id
    UNION ALL SELECT 'comment',c.id,'讨论',NULL,x.id FROM comments c CROSS JOIN LATERAL retention_link_assets(c.body) x(id) WHERE c.purged_at IS NULL
    UNION ALL SELECT 'question',b.id,'题库试题',NULL,x.id FROM question_bank b CROSS JOIN LATERAL retention_question_assets(jsonb_build_array(b.spec)) x(id)
    UNION ALL SELECT 'question',b.id,'题库试题',NULL,x.id FROM question_bank b CROSS JOIN LATERAL retention_link_assets(b.spec::text) x(id)
    UNION ALL SELECT 'assessment',e.id,e.title,NULL,x.id FROM assessments e CROSS JOIN LATERAL retention_question_assets(e.questions) x(id) WHERE e.purged_at IS NULL
    UNION ALL SELECT 'assessment',e.id,e.title,NULL,x.id FROM assessments e CROSS JOIN LATERAL retention_link_assets(e.questions::text) x(id) WHERE e.purged_at IS NULL
    UNION ALL SELECT 'attempt',t.id,e.title,NULL,x.id FROM attempts t JOIN assessments e ON e.id=t.assessment_id CROSS JOIN LATERAL retention_question_assets(t.questions) x(id)
    UNION ALL SELECT 'attempt',t.id,e.title,NULL,x.id FROM attempts t JOIN assessments e ON e.id=t.assessment_id CROSS JOIN LATERAL retention_link_assets(t.questions::text) x(id)
    UNION ALL SELECT 'draft',d.id,'教学草稿',NULL,x.id FROM teaching_drafts d CROSS JOIN LATERAL retention_link_assets(d.body) x(id)
    UNION ALL SELECT 'faq',f.id,'课程问答',NULL,x.id FROM class_faq f CROSS JOIN LATERAL retention_link_assets(f.answer) x(id)
    UNION ALL SELECT 'conversation',c.id,'助教会话',NULL,x.id FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id CROSS JOIN LATERAL retention_link_assets(m.content) x(id) WHERE c.purged_at IS NULL
    UNION ALL SELECT 'template',t.id,t.name,NULL,x.asset_id FROM course_template_assets x JOIN course_templates t ON t.id=x.template_id
    UNION ALL SELECT 'avatar',u.id,u.display_name,NULL,u.avatar_asset_id FROM users u
    UNION ALL SELECT 'upload',u.id,'上传会话',NULL,u.asset_id FROM uploads u
    UNION ALL SELECT 'storage_upload',u.id,'对象存储上传会话',NULL,u.asset_id FROM storage_uploads u
    UNION ALL SELECT 'job',j.id,j.kind||' / '||j.status,NULL,retention_uuid(j.payload->>'asset_id') FROM jobs j
    UNION ALL SELECT 'job',j.id,j.kind||' / '||j.status,NULL,retention_uuid(j.payload->>'source_asset_id') FROM jobs j
    UNION ALL SELECT 'asset',a.id,a.name,NULL,x.id FROM assets a CROSS JOIN LATERAL retention_asset_dependencies(a.metadata) x(id)
    UNION ALL SELECT 'setting',NULL::uuid,'系统配置',NULL,x.id FROM system_settings s CROSS JOIN LATERAL retention_link_assets(s.value::text) x(id)
), matched_refs AS MATERIALIZED (
    SELECT DISTINCT refs.kind,refs.id,refs.title,refs.revision,refs.asset_id
    FROM refs JOIN related ON refs.asset_id=related.id
), page AS (
    SELECT * FROM matched_refs ORDER BY kind,title,id,revision,asset_id
    LIMIT 20 OFFSET $2
)
SELECT jsonb_build_object(
    'items',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.kind,p.title,p.id,p.revision,p.asset_id) FROM page p),'[]'::jsonb),
    'total',(SELECT count(*) FROM matched_refs)
)
