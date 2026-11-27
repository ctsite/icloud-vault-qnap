# Changelog

Every release of the QNAP package, newest first. Versions follow
[Semantic Versioning](https://semver.org/) and are the package's own: the
service it installs has its versions in
[its changelog](https://github.com/ctsite/icloud-vault/blob/main/CHANGELOG.md).
Each section is also the release's notes on GitHub.

## 0.1.0 - Unreleased

The first release: install and manage Vault for iCloud on QTS through
Container Station.

### Added

- A setup wizard for the data, cache and photo folders, the port and the
  NAS user the service runs as; it pulls the image and creates the
  container.
- A page on the QTS desktop: status, resource use, the log, start, stop,
  restart, changing the folders or the port, and the setup code until the
  first administrator exists.
- Upgrades of the service by image digest, from the page or asked for by
  the Vault for iCloud website, that switch back to the previous container
  (and its database) when the new version does not become healthy.
- Upgrades of the package itself, checked against the release's SHA-256.
- The container, its data and its folders stay when the package is stopped,
  upgraded or removed; a reinstalled package takes the container over again.
