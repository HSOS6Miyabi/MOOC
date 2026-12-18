use serde_json::{Map, Value, json};

const CATALOG: &str = include_str!("integration_catalog.txt");

pub fn operation_id(method: &str, path: &str) -> String {
    let name = path
        .trim_start_matches('/')
        .replace(['/', '-', '.'], "_")
        .replace(['{', '}'], "");
    format!("{}_{}", method.to_ascii_lowercase(), name)
}

fn field_type(kind: &str) -> Value {
    match kind {
        "uuid" => json!({"type":"string","format":"uuid"}),
        "nullableuuid" => json!({"type":"string","format":"uuid","nullable":true}),
        "nullableinteger" => json!({"type":"integer","nullable":true}),
        "datetime" => json!({"type":"string","format":"date-time"}),
        "nullabledatetime" => json!({"type":"string","format":"date-time","nullable":true}),
        "object" => json!({"type":"object","additionalProperties":true}),
        "array" => json!({"type":"array","items":{}}),
        "uuidarray" => json!({"type":"array","items":{"type":"string","format":"uuid"}}),
        "recycleentryarray" => {
            let (properties, required) = fields(
                "kind:class/collection/item/comment/assessment/question/faq/draft/conversation/asset!,id:uuid!",
            );
            json!({"type":"array","maxItems":100,"items":{"type":"object","properties":properties,"required":required,"additionalProperties":false}})
        }
        "accountconfirmationarray" => {
            let (properties, required) = fields(
                "id:uuid!,username:string!,expected_role:admin/teacher/student!,expected_enabled:boolean!",
            );
            json!({"type":"array","items":{"type":"object","properties":properties,"required":required,"additionalProperties":false}})
        }
        "userimportarray" | "classimportarray" | "memberarray" => {
            let (properties, required) = fields(match kind {
                "userimportarray" => {
                    "username:string!,display_name:string!,role:teacher/student,identity_source:string,email:string,student_no:string,department:string,organization_id:nullableuuid"
                }
                "classimportarray" => {
                    "name:string!,description:string,owner_username:string,organization_id:nullableuuid,period_id:nullableuuid"
                }
                _ => {
                    "username:string!,role:teacher/student,status:active/pending/removed,approve_only:boolean"
                }
            });
            json!({"type":"array","items":{"type":"object","properties":properties,"required":required,"additionalProperties":false}})
        }
        "questionarray" => {
            let (properties, required) = fields(
                "id:string!,type:single/multiple/fill/open/java!,prompt:string!,description:string,points:number,options:array,answer:any,tests:array,junit:string,junit_classes:array,junit_weights:object,starter_files:array,dependencies:array,samples:array,entrypoint:string,language:java/kotlin/python,jdk_target:integer,runtime_files:array,judge_mode:stdin/junit,exact_output:boolean,time_limit_ms:integer,memory_limit_mb:integer,topics:array,difficulty:string,trim:boolean,ignore_case:boolean,public_junit:string,public_junit_classes:array,attachments:array",
            );
            json!({"type":"array","items":{"type":"object","properties":properties,"required":required,"additionalProperties":true}})
        }
        "binary" => json!({"type":"string","format":"binary"}),
        "any" => json!({}),
        other if other.contains('/') => {
            json!({"type":"string","enum":other.split('/').collect::<Vec<_>>()})
        }
        other => json!({"type":other}),
    }
}

fn fields(raw: &str) -> (Map<String, Value>, Vec<String>) {
    let mut properties = Map::new();
    let mut required = Vec::new();
    for entry in raw.split(',').filter(|s| !s.is_empty()) {
        let (name, kind) = entry.split_once(':').expect("catalog field");
        let mut schema = field_type(kind.trim_end_matches('!'));
        schema["description"] = json!(name.replace('_', " "));
        if kind.ends_with('!') {
            required.push(name.to_owned());
        }
        properties.insert(name.into(), schema);
    }
    (properties, required)
}

pub fn enrich(spec: &mut Value) {
    for line in CATALOG.lines().filter(|s| !s.is_empty()) {
        let columns: Vec<_> = line.split('|').collect();
        let (method, path) = columns[0].split_once(' ').expect("catalog method");
        let verb = method.to_ascii_lowercase();
        let op = &mut spec["paths"][path][&verb];
        assert!(op.is_object(), "missing route {method} {path}");
        op["operationId"] = json!(operation_id(method, path));
        op["summary"] = json!(columns[1]);
        op["description"] = json!(format!(
            "{}. Access is checked against the authenticated user's current permissions. Discover IDs from list or detail operations; do not invent IDs. Inspect existing state before mutations and obtain confirmation for publication, deletion, grading and security changes.",
            columns[1]
        ));
        op["x-platform-roles"] = if path.starts_with("/admin/") {
            json!(["admin"])
        } else {
            json!(["admin", "teacher"])
        };
        if let Some((code, kind)) =
            include_str!("authorization_routes.tsv")
                .lines()
                .find_map(|line| {
                    let mut fields = line.split('\t');
                    let verb = fields.next()?;
                    let route = fields.next()?;
                    let code = fields.next()?;
                    let kind = fields.next()?;
                    (verb == method && route == path).then_some((code, kind))
                })
        {
            op["x-delegated-permission"] = json!(code);
            op["x-permission-scope"] = json!(kind);
        }
        if path.starts_with("/admin/templates") {
            op["x-permission-scope"] = json!("global");
            op["x-delegated-permissions-by-family"] =
                if method == "GET" || path.ends_with("/preview") {
                    json!({"prompt":"system.ai.read","mail":"system.smtp.read"})
                } else {
                    json!({"prompt":"system.ai.write","mail":"system.smtp.write"})
                };
        }
        let (properties, required) = fields(columns[2]);
        if !properties.is_empty() {
            let mime = if path == "/assets" || path.ends_with("/import-code") {
                "multipart/form-data"
            } else if method == "PUT" {
                "application/octet-stream"
            } else {
                "application/json"
            };
            let schema = if mime == "application/octet-stream" {
                json!({"type":"string","format":"binary"})
            } else {
                json!({"type":"object","properties":properties,"required":required,"additionalProperties":true})
            };
            op["requestBody"] = json!({"required":true,"content":{(mime):{"schema":schema}}});
        } else if let Some(object) = op.as_object_mut() {
            object.remove("requestBody");
        }
        let (query, query_required) = fields(columns[3]);
        if let Some(parameters) = op["parameters"].as_array_mut() {
            for p in parameters.iter_mut() {
                let name = p["name"].as_str().unwrap_or("");
                p["schema"] = if name == "position" || path == "/notifications/{id}/read" {
                    json!({"type":"integer","minimum":0})
                } else if name == "token"
                    || (name == "key" && path.starts_with("/admin/scheduled-tasks/"))
                {
                    json!({"type":"string"})
                } else {
                    json!({"type":"string","format":"uuid"})
                };
            }
            for (name, schema) in query {
                parameters.push(json!({"name":name,"in":"query","required":query_required.contains(&name),"schema":schema}));
            }
        }
        let mime = if path.ends_with("/events") && method == "GET" || path.ends_with("/stream") {
            "text/event-stream"
        } else if (path.starts_with("/assets/")
            && (path.ends_with("/{id}") || path.ends_with("/preview")))
            || (path.starts_with("/attempts/") && path.contains("/assets/"))
        {
            "application/octet-stream"
        } else {
            "application/json"
        };
        let response_schema = if mime == "application/octet-stream" {
            json!({"type":"string","format":"binary"})
        } else if mime == "text/event-stream" {
            json!({"type":"string"})
        } else {
            json!({})
        };
        op["responses"]["200"]["content"] = json!({(mime):{"schema":response_schema}});
        op["responses"]["204"] =
            json!({"description":"Operation completed without a response body"});
    }
}

pub fn mcp_schema(schema: &Value) -> Value {
    let mut schema = schema.clone();
    if let Some(object) = schema.as_object_mut() {
        if object.remove("nullable") == Some(json!(true)) {
            if let Some(kind) = object.get("type").cloned() {
                object.insert("type".into(), json!([kind, "null"]));
            }
        }
        if object.get("format") == Some(&json!("binary")) {
            object.remove("format");
            object.insert("contentEncoding".into(), json!("base64"));
            object.insert("description".into(), json!("Base64-encoded file bytes"));
        }
        if let Some(properties) = object.get_mut("properties").and_then(Value::as_object_mut) {
            for schema in properties.values_mut() {
                *schema = mcp_schema(schema);
            }
        }
        if let Some(items) = object.get_mut("items") {
            *items = mcp_schema(items);
        }
    }
    schema
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn catalog_covers_every_exposed_operation() {
        let spec = crate::openapi::spec();
        let mut ids = HashSet::new();
        for (path, methods) in spec["paths"].as_object().unwrap() {
            if !crate::integration::exposed(path, "admin") {
                continue;
            }
            for (method, operation) in methods.as_object().unwrap() {
                let id = operation["operationId"]
                    .as_str()
                    .unwrap_or_else(|| panic!("missing catalog entry: {method} {path}"));
                assert!(ids.insert(id), "duplicate operation ID: {id}");
                assert!(operation["description"].is_string());
            }
        }
    }
}
