SELECT jsonb_build_object(
    'description',cl.description,
    'collections',COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'name',c.name,'kind',c.kind,'description',c.description,
            'published',c.published,'position',cc.position,'allow_download',cc.allow_download,'exclusive',c.exclusive_class_id IS NOT NULL,
            'items',COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'title',i.title,'description',i.description,'kind',i.kind,
                    'asset_id',i.asset_id,'subtitle_asset_id',i.subtitle_asset_id,'body_markdown',i.body_markdown,'blocks',i.blocks,
                    'chapter',i.chapter,'position',i.position,'reading_seconds',i.reading_seconds,
                    'completion_ratio',i.completion_ratio,'images',COALESCE((
                        SELECT jsonb_agg(im.asset_id ORDER BY im.asset_id) FROM item_images im WHERE im.item_id=i.id
                    ),'[]'::jsonb)
                ) ORDER BY i.position,i.id) FROM items i WHERE i.collection_id=c.id AND NOT i.deleted
            ),'[]'::jsonb)
        ) ORDER BY cc.position,c.id)
        FROM class_collections cc JOIN collections c ON c.id=cc.collection_id
        WHERE cc.class_id=cl.id AND NOT c.deleted
    ),'[]'::jsonb),
    'questions',COALESCE((SELECT jsonb_agg(b.spec ORDER BY b.created_at,b.id) FROM question_bank b WHERE b.class_id=cl.id AND b.deleted_at IS NULL),'[]'::jsonb),
    'assessments',COALESCE((SELECT jsonb_agg(jsonb_build_object('title',a.title,'mode',a.mode,'config',a.config,'questions',a.questions) ORDER BY a.created_at,a.id) FROM assessments a WHERE a.class_id=cl.id AND NOT a.deleted),'[]'::jsonb),
    'faq',COALESCE((SELECT jsonb_agg(jsonb_build_object('question',f.question,'answer',f.answer,'keywords',f.keywords,'published',f.published) ORDER BY f.created_at,f.id) FROM class_faq f WHERE f.class_id=cl.id AND f.deleted_at IS NULL),'[]'::jsonb),
    'grade_rules',(SELECT rules FROM class_grade_rules WHERE class_id=cl.id),
    'assistant',(SELECT jsonb_build_object('enabled',s.enabled,'name',s.name,'welcome',s.welcome,'instructions',s.instructions) FROM class_assistant_settings s WHERE s.class_id=cl.id)
) FROM classes cl WHERE cl.id=$1;
