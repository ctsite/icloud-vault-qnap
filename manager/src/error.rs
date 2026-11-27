//! The page API's error envelope (docs/api.md, "Errors"): an HTTP status, a stable English code, the message as a
//! Msg for the page and as English text for logs.

use crate::msg::Msg;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

/// Field errors of a request body: path → message.
pub type Fields = BTreeMap<String, Msg>;

#[derive(Debug, Clone, PartialEq)]
pub struct ApiError {
    pub status: u16,
    pub code: &'static str,
    pub msg: Msg,
    pub fields: Option<Box<Fields>>,
    pub details: Option<Box<Value>>,
}

impl ApiError {
    pub fn new(status: u16, code: &'static str, msg: Msg) -> Self {
        ApiError { status, code, msg, fields: None, details: None }
    }

    pub fn bad_request() -> Self {
        Self::new(400, "bad_request", msg!("The request was not understood"))
    }

    pub fn validation(fields: Fields) -> Self {
        ApiError { fields: Some(Box::new(fields)), ..Self::new(422, "validation", msg!("Check the fields marked in red")) }
    }

    pub fn field(path: &str, msg: Msg) -> Self {
        let mut f = Fields::new();
        f.insert(path.to_string(), msg);
        Self::validation(f)
    }

    pub fn not_found() -> Self {
        Self::new(404, "not_found", msg!("Not found"))
    }

    pub fn method_not_allowed() -> Self {
        Self::new(405, "method_not_allowed", msg!("The request was not understood"))
    }

    pub fn busy(job_id: Option<&str>) -> Self {
        ApiError {
            details: Some(Box::new(json!({ "jobId": job_id }))),
            ..Self::new(409, "busy", msg!("Another task is still running. Wait for it to finish."))
        }
    }

    pub fn internal(error: &str) -> Self {
        Self::new(500, "internal", msg!("Something went wrong on the NAS: {error}", error = error))
    }

    pub fn with_details(mut self, details: Value) -> Self {
        self.details = Some(Box::new(details));
        self
    }

    /// The English sentence (`error.message`).
    pub fn message(&self) -> String {
        self.msg.english()
    }

    pub fn to_json(&self) -> Value {
        let mut e = Map::new();
        e.insert("code".into(), json!(self.code));
        e.insert("message".into(), json!(self.message()));
        e.insert("msg".into(), json!(self.msg));
        if let Some(f) = &self.fields {
            e.insert("fields".into(), json!(f));
        }
        if let Some(d) = &self.details {
            e.insert("details".into(), (**d).clone());
        }
        json!({ "ok": false, "error": e })
    }
}

impl From<crate::docker::DockerError> for ApiError {
    fn from(e: crate::docker::DockerError) -> Self {
        use crate::docker::DockerError;
        match &e {
            DockerError::Unavailable(_) => ApiError::new(503, "docker_unavailable", msg!("Container Station is not running")),
            _ => ApiError::new(502, "docker_error", msg!("Docker reported an error: {error}", error = e.detail())),
        }
    }
}

impl From<std::io::Error> for ApiError {
    fn from(e: std::io::Error) -> Self {
        ApiError::internal(&e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_envelope_holds_the_message_twice() {
        let e = ApiError::field("folders.data", msg!("Choose a folder"));
        let v = e.to_json();
        assert_eq!(v["ok"], false);
        assert_eq!(v["error"]["code"], "validation");
        assert_eq!(e.status, 422);
        assert_eq!(v["error"]["message"], "Check the fields marked in red");
        assert_eq!(v["error"]["fields"]["folders.data"], json!({ "key": "Choose a folder" }));
        let b = ApiError::busy(Some("j1")).to_json();
        assert_eq!(b["error"]["details"]["jobId"], "j1");
    }
}
