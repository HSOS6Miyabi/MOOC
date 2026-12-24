use crate::{App, auth, domain::Result};
use axum::{Json, extract::State, http::HeaderMap};
use serde_json::{Value, json};
use std::sync::{Arc, OnceLock};
pub fn spec_ref() -> &'static Value {
    static SPEC: OnceLock<Value> = OnceLock::new();
    SPEC.get_or_init(build)
}

pub fn spec() -> Value {
    spec_ref().clone()
}

fn build() -> Value {
    let mut paths = serde_json::Map::new();
    for (path, methods, tag) in [
        ("/auth/options", "get", "Identity"),
        ("/auth/admin", "post", "Identity"),
        ("/auth/passkey/start", "post", "Identity"),
        ("/auth/passkey/finish", "post", "Identity"),
        ("/admin/identity-providers", "get post", "Administration"),
        ("/admin/identity-providers/{id}", "patch", "Administration"),
        (
            "/admin/identity-providers/{id}/test",
            "post",
            "Administration",
        ),
        ("/auth/ldap/{id}", "post", "Identity"),
        ("/auth/oidc/{id}", "get", "Identity"),
        ("/auth/oidc/{id}/callback", "get", "Identity"),
        ("/auth/oauth2/{id}", "get", "Identity"),
        ("/auth/oauth2/{id}/callback", "get", "Identity"),
        ("/auth/local", "post", "Identity"),
        ("/admin/local-accounts", "get post", "Administration"),
        (
            "/admin/local-accounts/{name}/password",
            "post",
            "Administration",
        ),
        ("/me/local-credentials", "get", "Identity"),
        ("/me/local-credentials/password", "post", "Identity"),
        ("/admin/identity-merge", "post", "Administration"),
        ("/admin/users/{user}/identities", "get", "Administration"),
        ("/course-templates", "get post", "Teaching"),
        ("/course-templates/{id}", "patch delete", "Teaching"),
        ("/course-templates/{id}/instantiate", "post", "Teaching"),
        ("/admin/report-schedules", "get post", "Administration"),
        ("/admin/report-schedules/{id}", "patch", "Administration"),
        ("/admin/reports", "get post", "Administration"),
        ("/admin/reports/{id}", "get", "Administration"),
        ("/auth/branding", "get", "Identity"),
        ("/auth/branding/{kind}", "get", "Identity"),
        ("/auth/ldap", "post", "Identity"),
        ("/auth/cas", "get", "Identity"),
        ("/auth/cas/callback", "get", "Identity"),
        ("/auth/cas/callback/{source}", "get", "Identity"),
        ("/auth/logout", "post", "Identity"),
        ("/me", "get", "Identity"),
        ("/me/mfa", "get", "Identity"),
        ("/me/mfa/totp/start", "post", "Identity"),
        ("/me/mfa/totp/finish", "post", "Identity"),
        ("/me/mfa/passkey/start", "post", "Identity"),
        ("/me/mfa/passkey/finish", "post", "Identity"),
        ("/me/mfa/verify/totp", "post", "Identity"),
        ("/me/mfa/verify/passkey/start", "post", "Identity"),
        ("/me/mfa/verify/passkey/finish", "post", "Identity"),
        ("/me/mfa/verify/recovery", "post", "Identity"),
        ("/me/mfa/recovery", "post", "Identity"),
        ("/me/mfa/factors/{id}", "patch delete", "Identity"),
        ("/me/mfa/login-passkeys", "get", "Identity"),
        ("/me/mfa/login-passkeys/register/start", "post", "Identity"),
        ("/me/mfa/login-passkeys/register/finish", "post", "Identity"),
        (
            "/me/mfa/login-passkeys/{id}/activate/start",
            "post",
            "Identity",
        ),
        (
            "/me/mfa/login-passkeys/{id}/activate/finish",
            "post",
            "Identity",
        ),
        ("/me/mfa/login-passkeys/{id}", "patch delete", "Identity"),
        ("/me/profile", "get patch", "Identity"),
        ("/me/profile/avatar", "post delete", "Identity"),
        ("/me/profile/email", "post", "Identity"),
        ("/avatars/{id}", "get", "Identity"),
        ("/access-events", "get", "Identity"),
        ("/health", "get", "Service"),
        ("/openapi.json", "get", "Service"),
        ("/classes", "get post", "Classrooms"),
        ("/classes/{id}", "get", "Classrooms"),
        ("/classes/{id}/settings", "patch", "Classrooms"),
        ("/classes/{id}/members", "get post", "Classrooms"),
        ("/classes/{class}/staff-roles", "get post", "Classrooms"),
        (
            "/classes/{class}/staff-roles/{assignment}",
            "delete",
            "Classrooms",
        ),
        ("/classes/{class}/attendance", "get post", "Attendance"),
        ("/classes/{class}/attendance/summary", "get", "Attendance"),
        (
            "/classes/{class}/attendance/network-probe",
            "post",
            "Attendance",
        ),
        (
            "/classes/{class}/attendance/{id}",
            "get patch delete",
            "Attendance",
        ),
        (
            "/classes/{class}/attendance/{id}/records",
            "post",
            "Attendance",
        ),
        ("/classes/{class}/attendance/{id}/code", "get", "Attendance"),
        (
            "/classes/{class}/attendance/{id}/challenge",
            "post",
            "Attendance",
        ),
        (
            "/classes/{class}/attendance/{id}/submit",
            "post",
            "Attendance",
        ),
        ("/classes/{id}/invites", "get post", "Classrooms"),
        ("/classes/{id}/invites/{token}", "patch", "Classrooms"),
        ("/join/{token}", "post", "Classrooms"),
        (
            "/classes/{class}/grade-calculation",
            "get patch",
            "Statistics",
        ),
        ("/notifications", "get", "Notifications"),
        ("/notifications/{id}/read", "post", "Notifications"),
        ("/notifications/read-all", "post", "Notifications"),
        ("/admin/announcement-audiences", "get", "Administration"),
        ("/admin/announcements", "get post", "Administration"),
        ("/admin/smtp", "get patch", "Administration"),
        ("/admin/email-preferences", "get patch", "Administration"),
        ("/me/email-preferences", "get patch", "Notifications"),
        ("/features", "get", "Administration"),
        ("/admin/features", "get patch", "Administration"),
        ("/classes/{id}/features", "get patch", "Classrooms"),
        ("/admin/smtp/test", "post", "Administration"),
        ("/admin/users/{user}/details", "get", "Administration"),
        ("/admin/ai-management", "get", "Administration"),
        ("/admin/ai-providers", "post", "Administration"),
        ("/admin/ai-providers/{id}", "patch delete", "Administration"),
        ("/admin/ai-providers/{id}/test", "post", "Administration"),
        ("/admin/ai-assignments", "patch", "Administration"),
        ("/admin/ai-quotas", "post", "Administration"),
        ("/admin/ai-usage", "get", "Administration"),
        ("/admin/ai-calls", "get", "Administration"),
        ("/admin/knowledge", "get", "Administration"),
        ("/admin/knowledge/reindex", "post", "Administration"),
        ("/admin/knowledge/dify", "get", "Administration"),
        ("/admin/knowledge/dify/{id}", "get", "Administration"),
        ("/admin/ai-calls/{id}", "get", "Administration"),
        ("/admin/templates", "get post", "Administration"),
        ("/admin/templates/activate", "post", "Administration"),
        ("/admin/templates/preview", "post", "Administration"),
        ("/admin/ai-settings", "get patch", "Administration"),
        ("/admin/runtime-settings", "get patch", "Administration"),
        ("/admin/runtime-settings/test", "post", "Administration"),
        ("/admin/storage", "get post", "Administration"),
        ("/admin/storage/default", "post", "Administration"),
        ("/admin/storage/{id}", "patch", "Administration"),
        ("/admin/storage/{id}/test", "post", "Administration"),
        ("/storage/uploads", "post", "Media"),
        ("/storage/uploads/{id}", "get delete", "Media"),
        (
            "/storage/uploads/{id}/parts/{position}",
            "post put",
            "Media",
        ),
        ("/storage/uploads/{id}/complete", "post", "Media"),
        ("/admin/users", "get post", "Classrooms"),
        ("/admin/users/import", "post", "Administration"),
        ("/admin/users/bulk", "post", "Administration"),
        ("/academic-catalog", "get", "Administration"),
        ("/admin/academic-catalog", "post", "Administration"),
        ("/classes/bulk", "post", "Classrooms"),
        ("/classes/{id}/members/bulk", "post", "Classrooms"),
        ("/classes/{id}/transfer", "post", "Classrooms"),
        ("/classes/{id}/academic", "post", "Classrooms"),
        ("/classes/{id}/copy", "post", "Classrooms"),
        ("/classes/{id}/delete", "post", "Classrooms"),
        ("/collections/{id}/transfer", "post", "Content"),
        ("/classes/{id}/gradebook", "get", "Statistics"),
        ("/admin/users/{user}/profile", "get patch", "Administration"),
        (
            "/admin/users/{user}/profile/avatar",
            "post delete",
            "Administration",
        ),
        ("/admin/ai-test", "post", "Administration"),
        ("/admin/audit", "get", "Administration"),
        ("/admin/classrooms", "get", "Administration"),
        ("/admin/collections", "get", "Administration"),
        ("/admin/directory", "get", "Administration"),
        ("/admin/jobs", "get", "Administration"),
        ("/admin/jobs/batch", "post", "Administration"),
        ("/admin/files", "get", "Administration"),
        ("/admin/files/{id}", "get patch", "Administration"),
        ("/admin/maintenance", "get", "Administration"),
        ("/admin/maintenance/backup", "post", "Administration"),
        ("/admin/maintenance/plan/cancel", "post", "Administration"),
        ("/admin/maintenance/schedule", "patch", "Administration"),
        ("/admin/maintenance/state", "get", "Administration"),
        ("/admin/jobs/scheduling", "get patch", "Administration"),
        ("/admin/jobs/priority", "patch", "Administration"),
        ("/admin/jobs/{id}/priority", "patch", "Administration"),
        ("/admin/scheduled-tasks", "get", "Administration"),
        ("/admin/scheduled-tasks/{key}", "patch", "Administration"),
        ("/admin/scheduled-tasks/{key}/runs", "get", "Administration"),
        ("/admin/recycle-bin/cleanup", "post", "Administration"),
        ("/admin/overview", "get", "Administration"),
        ("/admin/roles", "get post", "Administration"),
        ("/admin/roles/{id}", "delete", "Administration"),
        ("/admin/role-assignments", "post", "Administration"),
        ("/admin/role-assignments/{id}", "delete", "Administration"),
        ("/classes/{class}/proctoring", "get", "Assessments"),
        ("/admin/security/accounts/{id}", "patch", "Administration"),
        ("/admin/security/alerts/{id}", "post", "Administration"),
        ("/admin/security/cleanup", "post", "Administration"),
        ("/admin/security/policy", "get patch", "Administration"),
        ("/admin/security/records/{kind}", "get", "Administration"),
        ("/admin/security/sessions/{id}", "delete", "Administration"),
        ("/admin/security/tokens/{id}", "patch", "Administration"),
        (
            "/admin/users/{user}/revoke-sessions",
            "post",
            "Administration",
        ),
        ("/classes/{class}/construction", "get patch", "Teaching"),
        ("/classes/{class}/teaching-drafts", "get post", "Teaching"),
        ("/classes/{class}/teaching-render", "post", "Teaching"),
        (
            "/classes/{class}/teaching-drafts/{draft}",
            "get patch delete",
            "Teaching",
        ),
        (
            "/classes/{class}/teaching-drafts/{draft}/apply",
            "post",
            "Teaching",
        ),
        ("/collections", "get post", "Content"),
        ("/collections/{id}", "patch", "Content"),
        ("/collections/{id}/collaborators", "get post", "Content"),
        ("/collections/{id}/run", "post", "Content"),
        ("/collections/{id}/items", "get post", "Content"),
        ("/collections/{id}/items/{item}", "patch", "Content"),
        ("/collections/{id}/items/{item}/revisions", "get", "Content"),
        ("/classes/{id}/collections", "get post", "Content"),
        (
            "/classes/{id}/collections/{collection}",
            "delete",
            "Content",
        ),
        ("/assets", "post", "Media"),
        ("/assets/recycle", "get", "Media"),
        ("/recycle-bin", "get", "Content"),
        ("/recycle-bin/{kind}/{id}/restore", "post", "Content"),
        ("/recycle-bin/restore-batch", "post", "Content"),
        ("/assets/{id}", "get", "Media"),
        ("/assets/{id}/metadata", "get", "Media"),
        ("/assets/{id}/preview", "get", "Media"),
        ("/assets/{id}/restore", "post", "Media"),
        ("/assets/{id}/original", "post", "Media"),
        ("/assets/{id}/encode", "post", "Media"),
        ("/assets/{id}/compatibility", "get post", "Media"),
        ("/assets/{id}/compatibility/events", "get", "Media"),
        ("/media/encoders", "get", "Media"),
        ("/uploads", "post", "Media"),
        ("/uploads/{id}", "get", "Media"),
        ("/uploads/{id}/chunks/{position}", "put", "Media"),
        ("/uploads/{id}/complete", "post", "Media"),
        ("/jobs/{id}", "get", "Tasks"),
        ("/jobs/{id}/events", "get", "Tasks"),
        ("/jobs/{id}/cancel", "post", "Tasks"),
        ("/jobs/{id}/retry", "post", "Tasks"),
        ("/classes/{id}/comments", "get post", "Discussion"),
        ("/classes/{id}/comments/{comment}", "patch", "Discussion"),
        ("/classes/{class}/items/{item}/learning", "post", "Learning"),
        ("/classes/{class}/progress", "get", "Learning"),
        ("/classes/{class}/statistics", "get", "Statistics"),
        (
            "/classes/{class}/assessment-statistics",
            "get",
            "Statistics",
        ),
        ("/classes/{class}/questions", "get post", "Assessments"),
        ("/classes/{class}/question-data", "post", "Assessments"),
        (
            "/classes/{class}/question-data/{file}",
            "get",
            "Assessments",
        ),
        (
            "/attempts/{id}/questions/{key}/data/{file}",
            "get",
            "Assessments",
        ),
        ("/attempts/{id}/editor-context/{key}", "get", "Assessments"),
        (
            "/assessments/{id}/editor-context/{key}",
            "get",
            "Assessments",
        ),
        (
            "/classes/{class}/questions/{id}",
            "patch delete",
            "Assessments",
        ),
        ("/classes/{class}/assessments", "get post", "Assessments"),
        ("/assessments/{id}", "get patch", "Assessments"),
        ("/assessments/{id}/start", "post", "Assessments"),
        ("/assessments/{id}/trial", "post", "Assessments"),
        ("/assessments/{id}/attempts", "get", "Assessments"),
        ("/assessments/{id}/secure", "get post", "Assessments"),
        ("/attempts/{id}", "get", "Assessments"),
        ("/attempts/{id}/assets/{asset}", "get", "Assessments"),
        (
            "/attempts/{id}/assets/{asset}/preview",
            "get",
            "Assessments",
        ),
        ("/attempts/{id}/answers", "patch", "Assessments"),
        ("/attempts/{id}/submit", "post", "Assessments"),
        ("/attempts/{id}/events", "post", "Assessments"),
        ("/attempts/{id}/grade", "post", "Assessments"),
        ("/attempts/{id}/regrade", "post", "Assessments"),
        ("/assessments/{id}/regrade", "post", "Assessments"),
        ("/attempts/{id}/reset-session", "post", "Assessments"),
        ("/attempts/{id}/run", "post", "Assessments"),
        ("/attempts/{id}/import-code", "post", "Assessments"),
        ("/attempts/{id}/jobs/{job}", "get", "Assessments"),
        ("/attempts/{id}/jobs/{job}/events", "get", "Assessments"),
        ("/attempts/{id}/quality", "get post", "Quality"),
        ("/attempts/{id}/quality/{report}/apply", "post", "Quality"),
        ("/assessments/{id}/similarity", "get post", "Quality"),
        ("/workspace/tasks", "get", "Workspace"),
        ("/classes/{class}/assistant", "get patch", "Assistant"),
        (
            "/classes/{class}/assistant-conversations",
            "get",
            "Assistant",
        ),
        ("/classes/{class}/assistant-usage", "get", "Assistant"),
        (
            "/assessments/{id}/evaluation",
            "get post patch",
            "Assessments",
        ),
        (
            "/assessments/{id}/evaluation/{target}",
            "get",
            "Assessments",
        ),
        (
            "/assessments/{id}/evaluation/reviews",
            "post",
            "Assessments",
        ),
        ("/classes/{class}/dify", "get patch", "Assistant"),
        ("/classes/{class}/dify/test", "post", "Assistant"),
        ("/classes/{class}/faq", "get post", "Assistant"),
        ("/classes/{class}/faq/import", "post", "Assistant"),
        ("/classes/{class}/faq/{id}", "patch delete", "Assistant"),
        ("/classes/{class}/knowledge", "get", "Assistant"),
        ("/classes/{class}/knowledge/search", "post", "Assistant"),
        (
            "/classes/{class}/knowledge/items/{item}",
            "patch",
            "Assistant",
        ),
        ("/classes/{class}/insights", "get", "Insights"),
        ("/classes/{class}/insights/rules", "get patch", "Insights"),
        ("/classes/{class}/insights/scan", "post", "Insights"),
        (
            "/classes/{class}/insights/alerts/{alert}",
            "get patch",
            "Insights",
        ),
        (
            "/classes/{class}/insights/alerts/{alert}/ack",
            "post",
            "Insights",
        ),
        ("/classes/{class}/insights/advice", "post", "Insights"),
        ("/assistant/options", "get", "Assistant"),
        ("/assistant/conversations", "get post", "Assistant"),
        (
            "/assistant/conversations/{id}",
            "get patch delete",
            "Assistant",
        ),
        (
            "/assistant/conversations/{id}/messages",
            "post",
            "Assistant",
        ),
        (
            "/assistant/conversations/{id}/messages/stream",
            "post",
            "Assistant",
        ),
    ] {
        let parameters: Vec<Value> = path
            .split('/')
            .filter_map(|part| part.strip_prefix('{').and_then(|s| s.strip_suffix('}')))
            .map(|name| json!({"name":name,"in":"path","required":true,"schema":{"type":"string"}}))
            .collect();
        let mut operations = serde_json::Map::new();
        for method in methods.split_whitespace() {
            let mut operation = json!({"tags":[tag],"summary":format!("{} {}",method.to_uppercase(),path),"parameters":parameters,"responses":{"200":{"description":"Success"},"201":{"description":"Created"},"400":{"description":"Invalid request","content":{"application/json":{"schema":{"$ref":"#/components/schemas/Error"}}}},"401":{"description":"Authentication required"},"403":{"description":"Access denied"},"404":{"description":"Not found"},"409":{"description":"Version or session conflict"},"423":{"description":"Secure exam or required profile completion restriction"},"428":{"description":"Multifactor authentication required"},"429":{"description":"Request limit reached"}}});
            if method == "get"
                && matches!(
                    path,
                    "/admin/jobs" | "/admin/audit" | "/admin/reports" | "/admin/announcements"
                )
            {
                let field = match path {
                    "/admin/jobs" => "updated_at",
                    "/admin/reports" => "generated_at",
                    _ => "created_at",
                };
                operation["parameters"] = json!([
                    {"name":"date_from","in":"query","required":false,"schema":{"type":"string","format":"date"},"description":format!("UTC day inclusive, on {field}")},
                    {"name":"date_to","in":"query","required":false,"schema":{"type":"string","format":"date"},"description":format!("UTC day inclusive, on {field}; exclusive next UTC midnight")}
                ]);
            }
            if method == "get" && path == "/admin/ai-calls" {
                operation["parameters"] = json!([
                    {"name":"days","in":"query","required":false,"schema":{"type":"integer","minimum":1,"maximum":365,"default":30},"description":"Rolling days when custom dates are absent"},
                    {"name":"date_from","in":"query","required":false,"schema":{"type":"string","format":"date"},"description":"Custom UTC day inclusive, both bounds required, at most 365 UTC days"},
                    {"name":"date_to","in":"query","required":false,"schema":{"type":"string","format":"date"},"description":"Custom UTC day inclusive; exclusive next UTC midnight"}
                ]);
            }
            if method == "get" && path == "/admin/scheduled-tasks/{key}/runs" {
                if let Some(parameters) = operation["parameters"].as_array_mut() {
                    parameters.extend([
                        json!({"name":"date_from","in":"query","required":false,"schema":{"type":"string","format":"date"},"description":"UTC day inclusive on started_at"}),
                        json!({"name":"date_to","in":"query","required":false,"schema":{"type":"string","format":"date"},"description":"UTC day inclusive; exclusive next UTC midnight"}),
                        json!({"name":"result","in":"query","required":false,"schema":{"type":"string","enum":["success","failed"]},"description":"Result within the latest 100 completed runs"})
                    ]);
                }
            }
            if path.starts_with("/auth/") || path == "/health" {
                operation["security"] = json!([]);
            }
            if path == "/access-events" {
                operation["responses"]["200"] = json!({
                    "description": "Current access mode and subsequent changes; a session event indicates expiry",
                    "content": {"text/event-stream": {"schema": {"type": "string"}}}
                });
            }
            if ["post", "patch", "put"].contains(&method) {
                let mime = if path == "/assets"
                    || path.ends_with("/import-code")
                    || path.ends_with("/profile/avatar")
                {
                    "multipart/form-data"
                } else if (path.contains("/chunks/") || path.contains("/parts/")) && method == "put"
                {
                    "application/octet-stream"
                } else {
                    "application/json"
                };
                operation["requestBody"] = json!({"required":true,"content":{mime:{"schema":if mime=="application/octet-stream"{json!({"type":"string","format":"binary"})}else if mime=="multipart/form-data"{json!({"type":"object","properties":{"file":{"type":"string","format":"binary"}}})}else{json!({"type":"object","additionalProperties":true})}}}});
            }
            if path == "/assets/{id}" || path.ends_with("/preview") {
                operation["responses"]["206"] =
                    json!({"description":"Partial content; accepts a single byte range"});
            }
            operations.insert(method.into(), operation);
        }
        paths.insert(path.into(), Value::Object(operations));
    }
    let mut spec = json!({"openapi":"3.0.3","info":{"title":"智慧课程平台 API","version":env!("CARGO_PKG_VERSION"),"description":"JSON requests use UTF-8. State-changing browser requests require an Origin matching PUBLIC_URL or ALLOWED_ORIGINS. See docs/API.md for request examples and permissions."},"servers":[{"url":"/api/v1"}],"security":[{"session":[]}],"paths":paths,"components":{"securitySchemes":{"session":{"type":"apiKey","in":"cookie","name":"smartcourse_session"}},"schemas":{"Error":{"type":"object","required":["error"],"properties":{"error":{"type":"string"}}}}}});
    crate::integration_schema::enrich(&mut spec);
    spec
}

pub fn guide_for_role(role: &str) -> String {
    include_str!("../../docs/AI_INTEGRATION_GUIDE.md")
        .lines()
        .filter(|line| role == "admin" || !line.starts_with("- Platform administration"))
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn branded_guide_for_role(role: &str, site_name: &str) -> String {
    guide_for_role(role)
        .replace("智慧课程平台 (SmartCourse)", "{{SITE_NAME}}")
        .replace("SmartCourse", "{{SITE_NAME}}")
        .replace("{{SITE_NAME}}", site_name)
}

pub fn for_role(role: &str) -> Value {
    let mut spec = spec();
    spec["paths"]
        .as_object_mut()
        .unwrap()
        .retain(|path, _| crate::integration::exposed(path, role));
    spec["info"]["description"] = json!(
        "SmartCourse staff API. Use a personal integration Bearer token or an authenticated browser session. Permissions are evaluated on every request. Discover class, collection, assessment and asset IDs through list operations; use existing revisions for updates. Confirm destructive actions and changes to grades, publication or exam restrictions."
    );
    spec["x-smartcourse-guide"] = json!(guide_for_role(role));
    spec["security"] = json!([{"bearer":[]},{"session":[]}]);
    spec["components"]["securitySchemes"]["bearer"] = json!({"type":"http","scheme":"bearer","description":"Personal, revocable integration token"});
    spec
}

fn manager_operation(method: &str, suffix: &str) -> bool {
    matches!(
        suffix,
        "/settings"
            | "/members"
            | "/members/bulk"
            | "/transfer"
            | "/academic"
            | "/copy"
            | "/delete"
            | "/gradebook"
            | "/invites"
            | "/invites/{token}"
            | "/collections/{collection}"
            | "/construction"
            | "/teaching-drafts"
            | "/teaching-drafts/{draft}"
            | "/teaching-drafts/{draft}/apply"
            | "/teaching-render"
            | "/questions"
            | "/questions/{id}"
            | "/assistant-usage"
            | "/grade-calculation"
            | "/dify"
            | "/dify/test"
            | "/faq/import"
            | "/faq/{id}"
            | "/knowledge/items/{item}"
            | "/insights/rules"
            | "/insights/scan"
            | "/insights/advice"
    ) || matches!(
        (method, suffix),
        ("post", "/collections" | "/assessments" | "/faq")
            | (
                "patch",
                "/assistant" | "/insights/alerts/{alert}" | "/features"
            )
    )
}

fn restrict_classes(spec: &mut Value, memberships: &[Value]) {
    spec["paths"]
        .as_object_mut()
        .unwrap()
        .retain(|path, methods| {
            let Some(rest) = path.strip_prefix("/classes/{") else {
                return true;
            };
            let Some((name, suffix)) = rest.split_once('}') else {
                return true;
            };
            methods.as_object_mut().unwrap().retain(|method, op| {
                let manages = manager_operation(method, suffix);
                let module = crate::features::module_for_path(path);
                let ids: Vec<Value> = memberships
                    .iter()
                    .filter(|row| !manages || row["role"] == "teacher")
                    .filter(|row| {
                        module.is_none_or(|key| {
                            row["enabled_modules"].as_array().is_none_or(|modules| {
                                modules.iter().any(|module| module.as_str() == Some(key))
                            })
                        })
                    })
                    .map(|row| row["class_id"].clone())
                    .collect();
                if ids.is_empty() {
                    return false;
                }
                op["x-smartcourse-class-access"] = json!(if manages { "manage" } else { "member" });
                if let Some(parameters) = op["parameters"].as_array_mut() {
                    for parameter in parameters {
                        if parameter["in"] == "path" && parameter["name"] == name {
                            parameter["schema"]["enum"] = json!(ids);
                        }
                    }
                }
                true
            });
            !methods.as_object().unwrap().is_empty()
        });
}

pub async fn for_account(app: &App, user: &auth::User, headers: &HeaderMap) -> Result<Value> {
    crate::integration::require_staff(user)?;
    let read_only = headers.contains_key("authorization")
        && crate::integration::token_read_only(app, headers).await?;
    let mut spec = for_role(&user.platform_role);
    let branding = crate::branding::load(app).await?;
    let title = branding["api_title"].as_str().unwrap_or("智慧课程平台 API");
    let description = branding["api_description"].as_str().unwrap_or("");
    let site_name = branding["name"].as_str().unwrap_or("智慧课程平台");
    spec["info"]["title"] = json!(title);
    spec["info"]["description"] = json!(format!(
        "{description}\n\n{}",
        spec["info"]["description"]
            .as_str()
            .unwrap_or("")
            .replacen("SmartCourse", site_name, 1)
    ));
    spec["info"]["x-logo"] = json!({"url":format!("{}{}",app.public_url.trim_end_matches('/'),branding["logo_url"].as_str().filter(|value| !value.is_empty()).unwrap_or("/favicon.svg"))});
    spec["x-smartcourse-guide"] = json!(branded_guide_for_role(&user.platform_role, site_name));
    spec["servers"] = json!([{"url":format!("{}/api/v1",app.public_url.trim_end_matches('/'))}]);
    let keys = crate::features::module_keys();
    let enabled: Vec<String> = sqlx::query_scalar(
        "SELECT key FROM unnest($1::text[]) AS modules(key) WHERE feature_enabled(key)",
    )
    .bind(&keys)
    .fetch_all(&app.db)
    .await?;
    spec["paths"].as_object_mut().unwrap().retain(|path, _| {
        crate::features::module_for_path(path)
            .is_none_or(|key| enabled.iter().any(|module| module == key))
    });
    let classes: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('class_id',m.class_id,'role',m.role,'enabled_modules',
            (SELECT COALESCE(jsonb_agg(key),'[]'::jsonb) FROM unnest($2::text[]) AS modules(key)
             WHERE feature_enabled(key,m.class_id)))
         FROM members m JOIN classes c ON c.id=m.class_id
         WHERE m.user_id=$1 AND m.status='active' AND c.deleted_at IS NULL ORDER BY m.class_id",
    )
    .bind(user.id)
    .bind(&keys)
    .fetch_all(&app.db)
    .await?;
    if user.platform_role != "admin" {
        restrict_classes(&mut spec, &classes);
    }
    if read_only {
        spec["paths"].as_object_mut().unwrap().retain(|_, methods| {
            let operations = methods.as_object_mut().unwrap();
            operations.retain(|method, _| method == "get" || method == "head");
            !operations.is_empty()
        });
    }
    spec["x-smartcourse-access"] = json!({"platform_role":user.platform_role,"all_classes":user.platform_role=="admin","active_memberships":classes,"read_only":read_only});
    Ok(spec)
}

pub async fn document(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    Ok(Json(for_account(&app, &user, &headers).await?))
}
