
-- Targeted invalidation for four independent site cache domains.
-- No message bodies, alert details, role, setting value, or unread count
-- travel through LISTEN/NOTIFY; the API applies its current authorization.
CREATE FUNCTION smartcourse_signal_notification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF ROW(OLD.user_id,OLD.announcement_id,OLD.event_key,OLD.kind,
               OLD.title,OLD.body,OLD.class_id,OLD.created_at,OLD.read_at IS NULL)
           IS NOT DISTINCT FROM
           ROW(NEW.user_id,NEW.announcement_id,NEW.event_key,NEW.kind,
               NEW.title,NEW.body,NEW.class_id,NEW.created_at,NEW.read_at IS NULL)
        THEN RETURN NULL; END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
        PERFORM smartcourse_signal_scope('notification', OLD.user_id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM smartcourse_signal_scope('notification', NEW.user_id);
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_site_notification_events
AFTER INSERT OR DELETE OR UPDATE OF user_id,announcement_id,event_key,kind,title,
    body,class_id,created_at,read_at ON user_notifications
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_notification();

CREATE FUNCTION smartcourse_signal_admin_alert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF ROW(OLD.id,OLD.kind,OLD.message,OLD.occurrences,OLD.acknowledged_at IS NULL)
           IS NOT DISTINCT FROM
           ROW(NEW.id,NEW.kind,NEW.message,NEW.occurrences,NEW.acknowledged_at IS NULL)
        THEN RETURN NULL; END IF;
    END IF;
    PERFORM pg_notify('smartcourse_job_event_v1', 'admin_alerts');
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_site_admin_alert_events
AFTER INSERT OR DELETE OR UPDATE OF id,kind,message,occurrences,acknowledged_at ON security_alerts
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_admin_alert();

-- Keep this field projection in sync with branding.rs::load and sso_appearances.
-- Comparing an unrelated runtime/credential edit must not wake the audience.
CREATE FUNCTION smartcourse_public_branding_projection(settings jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb)
    FROM jsonb_each(CASE WHEN jsonb_typeof(settings)='object' THEN settings ELSE '{}'::jsonb END)
    WHERE key IN (
        'SITE_NAME','SITE_DESCRIPTION','SITE_LOGO','SITE_FAVICON',
        'SITE_SHORT_NAME','SITE_BROWSER_TITLE','SITE_LOGIN_TITLE','SITE_LOGIN_DESCRIPTION',
        'SITE_LOGIN_BADGE','SITE_LOGIN_FORM_TITLE','SITE_LOGIN_FORM_DESCRIPTION','SITE_LOGIN_BUTTON',
        'SITE_LOGIN_ACCENT_COLOR','SITE_LOGIN_BACKGROUND_COLOR','SITE_HOME_TITLE','SITE_HOME_EYEBROW',
        'SITE_HOME_DESCRIPTION','SITE_WORKSPACE_LABEL','SITE_WORKSPACE_TAGLINE','SITE_FOOTER',
        'SITE_API_TITLE','SITE_API_DESCRIPTION','SITE_MCP_NAME','SITE_MCP_DESCRIPTION',
        'SITE_SSO_APPEARANCES_JSON',
        'SITE_LANDING_SLIDE_1_LABEL','SITE_LANDING_SLIDE_1_SHORT','SITE_LANDING_SLIDE_1_TITLE',
        'SITE_LANDING_SLIDE_1_DESCRIPTION','SITE_LANDING_SLIDE_2_LABEL','SITE_LANDING_SLIDE_2_SHORT',
        'SITE_LANDING_SLIDE_2_TITLE','SITE_LANDING_SLIDE_2_DESCRIPTION','SITE_LANDING_SLIDE_3_LABEL',
        'SITE_LANDING_SLIDE_3_SHORT','SITE_LANDING_SLIDE_3_TITLE','SITE_LANDING_SLIDE_3_DESCRIPTION',
        'SITE_LANDING_HERO_CAPTION','SITE_LANDING_HERO_TAGLINE','SITE_LANDING_FEATURES_EYEBROW',
        'SITE_LANDING_FEATURES_TITLE','SITE_LANDING_FEATURES_DESCRIPTION','SITE_LANDING_FEATURE_1_TITLE',
        'SITE_LANDING_FEATURE_1_DESCRIPTION','SITE_LANDING_FEATURE_2_TITLE','SITE_LANDING_FEATURE_2_DESCRIPTION',
        'SITE_LANDING_FEATURE_3_TITLE','SITE_LANDING_FEATURE_3_DESCRIPTION','SITE_LANDING_FEATURE_4_TITLE',
        'SITE_LANDING_FEATURE_4_DESCRIPTION','SITE_LANDING_FEATURE_5_TITLE','SITE_LANDING_FEATURE_5_DESCRIPTION',
        'SITE_LANDING_FEATURE_6_TITLE','SITE_LANDING_FEATURE_6_DESCRIPTION','SITE_LANDING_EXPERIENCE_EYEBROW',
        'SITE_LANDING_EXPERIENCE_TITLE','SITE_LANDING_EXPERIENCE_DESCRIPTION','SITE_LANDING_EXPERIENCE_CHIP',
        'SITE_LANDING_STUDENT_TITLE','SITE_LANDING_STUDENT_DESCRIPTION','SITE_LANDING_TEACHER_TITLE',
        'SITE_LANDING_TEACHER_DESCRIPTION','SITE_LANDING_LOGIN_NOTE','SITE_LANDING_INVITE_DESCRIPTION',
        'SITE_LANDING_FOOTER_TAGLINE'
    )
$$;

-- Like features.rs::flag, explicit true and absent are both on.
CREATE FUNCTION smartcourse_disabled_site_features(settings jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(array_agg(module ORDER BY module), ARRAY[]::text[])
    FROM unnest(ARRAY[
        'content','knowledge','discussion','assessments','attendance','statistics','insights','evaluation',
        'assistant','teaching','construction','workspace','notifications','integrations','recycle','templates','reports'
    ]::text[]) AS keys(module) WHERE settings->module='false'::jsonb
$$;

-- The prior infrastructure invalidation now stays separate from site UI tags.
-- Security changes keep revalidating authenticated streams. A site-feature
-- change revalidates guarded app flows, but does not invalidate identity/status
-- or wake ordinary /me merely to refresh public feature settings.
CREATE OR REPLACE FUNCTION smartcourse_signal_settings() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous_security jsonb;
    current_security jsonb;
    previous_features jsonb;
    current_features jsonb;
    previous_runtime jsonb;
    current_runtime jsonb;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        CASE OLD.key
            WHEN 'security' THEN previous_security := OLD.value;
            WHEN 'features' THEN previous_features := OLD.value;
            WHEN 'runtime' THEN previous_runtime := OLD.value;
            ELSE NULL;
        END CASE;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        CASE NEW.key
            WHEN 'security' THEN current_security := NEW.value;
            WHEN 'features' THEN current_features := NEW.value;
            WHEN 'runtime' THEN current_runtime := NEW.value;
            ELSE NULL;
        END CASE;
    END IF;
    IF COALESCE(previous_security,'{}'::jsonb) IS DISTINCT FROM COALESCE(current_security,'{}'::jsonb) THEN
        PERFORM pg_notify('smartcourse_job_event_v1','access_policy');
    END IF;
    IF smartcourse_disabled_site_features(previous_features) IS DISTINCT FROM smartcourse_disabled_site_features(current_features) THEN
        PERFORM pg_notify('smartcourse_job_event_v1','jobs_policy');
        PERFORM pg_notify('smartcourse_job_event_v1','features');
    END IF;
    IF smartcourse_public_branding_projection(previous_runtime) IS DISTINCT FROM smartcourse_public_branding_projection(current_runtime) THEN
        PERFORM pg_notify('smartcourse_job_event_v1','branding');
    END IF;
    RETURN NULL;
END $$;
