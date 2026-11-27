# Vault for iCloud for QNAP

A QNAP app (QPKG) that installs and manages [Vault for iCloud](https://github.com/ctsite/icloud-vault) on QTS through Container Station.

> **Status:** in development, with no release yet. The package builds and
> its manager is tested against stand-ins of Docker, QTS and GitHub; it has
> not been installed on a NAS yet.

Vault for iCloud is a self-hosted Docker service that backs up the photos of one or more iCloud accounts and serves them as a web album. This package is only a way to run that service on a QNAP NAS; the service itself works the same anywhere Docker runs.

What the package does:

- **Install.** A setup wizard picks the shared folders for the service's data and photos, the port and the NAS user it runs as, then pulls the image and creates the container.
- **Manage.** A page on the QTS desktop shows whether the service is running, its resource use and its logs, and opens the Vault for iCloud website.
- **Upgrade safely.** An upgrade recreates the container with the new image and switches back to the previous one if it does not pass its health check. The Vault for iCloud website can ask for the same upgrade.
- **Keep your data.** Photos and the service's data stay in the shared folders you choose, so removing or reinstalling the package never deletes them.

The package's page only manages the container, and only QTS administrators can open it. Albums, accounts and settings are all on the Vault for iCloud website.

It is for x86_64 models with QTS 5 and requires Container Station. The package has no QNAP signature: allow apps without a valid digital signature in App Center's settings before installing it by hand.

## Development

- [`docs/api.md`](docs/api.md): the API of the manager, the program on the
  NAS that the management page talks to, and how it meets the service's
  upgrade protocol.
- [`manager/`](manager/): the manager, in Rust. `cargo test` runs its unit
  tests and the end-to-end tests of `manager/tests/`, which run it as QTS's
  web server does against stand-ins of Docker, QTS's sign-in and GitHub
  (they need `curl`).
- [`web/`](web/README.md): the management page, a small React app built
  into static files that QTS serves under `/IcloudVault/`. `npm run dev`
  runs it against a mock of the manager; `npm run test:manager` runs the
  built page against the real manager.
- `qpkg.cfg`, `package_routines`, `shared/IcloudVault.sh` and `icons/`: the
  package for QDK. `node scripts/make-icons.mjs` draws the icons from the
  product mark.

### Building the package

`scripts/build-qpkg.sh` builds `icloud-vault-qnap_<version>_x86_64.qpkg` on
any Linux machine with Docker, a QNAP NAS with Container Station included:
the page, the static manager and the package (QDK's `qbuild`, at a fixed
commit) are each made in a throwaway container from the committed tree, and
the package is unpacked again and checked. `--test` runs the manager's tests
first; `scripts/build-qpkg.sh --help` lists the options.

```sh
scripts/build-qpkg.sh --test --out build
```

## Not affiliated with Apple or QNAP

This is an independent project. It is not affiliated with, endorsed by or sponsored by Apple Inc. or QNAP Systems, Inc. iCloud is a trademark of Apple Inc., registered in the U.S. and other countries. QNAP and QTS are trademarks of QNAP Systems, Inc.

## License

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT license ([LICENSE-MIT](LICENSE-MIT))

at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
