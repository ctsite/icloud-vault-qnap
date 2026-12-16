# Changelog

Every release of the QNAP package, newest first. Versions follow
[Semantic Versioning](https://semver.org/) and are the package's own: the
service it installs has its versions in
[its changelog](https://github.com/ctsite/icloud-vault/blob/main/CHANGELOG.md).
Each section is also the release's notes on GitHub.

## 0.1.4 - 2026-12-16

The package's icons in App Center and the mark on its management page are
the refreshed safe dial that Vault for iCloud shows from 0.2.1.

## 0.1.3 - 2026-12-14

Upgrades of Vault for iCloud no longer leave the earlier versions' images
on the NAS.

### Fixed

- Upgrades leave no old images behind. Once the new version passes its
  health check, the package removes the image of the version it replaced,
  along with any that earlier packages left after their upgrades (about
  260 MB each). It removes only Vault for iCloud's own images, and only
  ones no container uses; a failed upgrade keeps both versions, as before.

## 0.1.2 - 2026-12-05

The package runs Vault for iCloud 0.2, and a new install pulls the newest
Vault for iCloud this package can run, instead of the version built into
the package.

### Added

- Vault for iCloud 0.2: the package installs it and upgrades to it, and
  runs Vault for iCloud 0.1.1 and later 0.1 and 0.2 versions. With an
  earlier package, the page offers "Upgrade everything", which upgrades the
  package first and then Vault for iCloud. Read Vault for iCloud 0.2.0's
  notes before upgrading: after the upgrade it moves each iCloud account's
  backup into an account folder, inside the backup folders the package
  mounts.

- What a new install pulls. The install wizard asks GitHub for the service's
  releases when it opens and installs the newest one this package can run
  (inside its range of versions, needing no newer package, no preview), by
  its digest, as an upgrade does. The summary shows that version; the
  version built into the package is installed only when GitHub can't be
  reached, its rate limit is reached, or no release fits, and the summary
  says so. The install takes the version shown: when GitHub's answer
  changed in the meantime, it asks to check again. A data folder last run
  by a newer version than the one the install would pull is refused, with
  the reason. Upgrades, applying settings, changes of ports, rollbacks and
  package upgrades are unchanged.

## 0.1.1 - 2026-11-29

The website can be opened by a domain name of your own, and new installs
start with Vault for iCloud 0.1.3.

### Added

- A domain name for the website. With a domain of your own, enter a name of
  it (`photos.example.com`) in the install's network step or under
  Settings › Network, and the page shows and opens the website by that name.
  The package checks where the name points, as the NAS looks it up, while
  you type and on the status page: at Vault for iCloud, at another address
  (and which one to point it to instead), or not found (with the A record to
  add, ready to copy). The name is yours to point in your DNS or router; the
  package never changes DNS. Saving it takes effect at once, without
  creating the container again; the next time the container is made (applying
  changes, an upgrade, a change of ports) it takes the name as its host name.

## 0.1.0 - 2026-11-28

The first release: install and manage Vault for iCloud on QTS through
Container Station.

### Added

- A setup wizard in three steps: the data, cache and backup folders and the
  NAS user the service runs as, with an optional folder of HTTPS
  certificates and other folders it may read; the website's address; and a
  summary. It pulls the image and creates the container.
- Two ways to reach the website: on the NAS's address with a port of its
  own (8484 and 8485 by default, mapped to the service's ports), or on an
  address of its own on the home network, fixed or given by the router
  (DHCP), through a network on Container Station's virtual switch. A fixed
  address is checked against the devices on the network while it is typed;
  an address from the router comes with the MAC address to reserve for it,
  and the page says when the router gave another one.
- A page on the QTS desktop: the status around the website's address, with
  resource use, the recent log, start, stop, restart and the setup code
  until the first administrator exists; the settings, whose changes are
  kept until they are applied together, after a confirmation, by recreating
  the container (and switching back when the new one does not start); and
  the container's log, to read, filter and download.
- Changes of the service's ports asked for by the Vault for iCloud website:
  checked, applied once the website has paused its syncs, and followed on
  the page.
- Upgrades of the service by image digest, from the page or asked for by
  the Vault for iCloud website, that switch back to the previous container
  (and its database) when the new version does not become healthy. The
  package runs Vault for iCloud 0.1.1 and later 0.1 versions.
- Upgrades of the package itself, checked against the release's SHA-256.
- The container, its data and its folders stay when the package is stopped,
  upgraded or removed; a reinstalled package takes the container over again.
