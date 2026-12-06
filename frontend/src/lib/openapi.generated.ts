// Generated from /api/v1/openapi.json by scripts/generate-api-types.mjs. Do not edit.

export type ApiPath =
  | "/academic-catalog"
  | "/access-events"
  | "/admin/academic-catalog"
  | "/admin/ai-assignments"
  | "/admin/ai-calls"
  | "/admin/ai-calls/{id}"
  | "/admin/ai-management"
  | "/admin/ai-providers"
  | "/admin/ai-providers/{id}"
  | "/admin/ai-providers/{id}/test"
  | "/admin/ai-quotas"
  | "/admin/ai-settings"
  | "/admin/ai-test"
  | "/admin/ai-usage"
  | "/admin/announcement-audiences"
  | "/admin/announcements"
  | "/admin/audit"
  | "/admin/classrooms"
  | "/admin/collections"
  | "/admin/directory"
  | "/admin/email-preferences"
  | "/admin/features"
  | "/admin/identity-merge"
  | "/admin/identity-providers"
  | "/admin/identity-providers/{id}"
  | "/admin/identity-providers/{id}/test"
  | "/admin/jobs"
  | "/admin/jobs/{id}/priority"
  | "/admin/jobs/scheduling"
  | "/admin/knowledge"
  | "/admin/knowledge/dify"
  | "/admin/knowledge/dify/{id}"
  | "/admin/knowledge/reindex"
  | "/admin/local-accounts"
  | "/admin/local-accounts/{name}/password"
  | "/admin/overview"
  | "/admin/recycle-bin/cleanup"
  | "/admin/report-schedules"
  | "/admin/report-schedules/{id}"
  | "/admin/reports"
  | "/admin/reports/{id}"
  | "/admin/runtime-settings"
  | "/admin/runtime-settings/test"
  | "/admin/security/accounts/{id}"
  | "/admin/security/alerts/{id}"
  | "/admin/security/cleanup"
  | "/admin/security/policy"
  | "/admin/security/records/{kind}"
  | "/admin/security/sessions/{id}"
  | "/admin/security/tokens/{id}"
  | "/admin/smtp"
  | "/admin/smtp/test"
  | "/admin/storage"
  | "/admin/storage/{id}"
  | "/admin/storage/{id}/test"
  | "/admin/storage/default"
  | "/admin/templates"
  | "/admin/templates/activate"
  | "/admin/templates/preview"
  | "/admin/users"
  | "/admin/users/{user}/details"
  | "/admin/users/{user}/identities"
  | "/admin/users/{user}/profile"
  | "/admin/users/{user}/profile/avatar"
  | "/admin/users/{user}/revoke-sessions"
  | "/admin/users/bulk"
  | "/admin/users/import"
  | "/assessments/{id}"
  | "/assessments/{id}/attempts"
  | "/assessments/{id}/evaluation"
  | "/assessments/{id}/evaluation/{target}"
  | "/assessments/{id}/evaluation/reviews"
  | "/assessments/{id}/regrade"
  | "/assessments/{id}/secure"
  | "/assessments/{id}/similarity"
  | "/assessments/{id}/start"
  | "/assets"
  | "/assets/{id}"
  | "/assets/{id}/compatibility"
  | "/assets/{id}/encode"
  | "/assets/{id}/metadata"
  | "/assets/{id}/original"
  | "/assets/{id}/preview"
  | "/assets/{id}/restore"
  | "/assets/recycle"
  | "/assistant/conversations"
  | "/assistant/conversations/{id}"
  | "/assistant/conversations/{id}/messages"
  | "/assistant/conversations/{id}/messages/stream"
  | "/assistant/options"
  | "/attempts/{id}"
  | "/attempts/{id}/answers"
  | "/attempts/{id}/assets/{asset}"
  | "/attempts/{id}/assets/{asset}/preview"
  | "/attempts/{id}/events"
  | "/attempts/{id}/grade"
  | "/attempts/{id}/import-code"
  | "/attempts/{id}/jobs/{job}"
  | "/attempts/{id}/jobs/{job}/events"
  | "/attempts/{id}/quality"
  | "/attempts/{id}/quality/{report}/apply"
  | "/attempts/{id}/regrade"
  | "/attempts/{id}/reset-session"
  | "/attempts/{id}/run"
  | "/attempts/{id}/submit"
  | "/auth/admin"
  | "/auth/branding"
  | "/auth/branding/{kind}"
  | "/auth/cas"
  | "/auth/cas/callback"
  | "/auth/cas/callback/{source}"
  | "/auth/ldap"
  | "/auth/ldap/{id}"
  | "/auth/local"
  | "/auth/logout"
  | "/auth/oidc/{id}"
  | "/auth/oidc/{id}/callback"
  | "/auth/options"
  | "/avatars/{id}"
  | "/classes"
  | "/classes/{class}/assessment-statistics"
  | "/classes/{class}/assessments"
  | "/classes/{class}/assistant"
  | "/classes/{class}/assistant-conversations"
  | "/classes/{class}/assistant-usage"
  | "/classes/{class}/construction"
  | "/classes/{class}/dify"
  | "/classes/{class}/dify/test"
  | "/classes/{class}/faq"
  | "/classes/{class}/faq/{id}"
  | "/classes/{class}/faq/import"
  | "/classes/{class}/grade-calculation"
  | "/classes/{class}/insights"
  | "/classes/{class}/insights/advice"
  | "/classes/{class}/insights/alerts/{alert}"
  | "/classes/{class}/insights/alerts/{alert}/ack"
  | "/classes/{class}/insights/rules"
  | "/classes/{class}/insights/scan"
  | "/classes/{class}/items/{item}/learning"
  | "/classes/{class}/knowledge"
  | "/classes/{class}/knowledge/items/{item}"
  | "/classes/{class}/knowledge/search"
  | "/classes/{class}/progress"
  | "/classes/{class}/questions"
  | "/classes/{class}/questions/{id}"
  | "/classes/{class}/statistics"
  | "/classes/{class}/teaching-drafts"
  | "/classes/{class}/teaching-drafts/{draft}"
  | "/classes/{class}/teaching-drafts/{draft}/apply"
  | "/classes/{class}/teaching-render"
  | "/classes/{id}"
  | "/classes/{id}/academic"
  | "/classes/{id}/collections"
  | "/classes/{id}/collections/{collection}"
  | "/classes/{id}/comments"
  | "/classes/{id}/comments/{comment}"
  | "/classes/{id}/copy"
  | "/classes/{id}/delete"
  | "/classes/{id}/features"
  | "/classes/{id}/gradebook"
  | "/classes/{id}/invites"
  | "/classes/{id}/invites/{token}"
  | "/classes/{id}/members"
  | "/classes/{id}/members/bulk"
  | "/classes/{id}/settings"
  | "/classes/{id}/transfer"
  | "/classes/bulk"
  | "/collections"
  | "/collections/{id}"
  | "/collections/{id}/collaborators"
  | "/collections/{id}/items"
  | "/collections/{id}/items/{item}"
  | "/collections/{id}/items/{item}/revisions"
  | "/collections/{id}/transfer"
  | "/course-templates"
  | "/course-templates/{id}"
  | "/course-templates/{id}/instantiate"
  | "/features"
  | "/health"
  | "/jobs/{id}"
  | "/jobs/{id}/cancel"
  | "/jobs/{id}/events"
  | "/jobs/{id}/retry"
  | "/join/{token}"
  | "/me"
  | "/me/email-preferences"
  | "/me/local-credentials"
  | "/me/local-credentials/password"
  | "/me/mfa"
  | "/me/mfa/factors/{id}"
  | "/me/mfa/passkey/finish"
  | "/me/mfa/passkey/start"
  | "/me/mfa/recovery"
  | "/me/mfa/totp/finish"
  | "/me/mfa/totp/start"
  | "/me/mfa/verify/passkey/finish"
  | "/me/mfa/verify/passkey/start"
  | "/me/mfa/verify/recovery"
  | "/me/mfa/verify/totp"
  | "/me/profile"
  | "/me/profile/avatar"
  | "/media/encoders"
  | "/notifications"
  | "/notifications/{id}/read"
  | "/notifications/read-all"
  | "/openapi.json"
  | "/recycle-bin"
  | "/recycle-bin/{kind}/{id}/restore"
  | "/recycle-bin/restore-batch"
  | "/storage/uploads"
  | "/storage/uploads/{id}"
  | "/storage/uploads/{id}/complete"
  | "/storage/uploads/{id}/parts/{position}"
  | "/uploads"
  | "/uploads/{id}"
  | "/uploads/{id}/chunks/{position}"
  | "/uploads/{id}/complete"
  | "/workspace/tasks"
;

export interface ApiMethodMap {
  "/academic-catalog": "GET";
  "/access-events": "GET";
  "/admin/academic-catalog": "POST";
  "/admin/ai-assignments": "PATCH";
  "/admin/ai-calls": "GET";
  "/admin/ai-calls/{id}": "GET";
  "/admin/ai-management": "GET";
  "/admin/ai-providers": "POST";
  "/admin/ai-providers/{id}": "PATCH" | "DELETE";
  "/admin/ai-providers/{id}/test": "POST";
  "/admin/ai-quotas": "POST";
  "/admin/ai-settings": "GET" | "PATCH";
  "/admin/ai-test": "POST";
  "/admin/ai-usage": "GET";
  "/admin/announcement-audiences": "GET";
  "/admin/announcements": "GET" | "POST";
  "/admin/audit": "GET";
  "/admin/classrooms": "GET";
  "/admin/collections": "GET";
  "/admin/directory": "GET";
  "/admin/email-preferences": "GET" | "PATCH";
  "/admin/features": "GET" | "PATCH";
  "/admin/identity-merge": "POST";
  "/admin/identity-providers": "GET" | "POST";
  "/admin/identity-providers/{id}": "PATCH";
  "/admin/identity-providers/{id}/test": "POST";
  "/admin/jobs": "GET";
  "/admin/jobs/{id}/priority": "PATCH";
  "/admin/jobs/scheduling": "GET" | "PATCH";
  "/admin/knowledge": "GET";
  "/admin/knowledge/dify": "GET";
  "/admin/knowledge/dify/{id}": "GET";
  "/admin/knowledge/reindex": "POST";
  "/admin/local-accounts": "GET" | "POST";
  "/admin/local-accounts/{name}/password": "POST";
  "/admin/overview": "GET";
  "/admin/recycle-bin/cleanup": "POST";
  "/admin/report-schedules": "GET" | "POST";
  "/admin/report-schedules/{id}": "PATCH";
  "/admin/reports": "GET" | "POST";
  "/admin/reports/{id}": "GET";
  "/admin/runtime-settings": "GET" | "PATCH";
  "/admin/runtime-settings/test": "POST";
  "/admin/security/accounts/{id}": "PATCH";
  "/admin/security/alerts/{id}": "POST";
  "/admin/security/cleanup": "POST";
  "/admin/security/policy": "GET" | "PATCH";
  "/admin/security/records/{kind}": "GET";
  "/admin/security/sessions/{id}": "DELETE";
  "/admin/security/tokens/{id}": "PATCH";
  "/admin/smtp": "GET" | "PATCH";
  "/admin/smtp/test": "POST";
  "/admin/storage": "GET" | "POST";
  "/admin/storage/{id}": "PATCH";
  "/admin/storage/{id}/test": "POST";
  "/admin/storage/default": "POST";
  "/admin/templates": "GET" | "POST";
  "/admin/templates/activate": "POST";
  "/admin/templates/preview": "POST";
  "/admin/users": "GET" | "POST";
  "/admin/users/{user}/details": "GET";
  "/admin/users/{user}/identities": "GET";
  "/admin/users/{user}/profile": "GET" | "PATCH";
  "/admin/users/{user}/profile/avatar": "POST" | "DELETE";
  "/admin/users/{user}/revoke-sessions": "POST";
  "/admin/users/bulk": "POST";
  "/admin/users/import": "POST";
  "/assessments/{id}": "GET" | "PATCH";
  "/assessments/{id}/attempts": "GET";
  "/assessments/{id}/evaluation": "GET" | "POST" | "PATCH";
  "/assessments/{id}/evaluation/{target}": "GET";
  "/assessments/{id}/evaluation/reviews": "POST";
  "/assessments/{id}/regrade": "POST";
  "/assessments/{id}/secure": "GET" | "POST";
  "/assessments/{id}/similarity": "GET" | "POST";
  "/assessments/{id}/start": "POST";
  "/assets": "POST";
  "/assets/{id}": "GET";
  "/assets/{id}/compatibility": "GET" | "POST";
  "/assets/{id}/encode": "POST";
  "/assets/{id}/metadata": "GET";
  "/assets/{id}/original": "POST";
  "/assets/{id}/preview": "GET";
  "/assets/{id}/restore": "POST";
  "/assets/recycle": "GET";
  "/assistant/conversations": "GET" | "POST";
  "/assistant/conversations/{id}": "GET" | "PATCH" | "DELETE";
  "/assistant/conversations/{id}/messages": "POST";
  "/assistant/conversations/{id}/messages/stream": "POST";
  "/assistant/options": "GET";
  "/attempts/{id}": "GET";
  "/attempts/{id}/answers": "PATCH";
  "/attempts/{id}/assets/{asset}": "GET";
  "/attempts/{id}/assets/{asset}/preview": "GET";
  "/attempts/{id}/events": "POST";
  "/attempts/{id}/grade": "POST";
  "/attempts/{id}/import-code": "POST";
  "/attempts/{id}/jobs/{job}": "GET";
  "/attempts/{id}/jobs/{job}/events": "GET";
  "/attempts/{id}/quality": "GET" | "POST";
  "/attempts/{id}/quality/{report}/apply": "POST";
  "/attempts/{id}/regrade": "POST";
  "/attempts/{id}/reset-session": "POST";
  "/attempts/{id}/run": "POST";
  "/attempts/{id}/submit": "POST";
  "/auth/admin": "POST";
  "/auth/branding": "GET";
  "/auth/branding/{kind}": "GET";
  "/auth/cas": "GET";
  "/auth/cas/callback": "GET";
  "/auth/cas/callback/{source}": "GET";
  "/auth/ldap": "POST";
  "/auth/ldap/{id}": "POST";
  "/auth/local": "POST";
  "/auth/logout": "POST";
  "/auth/oidc/{id}": "GET";
  "/auth/oidc/{id}/callback": "GET";
  "/auth/options": "GET";
  "/avatars/{id}": "GET";
  "/classes": "GET" | "POST";
  "/classes/{class}/assessment-statistics": "GET";
  "/classes/{class}/assessments": "GET" | "POST";
  "/classes/{class}/assistant": "GET" | "PATCH";
  "/classes/{class}/assistant-conversations": "GET";
  "/classes/{class}/assistant-usage": "GET";
  "/classes/{class}/construction": "GET" | "PATCH";
  "/classes/{class}/dify": "GET" | "PATCH";
  "/classes/{class}/dify/test": "POST";
  "/classes/{class}/faq": "GET" | "POST";
  "/classes/{class}/faq/{id}": "PATCH" | "DELETE";
  "/classes/{class}/faq/import": "POST";
  "/classes/{class}/grade-calculation": "GET" | "PATCH";
  "/classes/{class}/insights": "GET";
  "/classes/{class}/insights/advice": "POST";
  "/classes/{class}/insights/alerts/{alert}": "GET" | "PATCH";
  "/classes/{class}/insights/alerts/{alert}/ack": "POST";
  "/classes/{class}/insights/rules": "GET" | "PATCH";
  "/classes/{class}/insights/scan": "POST";
  "/classes/{class}/items/{item}/learning": "POST";
  "/classes/{class}/knowledge": "GET";
  "/classes/{class}/knowledge/items/{item}": "PATCH";
  "/classes/{class}/knowledge/search": "POST";
  "/classes/{class}/progress": "GET";
  "/classes/{class}/questions": "GET" | "POST";
  "/classes/{class}/questions/{id}": "PATCH" | "DELETE";
  "/classes/{class}/statistics": "GET";
  "/classes/{class}/teaching-drafts": "GET" | "POST";
  "/classes/{class}/teaching-drafts/{draft}": "GET" | "PATCH" | "DELETE";
  "/classes/{class}/teaching-drafts/{draft}/apply": "POST";
  "/classes/{class}/teaching-render": "POST";
  "/classes/{id}": "GET";
  "/classes/{id}/academic": "POST";
  "/classes/{id}/collections": "GET" | "POST";
  "/classes/{id}/collections/{collection}": "DELETE";
  "/classes/{id}/comments": "GET" | "POST";
  "/classes/{id}/comments/{comment}": "PATCH";
  "/classes/{id}/copy": "POST";
  "/classes/{id}/delete": "POST";
  "/classes/{id}/features": "GET" | "PATCH";
  "/classes/{id}/gradebook": "GET";
  "/classes/{id}/invites": "GET" | "POST";
  "/classes/{id}/invites/{token}": "PATCH";
  "/classes/{id}/members": "GET" | "POST";
  "/classes/{id}/members/bulk": "POST";
  "/classes/{id}/settings": "PATCH";
  "/classes/{id}/transfer": "POST";
  "/classes/bulk": "POST";
  "/collections": "GET" | "POST";
  "/collections/{id}": "PATCH";
  "/collections/{id}/collaborators": "GET" | "POST";
  "/collections/{id}/items": "GET" | "POST";
  "/collections/{id}/items/{item}": "PATCH";
  "/collections/{id}/items/{item}/revisions": "GET";
  "/collections/{id}/transfer": "POST";
  "/course-templates": "GET" | "POST";
  "/course-templates/{id}": "PATCH";
  "/course-templates/{id}/instantiate": "POST";
  "/features": "GET";
  "/health": "GET";
  "/jobs/{id}": "GET";
  "/jobs/{id}/cancel": "POST";
  "/jobs/{id}/events": "GET";
  "/jobs/{id}/retry": "POST";
  "/join/{token}": "POST";
  "/me": "GET";
  "/me/email-preferences": "GET" | "PATCH";
  "/me/local-credentials": "GET";
  "/me/local-credentials/password": "POST";
  "/me/mfa": "GET";
  "/me/mfa/factors/{id}": "DELETE";
  "/me/mfa/passkey/finish": "POST";
  "/me/mfa/passkey/start": "POST";
  "/me/mfa/recovery": "POST";
  "/me/mfa/totp/finish": "POST";
  "/me/mfa/totp/start": "POST";
  "/me/mfa/verify/passkey/finish": "POST";
  "/me/mfa/verify/passkey/start": "POST";
  "/me/mfa/verify/recovery": "POST";
  "/me/mfa/verify/totp": "POST";
  "/me/profile": "GET" | "PATCH";
  "/me/profile/avatar": "POST" | "DELETE";
  "/media/encoders": "GET";
  "/notifications": "GET";
  "/notifications/{id}/read": "POST";
  "/notifications/read-all": "POST";
  "/openapi.json": "GET";
  "/recycle-bin": "GET";
  "/recycle-bin/{kind}/{id}/restore": "POST";
  "/recycle-bin/restore-batch": "POST";
  "/storage/uploads": "POST";
  "/storage/uploads/{id}": "GET" | "DELETE";
  "/storage/uploads/{id}/complete": "POST";
  "/storage/uploads/{id}/parts/{position}": "POST" | "PUT";
  "/uploads": "POST";
  "/uploads/{id}": "GET";
  "/uploads/{id}/chunks/{position}": "PUT";
  "/uploads/{id}/complete": "POST";
  "/workspace/tasks": "GET";
}": "GET";
  "/admin/ai-management": "GET";
  "/admin/ai-providers": "POST";
  "/admin/ai-providers/{id}": "PATCH" | "DELETE";
  "/admin/ai-providers/{id}/test": "POST";
  "/admin/ai-quotas": "POST";
  "/admin/ai-settings": "GET" | "PATCH";
  "/admin/ai-test": "POST";
  "/admin/ai-usage": "GET";
  "/admin/announcement-audiences": "GET";
  "/admin/announcements": "GET" | "POST";
  "/admin/audit": "GET";
  "/admin/classrooms": "GET";
  "/admin/collections": "GET";
  "/admin/directory": "GET";
  "/admin/email-preferences": "GET" | "PATCH";
  "/admin/features": "GET" | "PATCH";
  "/admin/identity-merge": "POST";
  "/admin/identity-providers": "GET" | "POST";
  "/admin/identity-providers/{id}": "PATCH";
  "/admin/identity-providers/{id}/test": "POST";
  "/admin/jobs": "GET";
  "/admin/jobs/{id}/priority": "PATCH";
  "/admin/jobs/scheduling": "GET" | "PATCH";
  "/admin/local-accounts": "GET" | "POST";
  "/admin/local-accounts/{name}/password": "POST";
  "/admin/overview": "GET";
  "/admin/recycle-bin/cleanup": "POST";
  "/admin/report-schedules": "GET" | "POST";
  "/admin/report-schedules/{id}": "PATCH";
  "/admin/reports": "GET" | "POST";
  "/admin/reports/{id}": "GET";
  "/admin/runtime-settings": "GET" | "PATCH";
  "/admin/runtime-settings/test": "POST";
  "/admin/security/accounts/{id}": "PATCH";
  "/admin/security/alerts/{id}": "POST";
  "/admin/security/cleanup": "POST";
  "/admin/security/policy": "GET" | "PATCH";
  "/admin/security/records/{kind}": "GET";
  "/admin/security/sessions/{id}": "DELETE";
  "/admin/security/tokens/{id}": "PATCH";
  "/admin/smtp": "GET" | "PATCH";
  "/admin/smtp/test": "POST";
  "/admin/storage": "GET" | "POST";
  "/admin/storage/{id}": "PATCH";
  "/admin/storage/{id}/test": "POST";
  "/admin/storage/default": "POST";
  "/admin/templates": "GET" | "POST";
  "/admin/templates/activate": "POST";
  "/admin/templates/preview": "POST";
  "/admin/users": "GET" | "POST";
  "/admin/users/{user}/details": "GET";
  "/admin/users/{user}/identities": "GET";
  "/admin/users/{user}/profile": "GET" | "PATCH";
  "/admin/users/{user}/profile/avatar": "POST" | "DELETE";
  "/admin/users/{user}/revoke-sessions": "POST";
  "/admin/users/bulk": "POST";
  "/admin/users/import": "POST";
  "/assessments/{id}": "GET" | "PATCH";
  "/assessments/{id}/attempts": "GET";
  "/assessments/{id}/evaluation": "GET" | "POST" | "PATCH";
  "/assessments/{id}/evaluation/{target}": "GET";
  "/assessments/{id}/evaluation/reviews": "POST";
  "/assessments/{id}/regrade": "POST";
  "/assessments/{id}/secure": "GET" | "POST";
  "/assessments/{id}/similarity": "GET" | "POST";
  "/assessments/{id}/start": "POST";
  "/assets": "POST";
  "/assets/{id}": "GET";
  "/assets/{id}/compatibility": "GET" | "POST";
  "/assets/{id}/encode": "POST";
  "/assets/{id}/metadata": "GET";
  "/assets/{id}/original": "POST";
  "/assets/{id}/preview": "GET";
  "/assets/{id}/restore": "POST";
  "/assets/recycle": "GET";
  "/assistant/conversations": "GET" | "POST";
  "/assistant/conversations/{id}": "GET" | "PATCH" | "DELETE";
  "/assistant/conversations/{id}/messages": "POST";
  "/assistant/conversations/{id}/messages/stream": "POST";
  "/assistant/options": "GET";
  "/attempts/{id}": "GET";
  "/attempts/{id}/answers": "PATCH";
  "/attempts/{id}/assets/{asset}": "GET";
  "/attempts/{id}/assets/{asset}/preview": "GET";
  "/attempts/{id}/events": "POST";
  "/attempts/{id}/grade": "POST";
  "/attempts/{id}/import-code": "POST";
  "/attempts/{id}/jobs/{job}": "GET";
  "/attempts/{id}/jobs/{job}/events": "GET";
  "/attempts/{id}/quality": "GET" | "POST";
  "/attempts/{id}/quality/{report}/apply": "POST";
  "/attempts/{id}/regrade": "POST";
  "/attempts/{id}/reset-session": "POST";
  "/attempts/{id}/run": "POST";
  "/attempts/{id}/submit": "POST";
  "/auth/admin": "POST";
  "/auth/branding": "GET";
  "/auth/branding/{kind}": "GET";
  "/auth/cas": "GET";
  "/auth/cas/callback": "GET";
  "/auth/cas/callback/{source}": "GET";
  "/auth/ldap": "POST";
  "/auth/ldap/{id}": "POST";
  "/auth/local": "POST";
  "/auth/logout": "POST";
  "/auth/oidc/{id}": "GET";
  "/auth/oidc/{id}/callback": "GET";
  "/auth/options": "GET";
  "/avatars/{id}": "GET";
  "/classes": "GET" | "POST";
  "/classes/{class}/assessment-statistics": "GET";
  "/classes/{class}/assessments": "GET" | "POST";
  "/classes/{class}/assistant": "GET" | "PATCH";
  "/classes/{class}/assistant-conversations": "GET";
  "/classes/{class}/assistant-usage": "GET";
  "/classes/{class}/construction": "GET" | "PATCH";
  "/classes/{class}/dify": "GET" | "PATCH";
  "/classes/{class}/dify/test": "POST";
  "/classes/{class}/faq": "GET" | "POST";
  "/classes/{class}/faq/{id}": "PATCH" | "DELETE";
  "/classes/{class}/faq/import": "POST";
  "/classes/{class}/grade-calculation": "GET" | "PATCH";
  "/classes/{class}/insights": "GET";
  "/classes/{class}/insights/advice": "POST";
  "/classes/{class}/insights/alerts/{alert}": "GET" | "PATCH";
  "/classes/{class}/insights/alerts/{alert}/ack": "POST";
  "/classes/{class}/insights/rules": "GET" | "PATCH";
  "/classes/{class}/insights/scan": "POST";
  "/classes/{class}/items/{item}/learning": "POST";
  "/classes/{class}/knowledge": "GET";
  "/classes/{class}/knowledge/items/{item}": "PATCH";
  "/classes/{class}/knowledge/search": "POST";
  "/classes/{class}/progress": "GET";
  "/classes/{class}/questions": "GET" | "POST";
  "/classes/{class}/questions/{id}": "PATCH" | "DELETE";
  "/classes/{class}/statistics": "GET";
  "/classes/{class}/teaching-drafts": "GET" | "POST";
  "/classes/{class}/teaching-drafts/{draft}": "GET" | "PATCH" | "DELETE";
  "/classes/{class}/teaching-drafts/{draft}/apply": "POST";
  "/classes/{class}/teaching-render": "POST";
  "/classes/{id}": "GET";
  "/classes/{id}/academic": "POST";
  "/classes/{id}/collections": "GET" | "POST";
  "/classes/{id}/collections/{collection}": "DELETE";
  "/classes/{id}/comments": "GET" | "POST";
  "/classes/{id}/comments/{comment}": "PATCH";
  "/classes/{id}/copy": "POST";
  "/classes/{id}/delete": "POST";
  "/classes/{id}/features": "GET" | "PATCH";
  "/classes/{id}/gradebook": "GET";
  "/classes/{id}/invites": "GET" | "POST";
  "/classes/{id}/invites/{token}": "PATCH";
  "/classes/{id}/members": "GET" | "POST";
  "/classes/{id}/members/bulk": "POST";
  "/classes/{id}/settings": "PATCH";
  "/classes/{id}/transfer": "POST";
  "/classes/bulk": "POST";
  "/collections": "GET" | "POST";
  "/collections/{id}": "PATCH";
  "/collections/{id}/collaborators": "GET" | "POST";
  "/collections/{id}/items": "GET" | "POST";
  "/collections/{id}/items/{item}": "PATCH";
  "/collections/{id}/items/{item}/revisions": "GET";
  "/collections/{id}/transfer": "POST";
  "/course-templates": "GET" | "POST";
  "/course-templates/{id}": "PATCH";
  "/course-templates/{id}/instantiate": "POST";
  "/features": "GET";
  "/health": "GET";
  "/jobs/{id}": "GET";
  "/jobs/{id}/cancel": "POST";
  "/jobs/{id}/events": "GET";
  "/jobs/{id}/retry": "POST";
  "/join/{token}": "POST";
  "/me": "GET";
  "/me/email-preferences": "GET" | "PATCH";
  "/me/local-credentials": "GET";
  "/me/local-credentials/password": "POST";
  "/me/mfa": "GET";
  "/me/mfa/factors/{id}": "DELETE";
  "/me/mfa/passkey/finish": "POST";
  "/me/mfa/passkey/start": "POST";
  "/me/mfa/recovery": "POST";
  "/me/mfa/totp/finish": "POST";
  "/me/mfa/totp/start": "POST";
  "/me/mfa/verify/passkey/finish": "POST";
  "/me/mfa/verify/passkey/start": "POST";
  "/me/mfa/verify/recovery": "POST";
  "/me/mfa/verify/totp": "POST";
  "/me/profile": "GET" | "PATCH";
  "/me/profile/avatar": "POST" | "DELETE";
  "/media/encoders": "GET";
  "/notifications": "GET";
  "/notifications/{id}/read": "POST";
  "/notifications/read-all": "POST";
  "/openapi.json": "GET";
  "/recycle-bin": "GET";
  "/recycle-bin/{kind}/{id}/restore": "POST";
  "/recycle-bin/restore-batch": "POST";
  "/storage/uploads": "POST";
  "/storage/uploads/{id}": "GET" | "DELETE";
  "/storage/uploads/{id}/complete": "POST";
  "/storage/uploads/{id}/parts/{position}": "POST" | "PUT";
  "/uploads": "POST";
  "/uploads/{id}": "GET";
  "/uploads/{id}/chunks/{position}": "PUT";
  "/uploads/{id}/complete": "POST";
  "/workspace/tasks": "GET";}

export type ApiMethod<P extends ApiPath> = ApiMethodMap[P];
export type ApiRuntimePath<P extends string = ApiPath> =
  P extends `${infer Head}{${string}}${infer Tail}` ? `${Head}${string}${ApiRuntimePath<Tail>}` : P;
export type ApiRequestPath = ApiRuntimePath | `${ApiRuntimePath}?${string}`;
export type OpenApiSchemaName = "Error";
export interface ErrorResponse { error: string }
