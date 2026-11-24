# Vault for iCloud for QNAP

A QNAP app (QPKG) that installs and manages [Vault for iCloud](https://github.com/ctsite/icloud-vault) on QTS through Container Station.

> **Status:** in development. The management page (`web/`) works against a
> mock of the manager; the manager program and the packaging are not written
> yet, and there is no release.

Vault for iCloud is a self-hosted Docker service that backs up the photos of one or more iCloud accounts and serves them as a web album. This package is only a way to run that service on a QNAP NAS; the service itself works the same anywhere Docker runs.

What the package is planned to do:

- **Install.** A setup wizard picks the shared folders for the service's data and photos, the port and the NAS user it runs as, then pulls the image and creates the container.
- **Manage.** A page on the QTS desktop shows whether the service is running, its resource use and its logs, and opens the Vault for iCloud website.
- **Upgrade safely.** An upgrade recreates the container with the new image and switches back to the previous one if it fails to start.
- **Keep your data.** Photos and the service's data stay in the shared folders you choose, so removing or reinstalling the package never deletes them.

The package's page only manages the container, and only QTS administrators can open it. Albums, accounts and settings are all on the Vault for iCloud website.

It is planned for x86_64 models first and requires Container Station.

## Development

- [`docs/api.md`](docs/api.md): the API of the manager, the program on the
  NAS that the management page talks to, and how it meets the service's
  upgrade protocol.
- [`web/`](web/README.md): the management page, a small React app built
  into static files that QTS serves under `/IcloudVault/`. `npm run dev`
  runs it against a mock of the manager.

## Not affiliated with Apple or QNAP

This is an independent project. It is not affiliated with, endorsed by or sponsored by Apple Inc. or QNAP Systems, Inc. iCloud is a trademark of Apple Inc., registered in the U.S. and other countries. QNAP and QTS are trademarks of QNAP Systems, Inc.

## License

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT license ([LICENSE-MIT](LICENSE-MIT))

at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
