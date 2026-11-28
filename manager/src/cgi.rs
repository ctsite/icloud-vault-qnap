//! The CGI front: reads the request from the environment and standard input, checks where it comes from and who
//! sends it, routes it and writes the answer. Two callers, two kinds of authentication, never mixed: the page
//! (`/v1/…`, a QTS administrator's session, request-forgery checks) and the service (`/service/v1/…`, the bearer
//! token of its container).

use crate::api::{self, Reply, Req};
use crate::docker::Docker;
use crate::error::ApiError;
use crate::protocol::{self, ProtoError};
use crate::store::Store;
use serde_json::{Value, json};
use std::io::{Read, Write};

pub const MAX_BODY: usize = 64 * 1024;

fn env(k: &str) -> String {
    std::env::var(k).unwrap_or_default()
}

/// The method after `X-Icv-Method` (only `POST` may be turned into `PUT` or `DELETE`).
pub fn effective_method(method: &str, override_header: &str) -> Result<String, ApiError> {
    let m = method.to_ascii_uppercase();
    let o = override_header.trim().to_ascii_uppercase();
    if o.is_empty() {
        return Ok(m);
    }
    if m == "POST" && (o == "PUT" || o == "DELETE") {
        return Ok(o);
    }
    Err(ApiError::bad_request())
}

fn origin_authority(origin: &str) -> Option<(String, String)> {
    let (scheme, rest) = origin.split_once("://")?;
    let auth = rest.split('/').next()?.to_ascii_lowercase();
    Some((scheme.to_ascii_lowercase(), auth))
}

fn strip_default_port(auth: &str, scheme: &str) -> String {
    match (scheme, auth.rsplit_once(':')) {
        ("https", Some((h, "443"))) | ("http", Some((h, "80"))) => h.to_string(),
        _ => auth.to_string(),
    }
}

/// When there is an `Origin`, its host and port must be those of `Host`.
pub fn origin_ok(origin: &str, host: &str, https: bool) -> bool {
    if origin.is_empty() {
        return true;
    }
    let Some((scheme, auth)) = origin_authority(origin) else { return false };
    let host_scheme = if https { "https" } else { "http" };
    strip_default_port(&auth, &scheme) == strip_default_port(&host.to_ascii_lowercase(), host_scheme)
}

/// The checks that come before the session: request forgery.
pub fn precheck(method: &str, icv_request: &str, origin: &str, host: &str, https: bool) -> Result<(), ApiError> {
    if method != "GET" && icv_request.trim() != "1" {
        return Err(ApiError::new(403, "missing_header", msg!("This request did not come from the management page")));
    }
    if !origin_ok(origin, host, https) {
        return Err(ApiError::new(403, "bad_origin", msg!("This request did not come from the management page")));
    }
    Ok(())
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        422 => "Unprocessable Entity",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "Error",
    }
}

fn head(status: u16, content_type: &str, extra: &str) -> String {
    format!(
        "Status: {status} {}\r\nContent-Type: {content_type}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n{extra}\r\n",
        reason(status)
    )
}

/// The page's answer: the envelope, or a file.
pub fn page_response(result: &Result<Reply, ApiError>) -> Vec<u8> {
    match result {
        Ok(Reply::Json(status, v)) => {
            let mut out = head(*status, "application/json; charset=utf-8", "").into_bytes();
            out.extend_from_slice(json!({ "ok": true, "data": v }).to_string().as_bytes());
            out
        }
        Ok(Reply::File { name, bytes }) => {
            let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c)).collect();
            let mut out =
                head(200, "text/plain; charset=utf-8", &format!("Content-Disposition: attachment; filename=\"{safe}\"\r\n")).into_bytes();
            out.extend_from_slice(bytes);
            out
        }
        Err(e) => {
            let mut out = head(e.status, "application/json; charset=utf-8", "").into_bytes();
            out.extend_from_slice(e.to_json().to_string().as_bytes());
            out
        }
    }
}

/// The service's answer: the protocol's JSON as it is.
pub fn service_response(result: &Result<(u16, Value), ProtoError>) -> Vec<u8> {
    let (status, body) = match result {
        Ok((s, v)) => (*s, v),
        Err(e) => (e.status, &e.body),
    };
    let mut out = head(status, "application/json; charset=utf-8", "").into_bytes();
    out.extend_from_slice(body.to_string().as_bytes());
    out
}

fn read_body() -> Result<Vec<u8>, ApiError> {
    let len: usize = match env("CONTENT_LENGTH").trim() {
        "" => 0,
        n => n.parse().map_err(|_| ApiError::bad_request())?,
    };
    if len > MAX_BODY {
        return Err(ApiError::bad_request());
    }
    let mut body = Vec::with_capacity(len);
    std::io::stdin().take(len as u64).read_to_end(&mut body)?;
    Ok(body)
}

fn handle_page(path: &str) -> Result<Reply, ApiError> {
    let method = effective_method(&env("REQUEST_METHOD"), &env("HTTP_X_ICV_METHOD"))?;
    let https = env("HTTPS").eq_ignore_ascii_case("on") || env("REQUEST_SCHEME") == "https";
    precheck(&method, &env("HTTP_X_ICV_REQUEST"), &env("HTTP_ORIGIN"), &env("HTTP_HOST"), https)?;
    let body = read_body()?;
    let store = Store::open();
    let user = crate::auth::check(&store, &env("HTTP_COOKIE"), &env("REMOTE_ADDR"))?;
    let req = Req::new(&method, path, &env("QUERY_STRING"), body);
    api::route(&req, &store, &user.name)
}

/// A request body of the service as JSON (an empty one is `{}`).
fn json_body(body: &[u8]) -> Result<Value, ProtoError> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(json!({}));
    }
    serde_json::from_slice(body).map_err(|_| ProtoError { status: 400, body: json!({ "code": "bad_request" }) })
}

fn handle_service(path: &str) -> Result<(u16, Value), ProtoError> {
    let bad = || ProtoError { status: 400, body: json!({ "code": "bad_request" }) };
    let method = env("REQUEST_METHOD").to_ascii_uppercase();
    let len: usize = env("CONTENT_LENGTH").trim().parse().unwrap_or(0);
    if len > MAX_BODY {
        return Err(bad());
    }
    let d = Docker::from_env();
    protocol::authorized(&d, &env("HTTP_AUTHORIZATION"))?;
    let mut body = Vec::with_capacity(len);
    let _ = std::io::stdin().take(len as u64).read_to_end(&mut body);
    let store = Store::open();
    let p: Vec<&str> = path.trim_matches('/').split('/').collect();
    let not_found = || ProtoError { status: 404, body: json!({ "code": "not_found" }) };
    let wrong_method = || ProtoError { status: 405, body: json!({ "code": "method_not_allowed" }) };
    match p.as_slice() {
        ["info"] if method == "GET" => Ok((200, protocol::info())),
        ["upgrades"] if method == "POST" => protocol::order(&store, &d, &json_body(&body)?),
        ["upgrades", id] if method == "GET" => protocol::job(&store, id),
        ["upgrades", id] if method == "DELETE" => protocol::cancel(&store, id),
        ["upgrades", id, "proceed"] if method == "POST" => protocol::proceed(&store, id),
        ["network"] if method == "GET" => protocol::network(&d),
        ["network", "ports", "check"] if method == "POST" => protocol::ports_check(&d, &json_body(&body)?),
        ["network", "ports"] if method == "POST" => protocol::ports_order(&store, &d, &json_body(&body)?),
        ["network", "ports", id] if method == "GET" => protocol::ports_job(&store, id),
        ["network", "ports", id] if method == "DELETE" => protocol::ports_cancel(&store, id),
        ["network", "ports", id, "proceed"] if method == "POST" => protocol::ports_proceed(&store, id),
        ["info"]
        | ["upgrades"]
        | ["upgrades", _]
        | ["upgrades", _, "proceed"]
        | ["network"]
        | ["network", "ports"]
        | ["network", "ports", _]
        | ["network", "ports", _, "proceed"] => Err(wrong_method()),
        _ => Err(not_found()),
    }
}

pub fn run() -> i32 {
    let path = env("PATH_INFO");
    let out = if let Some(rest) = path.strip_prefix("/service/v1") {
        let rest = rest.to_string();
        let result = match std::panic::catch_unwind(move || handle_service(&rest)) {
            Ok(r) => r,
            Err(_) => Err(ProtoError { status: 500, body: json!({ "code": "internal" }) }),
        };
        service_response(&result)
    } else if let Some(rest) = path.strip_prefix("/v1") {
        let rest = rest.to_string();
        let result = match std::panic::catch_unwind(move || handle_page(&rest)) {
            Ok(r) => r,
            Err(_) => Err(ApiError::internal("an unexpected error occurred")),
        };
        page_response(&result)
    } else {
        page_response(&Err(ApiError::not_found()))
    };
    let mut stdout = std::io::stdout().lock();
    let _ = stdout.write_all(&out);
    let _ = stdout.flush();
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn method_override() {
        assert_eq!(effective_method("POST", "PUT").unwrap(), "PUT");
        assert_eq!(effective_method("post", "delete").unwrap(), "DELETE");
        assert_eq!(effective_method("GET", "").unwrap(), "GET");
        assert!(effective_method("GET", "DELETE").is_err(), "a GET cannot become a DELETE");
        assert!(effective_method("POST", "PATCH").is_err());
    }

    #[test]
    fn origin_rules() {
        assert!(origin_ok("", "nas:8080", false));
        assert!(origin_ok("http://NAS:8080", "nas:8080", false));
        assert!(origin_ok("https://nas.example.com", "nas.example.com:443", true));
        assert!(!origin_ok("http://evil.example", "nas:8080", false));
        assert!(!origin_ok("http://nas:8081", "nas:8080", false));
        assert!(!origin_ok("null", "nas:8080", false));
    }

    #[test]
    fn forgery_checks() {
        assert!(precheck("GET", "", "", "nas", false).is_ok());
        assert_eq!(precheck("POST", "", "", "nas", false).unwrap_err().code, "missing_header");
        assert!(precheck("POST", "1", "http://nas", "nas", false).is_ok());
        assert_eq!(precheck("DELETE", "1", "http://other", "nas", false).unwrap_err().code, "bad_origin");
    }

    #[test]
    fn answers() {
        let ok = String::from_utf8(page_response(&Ok(Reply::Json(202, json!({ "jobId": "j1" }))))).unwrap();
        assert!(ok.starts_with("Status: 202 Accepted\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n"));
        assert!(ok.ends_with("\r\n\r\n{\"data\":{\"jobId\":\"j1\"},\"ok\":true}"));
        let f = String::from_utf8(page_response(&Ok(Reply::File { name: "a\"b.log".into(), bytes: b"x".to_vec() }))).unwrap();
        assert!(f.contains("Content-Disposition: attachment; filename=\"ab.log\"\r\n"));
        let e = String::from_utf8(service_response(&Err(ProtoError { status: 401, body: json!({ "code": "unauthorized" }) }))).unwrap();
        assert!(e.starts_with("Status: 401 Unauthorized\r\n") && e.ends_with("{\"code\":\"unauthorized\"}"));
    }
}
