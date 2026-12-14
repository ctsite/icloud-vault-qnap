# Vault for iCloud for QNAP

A QNAP app (QPKG) that installs and manages [Vault for iCloud](https://github.com/ctsite/icloud-vault) on QTS through Container Station.

[![Release](https://img.shields.io/github/v/release/ctsite/icloud-vault-qnap)](https://github.com/ctsite/icloud-vault-qnap/releases)
[![QTS](https://img.shields.io/badge/QTS-5.0%2B%20x86__64-blue)](#requirements)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-green)](#license)

<p align="center">
  <img src="docs/images/status.png" alt="The package's page on the QTS desktop: the service is running, the website's address, the setup code for the first administrator, and an upgrade of the package and the service">
  <br>
  <sub>Illustrations of the package's page, with made-up addresses and versions.</sub>
</p>

> **Not affiliated with Apple or QNAP.** This is an independent project. It is not affiliated with, endorsed by or sponsored by Apple Inc. or QNAP Systems, Inc. iCloud is a trademark of Apple Inc., registered in the U.S. and other countries. QNAP and QTS are trademarks of QNAP Systems, Inc.

Vault for iCloud is a self-hosted Docker service that backs up the photos (and, if you like, the iCloud Drive files) of one or more iCloud accounts and serves them as a web album. This package is only a way to run that service on a QNAP NAS; the service itself works the same anywhere Docker runs, and everything about photos, iCloud accounts and users is on its own website ([its documentation](https://github.com/ctsite/icloud-vault#documentation)).

## What the package does

- **Install.** A setup wizard picks the shared folders for the service's data, cache and backups, the NAS user it runs as and, if you like, a folder of HTTPS certificates and other folders it may read; then where the website lives on your network. It pulls the newest release of the service this package can run, by its digest, and creates the container.
- **Give the website an address.** Either the NAS's address with a port of its own (8484 by default), or an address of its own on your home network, fixed or from your router, so the website needs no port number and never clashes with other programs on the NAS. With a domain of your own, the page can open it by a name instead (`photos.example.com`), and checks where your DNS points that name.
- **Manage.** A page on the QTS desktop shows the website's address and whether the service is running, its resource use and its log, starts, stops and restarts it, and changes the network, the folders or the user; changes are applied together by recreating the container, which switches back if the new one does not start.
- **Upgrade safely.** An upgrade recreates the container with the new image and switches back to the previous one if it does not pass its health check within two minutes, putting the database back when the new version had changed it. The Vault for iCloud website asks the package for the same upgrade, so administrators can upgrade from there too, and for a change of its own ports, which the package applies the same way.
- **Upgrade itself.** The page shows new versions of the package as well, and installs them after checking their SHA-256.
- **Keep your data.** Photos and the service's data stay in the shared folders you choose, so stopping, upgrading, removing or reinstalling the package never deletes them.

```mermaid
flowchart LR
    page["The package's page<br/>on the QTS desktop"]
    cs["Container Station"]
    service["Vault for iCloud<br/>container"]
    shares[("Your shared folders<br/>data, cache, backups")]
    site["The Vault for iCloud website<br/>for the whole family"]
    page -- "install, settings,<br/>upgrades" --> cs
    cs --> service
    service --> shares
    service --> site
```

## What it does not do

- It is not the photo website: albums, iCloud accounts, users and settings are on the Vault for iCloud website, which the page opens.
- It does not include the service: the image (`ghcr.io/ctsite/icloud-vault`) is downloaded when you install, so the NAS needs internet access.
- It does not stop the service when the package is stopped or removed: the container runs on Docker's restart policy. Stop or remove it on the page first if you want it gone.
- It only lets QTS administrators in. The website's own users are separate.

## Requirements

- A QNAP NAS with an x86_64 processor and QTS 5.0 or later.
- Container Station, installed and running.
- Internet access, to download the image and to check for updates (GitHub).

## Installing

The package has no QNAP signature, so App Center refuses it until you allow
that:

1. Download `icloud-vault-qnap_<version>_x86_64.qpkg` from the
   [releases](https://github.com/ctsite/icloud-vault-qnap/releases), and
   check its SHA-256 against the one shown there.
2. In **App Center**, open **Settings** (the gear) › **General** and turn on
   **Allow installation of applications without a valid digital
   signature**.
3. In App Center, choose **Install Manually**, pick the `.qpkg` file and
   confirm the warning.
4. Open **Vault for iCloud** from the QTS desktop. The wizard suggests
   folders under `/share/Container/icloud-vault/` and the first NAS user
   other than `admin`; choose the shared folder where the backups should
   go. Folders that do not exist yet are created for that user.
5. Choose the website's address: the NAS's address with port 8484, or an
   address of its own on a network of Container Station's virtual switch,
   fixed or from your router (then reserve the MAC address the page shows
   in the router, so the address stays the same).

   ![The setup wizard's network step: use the NAS's address with ports 8484 and 8485, or an address of its own, with a picture of where the website will be](docs/images/install-address.png)

6. When the container is running, the page shows the website's address and
   the **setup code**. Open the website with **Open Vault for iCloud**,
   enter the code and create the first administrator
   ([the service's installation guide](https://github.com/ctsite/icloud-vault/blob/main/docs/installation.md#first-run-setup)).

Keep the signature setting on if you want the package to upgrade itself:
QTS refuses unsigned packages again otherwise.

For HTTPS, put the certificate and key files in a shared folder the run-as
user can read and choose it as the folder of HTTPS certificates; Vault for
iCloud sees it as `/certs`, and HTTPS is turned on on its website.

## Upgrading

The page checks GitHub when it opens and lists the service and the package
with their current and new versions. **Upgrade** for the service pulls the
release's image by its digest, recreates the container and checks it; if
the new version fails, the previous container comes back. Once it passes,
the old container and the images of earlier versions are removed, so
upgrades don't fill the NAS with old images. When a release of
the service needs a newer package, the page offers **Upgrade everything**:
the package first, then the service.

![An upgrade that did not finish: the new version ran out of memory, so the package switched back to the previous container, which passed its health check](docs/images/upgrade-switched-back.png)

## Removing

Removing the package in App Center removes the page and the manager. The
container, its data and photo folders stay exactly as they are, and
installing the package again finds the container and manages it again. To
stop the service for good, use **Stop** or **Remove the container** on the
page before removing the package; the folders are kept either way. A network
the package made for an address of its own stays too, for the next install.

## Running commands in the service

The container (`icloud-vault`) lives on Container Station's system Docker,
which Container Station's own list does not show (so it cannot be deleted
there by mistake). To run one of the service's commands
([getting back in](https://github.com/ctsite/icloud-vault/blob/main/docs/configuration.md#getting-back-in)),
sign in to the NAS over SSH as an administrator and use Container Station's
`system-docker`:

```sh
CS=$(/sbin/getcfg container-station Install_Path -f /etc/config/qpkg.conf)
"$CS/bin/system-docker" exec icloud-vault icloud-vault setup-code
"$CS/bin/system-docker" exec icloud-vault icloud-vault network reset
```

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
- CI (`.github/workflows/ci.yml`) runs the manager's and the page's checks
  and tests on every change; it does not build the package.

### Building the package

`scripts/build-qpkg.sh` builds `icloud-vault-qnap_<version>_x86_64.qpkg` on
any Linux machine with Docker, a QNAP NAS with Container Station included:
the page, the static manager and the package (QDK's `qbuild`, at a fixed
commit) are each made in a throwaway container from the committed tree, and
the package is unpacked again and checked. `--test` runs the manager's tests
first; `scripts/build-qpkg.sh --help` lists the options, among them the
versions of the service it can run (`ICVQ_SUPPORTED_IMAGES`) and the
version built into it (`ICVQ_DEFAULT_IMAGE`, `ICVQ_DEFAULT_DIGEST`). A new
install pulls the newest release on GitHub inside that range (that this
package can run); the built-in version is only what it falls back to when
GitHub can't be asked or no release fits.

```sh
scripts/build-qpkg.sh --test --out build
```

A release of the package is a GitHub release of this repository tagged
`v<version>` (the version in `manager/Cargo.toml`), with the `.qpkg`
attached: the manager takes package upgrades only from there.

## License

The manager is built from Rust crates and the page from npm packages, under
permissive licences of their own; the package carries their notices
(`licenses/rust-crates.txt`, here as [licenses/rust-crates.txt](licenses/rust-crates.txt),
and `web/licenses/` for the page's packages and fonts).

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT license ([LICENSE-MIT](LICENSE-MIT))

at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
