-- Old codes expire and must not remain as an authentication fallback.
-- Deploy all SmartCourse API/worker roles together; do not leave old writers active.
DROP TABLE public.profile_email_challenges;
