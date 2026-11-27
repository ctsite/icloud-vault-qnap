//! Text for people. The manager never writes a sentence in a particular language: it sends a `Msg`, an English
//! sentence with `{placeholder}` names (the key of the page's translation file) and the values to put in them
//! (docs/api.md, "Messages"). `english()` fills in the English sentence for logs, the command line and the service's
//! protocol.
//!
//! Every Msg is made with the `msg!` macro and a string literal, so the keys can be checked against the list in
//! docs/api.md (see the tests below).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Msg {
    pub key: String,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub args: Map<String, Value>,
}

/// Values a placeholder can take: text or a whole number.
pub trait IntoArg {
    fn into_arg(self) -> Value;
}

impl IntoArg for &str {
    fn into_arg(self) -> Value {
        Value::String(self.to_string())
    }
}

impl IntoArg for String {
    fn into_arg(self) -> Value {
        Value::String(self)
    }
}

impl IntoArg for &String {
    fn into_arg(self) -> Value {
        Value::String(self.clone())
    }
}

macro_rules! number_arg {
    ($($t:ty),*) => {
        $(impl IntoArg for $t {
            fn into_arg(self) -> Value {
                Value::from(self)
            }
        })*
    };
}

number_arg!(u8, u16, u32, u64, usize, i32, i64);

/// The `{name}` placeholders of a key, in order of appearance.
pub fn placeholders(key: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = key;
    while let Some(start) = rest.find('{') {
        let after = &rest[start + 1..];
        match after.find('}') {
            Some(end) if is_name(&after[..end]) => {
                out.push(after[..end].to_string());
                rest = &after[end + 1..];
            }
            _ => rest = after,
        }
    }
    out
}

/// A placeholder name: camelCase letters and digits, starting with a lower-case letter.
fn is_name(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b[0].is_ascii_lowercase() && b.iter().all(|c| c.is_ascii_alphanumeric())
}

impl Msg {
    /// Only for the `msg!` macro: keys are always string literals.
    #[doc(hidden)]
    pub fn new(key: &str) -> Msg {
        Msg { key: key.to_string(), args: Map::new() }
    }

    pub fn arg(mut self, name: &str, value: impl IntoArg) -> Msg {
        self.args.insert(name.to_string(), value.into_arg());
        self
    }

    /// The English sentence with the arguments filled in.
    pub fn english(&self) -> String {
        let mut out = self.key.clone();
        for p in placeholders(&self.key) {
            let value = match self.args.get(&p) {
                Some(Value::String(s)) => s.clone(),
                Some(v) => v.to_string(),
                None => continue,
            };
            out = out.replace(&format!("{{{p}}}"), &value);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;
    use std::path::Path;

    #[test]
    fn fills_in_and_serialises() {
        let m = msg!("Waiting for the health check, {seconds} / {limit} seconds", seconds = 18u32, limit = 120u32);
        assert_eq!(m.english(), "Waiting for the health check, 18 / 120 seconds");
        assert_eq!(
            serde_json::to_value(&m).unwrap(),
            serde_json::json!({ "key": "Waiting for the health check, {seconds} / {limit} seconds", "args": { "seconds": 18, "limit": 120 } })
        );
        assert_eq!(serde_json::to_string(&msg!("Download the image")).unwrap(), r#"{"key":"Download the image"}"#);
        let n = msg!("{doneBytes} of {totalBytes}", doneBytes = 5u64, totalBytes = 10u64);
        assert_eq!(n.english(), "5 of 10");
    }

    #[test]
    fn finds_placeholders() {
        assert_eq!(placeholders("{doneBytes} of {totalBytes}"), ["doneBytes", "totalBytes"]);
        assert!(placeholders("No {Upper} or { spaced } or {}").is_empty());
    }

    /// Every string literal given to `msg!` in the sources, with the names of its arguments.
    fn keys_in_sources() -> Vec<(String, String, Vec<String>)> {
        let mut out = Vec::new();
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files: Vec<_> = std::fs::read_dir(&src).unwrap().flatten().map(|e| e.path()).collect();
        files.sort();
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            // The tests of a file may use any text.
            let code = text.split("#[cfg(test)]").next().unwrap_or("");
            let code: String = code.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
            let code = code.as_str();
            let name = file.file_name().unwrap().to_string_lossy().to_string();
            let mut rest = code;
            while let Some(at) = rest.find("msg!(") {
                rest = &rest[at + 5..];
                let Some(body) = rest.trim_start().strip_prefix('"') else { continue };
                let Some(end) = body.find('"') else { break };
                let key = body[..end].to_string();
                let after = &body[end + 1..];
                // The arguments, up to the parenthesis that closes the call; commas inside nested calls do not count.
                let (mut depth, mut args, mut cur) = (0i32, Vec::new(), String::new());
                for c in after.chars() {
                    match c {
                        '(' | '[' | '{' => depth += 1,
                        ')' | ']' | '}' if depth == 0 => break,
                        ')' | ']' | '}' => depth -= 1,
                        ',' if depth == 0 => {
                            args.push(std::mem::take(&mut cur));
                            continue;
                        }
                        _ => {}
                    }
                    cur.push(c);
                }
                args.push(cur);
                let args: Vec<String> = args
                    .iter()
                    .filter_map(|p| p.split_once('='))
                    .map(|(n, _)| n.trim().to_string())
                    .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
                    .collect();
                out.push((name.clone(), key, args));
            }
        }
        out
    }

    /// The keys docs/api.md lists under "Message keys".
    fn keys_in_doc() -> BTreeSet<String> {
        let doc = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/api.md")).unwrap();
        let section = &doc[doc.find("## Message keys").expect("the section")..];
        let section = &section[..section[3..].find("\n## ").map(|i| i + 3).unwrap_or(section.len())];
        section.lines().filter_map(|l| l.strip_prefix("- `")?.strip_suffix('`')).map(str::to_string).collect()
    }

    #[test]
    fn every_key_is_listed_in_the_api_document() {
        let doc = keys_in_doc();
        assert!(doc.len() > 50, "the list was found");
        let found = keys_in_sources();
        assert!(found.len() > 50, "the sources were read");
        let missing: Vec<String> = found
            .iter()
            .filter(|(_, k, _)| !doc.contains(k))
            .map(|(f, k, _)| format!("{f}: {k}"))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        assert!(missing.is_empty(), "keys missing from docs/api.md (Message keys):\n{}", missing.join("\n"));
    }

    #[test]
    fn every_placeholder_gets_a_value() {
        for (file, key, args) in keys_in_sources() {
            let mut want = placeholders(&key);
            want.sort();
            want.dedup();
            let mut have = args.clone();
            have.sort();
            have.dedup();
            assert_eq!(want, have, "{file}: {key}");
        }
    }

    #[test]
    fn the_sources_carry_no_translated_text() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for e in std::fs::read_dir(src).unwrap().flatten() {
            let text = std::fs::read_to_string(e.path()).unwrap();
            for (n, line) in text.lines().enumerate() {
                assert!(
                    !line.chars().any(|c| ('\u{3040}'..='\u{30ff}').contains(&c) || ('\u{3400}'..='\u{9fff}').contains(&c)),
                    "{}:{}: text in another language; send a Msg",
                    e.path().display(),
                    n + 1
                );
            }
        }
    }
}
