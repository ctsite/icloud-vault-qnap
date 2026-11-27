//! Versions (SemVer 2.0, without a `v`) and the ranges of `supportedImages` (comma-separated comparators).

use std::cmp::Ordering;
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<String>,
}

fn number(s: &str) -> Option<u64> {
    if s.is_empty() || (s.len() > 1 && s.starts_with('0')) || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

impl Version {
    pub fn parse(s: &str) -> Option<Version> {
        let s = s.trim();
        let s = s.split_once('+').map(|(v, _)| v).unwrap_or(s);
        let (core, pre) = match s.split_once('-') {
            Some((c, p)) => (c, Some(p)),
            None => (s, None),
        };
        let mut parts = core.split('.');
        let major = number(parts.next()?)?;
        let minor = number(parts.next()?)?;
        let patch = number(parts.next()?)?;
        if parts.next().is_some() {
            return None;
        }
        let pre = match pre {
            Some(p) => {
                let ids: Vec<String> = p.split('.').map(str::to_string).collect();
                if ids.iter().any(|i| i.is_empty() || !i.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')) {
                    return None;
                }
                ids
            }
            None => Vec::new(),
        };
        Some(Version { major, minor, patch, pre })
    }

    pub fn is_pre(&self) -> bool {
        !self.pre.is_empty()
    }

    /// The release a pre-release leads to.
    pub fn release(&self) -> Version {
        Version { pre: Vec::new(), ..self.clone() }
    }
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)?;
        if !self.pre.is_empty() {
            write!(f, "-{}", self.pre.join("."))?;
        }
        Ok(())
    }
}

impl Ord for Version {
    fn cmp(&self, o: &Self) -> Ordering {
        (self.major, self.minor, self.patch).cmp(&(o.major, o.minor, o.patch)).then_with(|| match (self.pre.is_empty(), o.pre.is_empty()) {
            (true, true) => Ordering::Equal,
            (true, false) => Ordering::Greater,
            (false, true) => Ordering::Less,
            (false, false) => {
                for (a, b) in self.pre.iter().zip(&o.pre) {
                    let c = match (a.parse::<u64>(), b.parse::<u64>()) {
                        (Ok(x), Ok(y)) => x.cmp(&y),
                        (Ok(_), Err(_)) => Ordering::Less,
                        (Err(_), Ok(_)) => Ordering::Greater,
                        (Err(_), Err(_)) => a.cmp(b),
                    };
                    if c != Ordering::Equal {
                        return c;
                    }
                }
                self.pre.len().cmp(&o.pre.len())
            }
        })
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

/// Whether `version` is in `range` (`>=1.0.0, <1.5.0`); a pre-release counts as its release.
pub fn in_range(range: &str, version: &str) -> bool {
    let Some(v) = Version::parse(version) else { return false };
    let v = v.release();
    let mut any = false;
    for c in range.split(',').map(str::trim).filter(|c| !c.is_empty()) {
        any = true;
        let (op, rest) = if let Some(r) = c.strip_prefix(">=") {
            (">=", r)
        } else if let Some(r) = c.strip_prefix("<=") {
            ("<=", r)
        } else if let Some(r) = c.strip_prefix('>') {
            (">", r)
        } else if let Some(r) = c.strip_prefix('<') {
            ("<", r)
        } else if let Some(r) = c.strip_prefix('=') {
            ("=", r)
        } else {
            ("=", c)
        };
        let Some(bound) = Version::parse(rest.trim()) else { return false };
        let ok = match op {
            ">=" => v >= bound,
            "<=" => v <= bound,
            ">" => v > bound,
            "<" => v < bound,
            _ => v == bound,
        };
        if !ok {
            return false;
        }
    }
    any
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_orders() {
        let v = |s: &str| Version::parse(s).unwrap();
        assert!(v("1.4.0") > v("1.3.2"));
        assert!(v("1.5.0-beta.1") < v("1.5.0"));
        assert!(v("1.5.0-beta.2") > v("1.5.0-beta.1"));
        assert!(v("1.5.0-beta.10") > v("1.5.0-beta.2"));
        assert!(v("1.5.0-alpha") < v("1.5.0-beta"));
        assert_eq!(v("1.2.3+build.5").to_string(), "1.2.3");
        assert_eq!(v("0.2.0-rc.1").to_string(), "0.2.0-rc.1");
        for bad in ["v1.2.3", "1.2", "1.2.3.4", "01.2.3", "1.2.x", "", "1.2.3-"] {
            assert!(Version::parse(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn ranges() {
        assert!(in_range(">=1.0.0, <1.5.0", "1.4.9"));
        assert!(!in_range(">=1.0.0, <1.5.0", "1.5.0"));
        assert!(in_range(">=1.0.0, <1.5.0", "1.0.0-beta.1"), "a pre-release counts as its release");
        assert!(!in_range(">=1.0.0, <1.5.0", "0.9.9"));
        assert!(in_range("=0.2.0", "0.2.0"));
        assert!(!in_range("", "0.2.0"));
        assert!(!in_range(">=x", "0.2.0"));
    }
}
