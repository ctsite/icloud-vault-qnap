//! How much an image download is: the registry's manifest for linux/amd64, its layers added up. Anonymous, read-only,
//! best effort (the size is only shown); the image itself is always pulled by Docker.

use crate::curl::{self, Request};
use crate::store::Store;
use serde_json::Value;
use std::time::Duration;

const ACCEPT: &str = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, \
application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";

/// The registry's address, the token service and the repository's name in it.
fn endpoints(repository: &str) -> Option<(String, String, String)> {
    let (host, name) = repository.split_once('/')?;
    if let Some(base) = crate::util::test_env("ICVQ_REGISTRY") {
        return Some((base.clone(), format!("{base}/token?scope=repository:{name}:pull"), name.to_string()));
    }
    match host {
        "ghcr.io" => Some(("https://ghcr.io".into(), format!("https://ghcr.io/token?scope=repository:{name}:pull"), name.into())),
        "docker.io" => Some((
            "https://registry-1.docker.io".into(),
            format!("https://auth.docker.io/token?service=registry.docker.io&scope=repository:{name}:pull"),
            name.into(),
        )),
        _ => None,
    }
}

fn get(store: &Store, url: &str, headers: Vec<(String, String)>) -> Option<Value> {
    let a = curl::send(&Request { url, headers, timeout: Duration::from_secs(5), output: None }, &store.run_dir(), || {});
    if a.status != 200 {
        return None;
    }
    serde_json::from_slice(&a.body).ok()
}

/// The download size of `repository` at `reference` (a tag or `sha256:…`) for linux/amd64.
pub fn image_size(store: &Store, repository: &str, reference: &str) -> Option<u64> {
    let (base, token_url, name) = endpoints(repository)?;
    let token = get(store, &token_url, Vec::new())?;
    let token = token["token"].as_str().or(token["access_token"].as_str())?.to_string();
    let headers = || vec![("Accept".to_string(), ACCEPT.to_string()), ("Authorization".to_string(), format!("Bearer {token}"))];
    let mut manifest = get(store, &format!("{base}/v2/{name}/manifests/{reference}"), headers())?;
    if let Some(list) = manifest["manifests"].as_array() {
        let digest = list
            .iter()
            .find(|m| m["platform"]["os"].as_str() == Some("linux") && m["platform"]["architecture"].as_str() == Some("amd64"))?["digest"]
            .as_str()?
            .to_string();
        manifest = get(store, &format!("{base}/v2/{name}/manifests/{digest}"), headers())?;
    }
    let layers: u64 = manifest["layers"].as_array()?.iter().filter_map(|l| l["size"].as_u64()).sum();
    Some(layers + manifest["config"]["size"].as_u64().unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_two_registries() {
        let (base, token, name) = endpoints("ghcr.io/ctsite/icloud-vault").unwrap();
        assert_eq!(base, "https://ghcr.io");
        assert_eq!(token, "https://ghcr.io/token?scope=repository:ctsite/icloud-vault:pull");
        assert_eq!(name, "ctsite/icloud-vault");
        assert!(endpoints("docker.io/ctsite/icloud-vault").unwrap().1.starts_with("https://auth.docker.io/"));
        assert!(endpoints("quay.io/x/y").is_none());
    }
}
