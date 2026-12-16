# The manager API

The package has one program on the NAS, the **manager**: a CGI that QTS's
administration web server (Apache, ports 8080/443) runs for every request.
It answers two callers:

| Caller | Base URL | Authentication | Contract |
| --- | --- | --- | --- |
| The management page (`web/`) | `/IcloudVault/api/v1` | The QTS session of an administrator | This document |
| The Vault for iCloud service, from inside its container | `/IcloudVault/api/service/v1` | `Authorization: Bearer <ICV_QPKG_TOKEN>` | The service's [package-manager-protocol.md](https://github.com/ctsite/icloud-vault/blob/main/docs/package-manager-protocol.md), protocol 1 with the capability `ports`; how it meets this API is in [What the service asks for](#what-the-service-asks-for) |

`IcloudVault` is the package's name (`QPKG_NAME`). The page is static files
served at `/IcloudVault/` and calls the API with relative URLs
(`api/v1/service`), so it does not depend on the name. Neither caller can use
the other's authentication: the page's endpoints ignore a bearer token, and
the service's endpoints ignore the session.

Nothing runs in the background between requests. Slow work runs in a
**job**: a copy of the manager started detached from the request, which
writes its progress to a file that `GET /jobs/{id}` reads. Update checks happen when the page asks.

## Conventions

- Requests and responses are JSON in UTF-8 (`Content-Type: application/json`).
  A request body is at most 64 KiB.
- Every response of the page's API has the same envelope:

  ```json
  { "ok": true, "data": { … } }
  { "ok": false, "error": { "code": "validation", "message": "Check the fields marked in red", "msg": { "key": "Check the fields marked in red" }, "fields": { "port": { "key": "QTS uses this port" } } } }
  ```

- Times are RFC 3339 in UTC (`2026-11-24T02:23:12Z`) or `null`. Sizes are
  bytes, as integers. Durations are whole seconds.
- Versions are SemVer without a `v` (`1.4.0`, `1.5.0-beta.1`).
- Field names are camelCase. Unknown fields are ignored on both sides, so
  additions do not break the page.
- `{id}` of a job is opaque (`j` and digits in the examples).

### Messages

The manager never writes a sentence in a particular language. Every text it
produces for people is a **Msg**:

```json
{ "key": "Waiting for the health check, {seconds} / {limit} seconds", "args": { "seconds": 18, "limit": 120 } }
```

- `key` is the English sentence, with `{name}` placeholders for the values in
  `args`; `args` may be absent. The same sentence is the key of the page's
  translation file (`web/src/i18n/locales/zh-TW.json`), so a viewer sees it in
  their own language, and a missing translation shows the English sentence.
- Plain English, sentence case, no full stop at the end of a single sentence.
  One key per complete sentence; never glue keys together.
- Argument values are strings or numbers. The page formats them by name:
  - a name ending in `Bytes` is a size (`206 MB`);
  - a name ending in `At` is a time (`10:25`);
  - other numbers are shown as they are (ports, exit codes, seconds);
  - `path`, `fileName`, `image`, `name`, `sha256` and `expected`/`actual`
    (checksums) are machine strings, shown in the monospaced face; an `image`
    by digest is shortened for reading (`…@sha256:4f1c…e07a`), so send it
    whole;
  - `error` carries Docker's or the system's own English text, untranslated.
- `error.message` is the English sentence with the arguments filled in, for
  logs and the command line; the page shows `msg`. A job's log file is made
  by the page itself, in the viewer's language, from the job's `log`.
- Every key the manager may send is listed in [Message keys](#message-keys).
  A new key is two edits: this list, and `web/src/api/messages.ts` with its
  translation (the page's tests fail when they differ).

### Request checks

- **Session.** The QTS session cookie `NAS_SID` is checked with QTS's
  `authLogin.cgi` on the loopback web server (`http://127.0.0.1:58080/cgi-bin/authLogin.cgi?sid=…`),
  and the user must be an administrator (`isAdmin=1`). The answer is cached
  for 30 seconds under a hash of the session id. No session or an expired one:
  `401 auth_required`; a session of someone who is not an administrator:
  `403 admin_required`; QTS does not answer: `503 qts_unavailable`.
- **Same page.** Every request that is not `GET` must carry
  `X-Icv-Request: 1`, else `403 missing_header`. When the request has an
  `Origin` header, its host and port must equal those of `Host`, else
  `403 bad_origin`. (A form on another site can neither set the header nor
  hide its origin.)
- **Methods.** The page sends `PUT` and `DELETE` as `POST` with
  `X-Icv-Method: PUT` or `X-Icv-Method: DELETE`, so that no proxy in front of
  QTS has to pass those methods. The manager accepts both forms. A known path
  with a method it does not serve answers `405 method_not_allowed`; an unknown
  path `404 not_found`.
- **Caching.** Every API response carries `Cache-Control: no-store`.

### Errors

`error.code` is stable English; `error.msg` is what the page shows.

| Status | `code` | When | `msg` key |
| --- | --- | --- | --- |
| 400 | `bad_request` | Malformed JSON, a body over 64 KiB, a wrong type | `The request was not understood` |
| 401 | `auth_required` | No QTS session, or it has ended | `Your QTS session has ended` |
| 403 | `admin_required` | Signed in to QTS, but not as an administrator | `Only QTS administrators can manage Vault for iCloud` |
| 403 | `missing_header` | A request that is not `GET` without `X-Icv-Request: 1` | `This request did not come from the management page` |
| 403 | `bad_origin` | `Origin` does not match `Host` | `This request did not come from the management page` |
| 404 | `not_found` | Unknown path, job or folder | `Not found` |
| 405 | `method_not_allowed` | Known path, other method | `The request was not understood` |
| 409 | `busy` | Another job is running; `details.jobId` names it | `Another task is still running. Wait for it to finish.` |
| 409 | `conflict` | The container exists (install), or does not (everything else) | `The container already exists` / `There is no container yet` |
| 409 | `no_changes` | `PUT /service/config` with the current settings | `Nothing has changed` |
| 409 | `no_update` | `POST /upgrades` for something that is up to date | `There is nothing to upgrade` |
| 409 | `package_too_old` | `POST /upgrades {"target": "service"}` for a release that needs a newer package; `details.requiredPackage` | `Upgrade the package to {version} first` |
| 409 | `image_changed` | `POST /service` with an `image` other than the one an install pulls now; `details.image` is the new one | `The version to install is now {version}. Check it, then install again.` |
| 422 | `validation` | A field is wrong; `fields` maps its path to a Msg | `Check the fields marked in red` |
| 500 | `internal` | A bug or an unexpected system error | `Something went wrong on the NAS: {error}` |
| 502 | `docker_error` | Docker answered with an error | `Docker reported an error: {error}` |
| 503 | `docker_unavailable` | `system-docker` does not answer (Container Station is stopped) | `Container Station is not running` |
| 503 | `qts_unavailable` | QTS did not answer the session check | `QTS did not answer the sign-in check` |

`fields` paths are relative to the object sent: `user`, `folders.data`,
`folders.cache`, `folders.photos.1.host`, `folders.certificates`,
`folders.extra.0.host`, `folders.extra.0.container`, `network.iface`,
`network.ip`, `network.httpPort`, `network.httpsPort`,
`network.nasHttpPort`, `network.nasHttpsPort`, `network.domain`; and `domain`
(`PUT /service/domain`), `ip` (`POST /check/domain`).

The page treats `401`, `403 admin_required`, `503 docker_unavailable` and
`503 qts_unavailable` as page-wide states (it replaces the page with an
explanation and a "Try again" button); other errors are shown where the action
was.

## Objects

### Config: what the administrator chooses

```json
{
  "folders": {
    "data": "/share/Container/icloud-vault/data",
    "cache": "/share/Container/icloud-vault/cache",
    "photos": [
      { "host": "/share/Photos/iCloud", "container": "/icloud" },
      { "host": "/share/Archive/iCloud", "container": "/icloud2" }
    ],
    "certificates": "/share/Web/certs/photos.example.com",
    "extra": [ { "host": "/share/Public/scan-inbox", "container": "/mnt/scan-inbox", "readOnly": true } ]
  },
  "network": {
    "mode": "nas", "iface": "bond0", "ip": "", "mac": "02:42:5e:7a:21:0c",
    "httpPort": 8484, "httpsPort": 8485, "nasHttpPort": 8484, "nasHttpsPort": 8485,
    "domain": "photos.example.com"
  },
  "user": { "name": "photos", "uid": 1001, "gid": 100 }
}
```

| Field | Rules |
| --- | --- |
| `folders.data` | Mounted at `/data`. Folder rules below. |
| `folders.cache` | Mounted at `/cache`. Folder rules below. |
| `folders.photos` | The backup folders: 1 to 8 entries. `host`: folder rules below. `container`: `/icloud` or `/icloud<n>` (`n` 2–99), unique. The page gives the first `/icloud` and each added one the lowest free `/icloud<n>`; a path never changes once the container uses it, because the service's backup folders are stored as container paths. The manager sets `ICV_BACKUP_ROOTS` to the container paths joined with `:`. |
| `folders.certificates` | The HTTPS certificate folder, or `""` for none. Mounted read-only at `/certs`, and the manager sets `ICV_CERT_DIRS=/certs` so the website's file chooser offers it; neither without one. The folder must exist. HTTPS itself (on or off, the certificate and key files, the redirect) is set on the website; the manager never sets `ICV_HTTPS`, `ICV_TLS_*` or `ICV_HTTPS_REDIRECT`. |
| `folders.extra` | Other folders for Vault for iCloud to read, 0 to 8: `host` (must exist; folder rules below), `container` (the place inside Vault for iCloud, rules below) and `readOnly` (default `true`). |
| `network.mode` | `nas`: the NAS's address, with the NAS's ports `nasHttpPort` and `nasHttpsPort` published to Vault for iCloud's `httpPort` and `httpsPort` (HTTPS too, whether or not it is on). `own`: an address of its own on the home network (Container Station's `qnet` driver), nothing mapped. |
| `network.iface` | With `own`: an interface of `GET /networks`. Kept with `nas`, for going back. |
| `network.ip` | With `own`: the fixed address, or `""` for one the router gives (DHCP). Fixed: on the interface's subnet, not its network or broadcast address, not the NAS's or the router's, not used by another container (on either Docker, stopped ones too) and, when it is new, not answering on the network. |
| `network.mac` | The MAC address of the own address, `02:42:…`, the same through every recreate (a reservation in the router keeps working). Made by the manager when it is empty (the one `GET /service` offers in `defaults` before the install), and kept with `nas`. |
| `network.httpPort`, `network.httpsPort` | The ports Vault for iCloud listens on, 1–65535 and not the same: `ICV_HTTP_PORT` and `ICV_HTTPS_PORT`. The install starts from 8484 and 8485 with `nas`, 80 and 443 with `own`; afterwards the website changes them ([What the service asks for](#what-the-service-asks-for)). |
| `network.nasHttpPort`, `network.nasHttpsPort` | With `nas`: the NAS's side of the mapping, 1024–65535, not the same, free on the NAS (the ones this container publishes count as free); `null` with `own`. When one differs from Vault for iCloud's port, the manager sets `ICV_PUBLIC_HTTP_PORT` or `ICV_PUBLIC_HTTPS_PORT` to it. |
| `network.domain` | The domain name the page opens the website with (`photos.example.com`), or `""` for none: an RFC 1123 host name with at least one dot whose last part is not a number, at most 253 characters, kept in lower case without a dot at the end. The package never changes DNS; the name is pointed at the website in the DNS or the router by whoever owns it, and `POST /check/domain` says where it points. It is not part of what the container is made from: `PUT /service/domain` saves it at once, without a job; `PUT /service/config` keeps the one in effect whatever it is sent, and a different name alone is `409 no_changes`. The next container made (install, apply, upgrade, new ports) takes it as its host name. It is not given to the service, which builds its addresses from the host name the browser uses. |
| `user` | A QTS user from `GET /nas/users`. The manager sets `PUID` and `PGID` to `uid` and `gid`; the service makes `/data` and `/cache` belong to them and writes the backed-up photos as that user. `uid` 0 (`admin`) keeps root and is allowed with a warning. |

A config of version 0.1.0 (a single `port`, no `network`) reads as the
NAS's address with `port` on both sides of the website's pair and 8485
(8486 when `port` is 8485) for HTTPS, no certificate folder and no other
folders. One without `network.domain` (0.1.0) has no domain name.

Folder rules (checked by the page while typing and by the manager on every
write, with the same results):

- an absolute path, normalised (no `.`, `..`, `//` or trailing `/`), at most
  4096 bytes;
- after following links, under `/share/` and at least one level below it
  (`/share/<shared folder>` or deeper);
- not inside a system folder: a name starting with `.` or `@`
  (`.qpkg`, `.@__thumb`, `@Recycle`, `@Recently-Snapshot`), or
  `Container/container-station-data`;
- the same folder is not used twice, and no chosen folder is inside another
  one (`/data` inside a photo folder would back the database up into the
  photo archive). The certificate folder may be inside the data, cache or
  backup folder (a warning: Vault for iCloud reads it there already), but
  not be one of them or hold one; an other folder may not be inside them;
- a data, cache or backup folder that does not exist yet is accepted when
  the nearest folder above it that exists is inside a shared folder and
  passes the rules; the install or apply job creates it (and the missing
  folders above it), owned by the run-as user. The certificate folder and
  other folders are never created or given away;
- the certificate folder and other folders may also be a link in a shared
  folder that leads out of `/share`, when root owns the link and it leads
  to no control or system place (`/proc`, `/sys`, `/dev`, `/run`, `/tmp`,
  `/root`, or the whole of `/etc`, `/etc/config`, `/var`, `/usr` …), as
  QTS's certificate folder is often handed to containers. Such an other
  folder is always read-only.

Places inside Vault for iCloud (`folders.extra[].container`): an absolute
path, not `/certs` (the certificate folder's), not `/data`, `/cache`,
`/tmp` or `/icloud`, `/icloud<n>` or below them, not `/` or below `/etc`,
`/usr`, `/bin`, `/sbin`, `/lib`, `/lib64`, `/proc`, `/sys`, `/dev`, `/run`,
`/var`, `/app`, `/root`, `/boot` or `/opt`, and not the same as, inside or
around another other folder's. The page suggests `/mnt/<folder name>`.

The container gets more than the config: `TZ` (the NAS's time zone),
`ICV_QPKG_MANAGER_URL` and `ICV_QPKG_TOKEN` (see the protocol), restart
policy `unless-stopped`, `--stop-timeout 60`, a `/tmp` tmpfs and the labels
the manager recognises it by (`icloud-vault-qnap.managed=1` and the config as
JSON in `icloud-vault-qnap.config`, so a reinstalled package can take the
container over again). The container's name is `icloud-vault`. Its host
name is the domain name in effect when it is made, when Linux can take it as
one (64 characters at most), else `icloud-vault`, with either address.

### Container

```json
{
  "name": "icloud-vault",
  "id": "b190e2fb6016",
  "daemon": "system-docker",
  "status": "running",
  "startedAt": "2026-11-24T02:16:12Z",
  "finishedAt": null,
  "exitCode": null,
  "restartCount": 0,
  "version": "1.3.2",
  "image": "ghcr.io/ctsite/icloud-vault@sha256:4f1c…e07a",
  "hostname": "icloud-vault"
}
```

| `status` | Docker's state | The page says |
| --- | --- | --- |
| `running` | running, health `healthy` | Running |
| `starting` | running, health `starting` | Starting |
| `unhealthy` | running, health `unhealthy` | Not responding |
| `restarting` | restarting | Restarting |
| `stopped` | exited with status 0, or created | Stopped |
| `exited` | exited with another status (`exitCode`) | Stopped with an error |

`daemon` is always `system-docker`: the container is created on QTS's own
Docker daemon (`/var/run/system-docker.sock`), which Container Station's list
does not show, so it cannot be removed there by mistake. The page says so.
`version` is the image's `org.opencontainers.image.version` label.
`hostname` is the container's host name as Docker has it; a container made
before 0.1.1 with the NAS's address has Docker's own (its id). The next
container made has the one `network.domain` gives (see "Config"), which may
differ from it until then.

### Job

```json
{
  "id": "j1764000000000",
  "kind": "upgrade",
  "status": "running",
  "origin": "page",
  "from": "1.3.2",
  "to": "1.4.0",
  "plan": { "id": "p1764000000000", "step": 2, "of": 2, "next": null },
  "steps": [
    { "key": "download", "label": { "key": "Download the image" }, "status": "done",
      "detail": { "key": "{sizeBytes}, {seconds} seconds", "args": { "sizeBytes": 206000000, "seconds": 38 } }, "progress": null },
    { "key": "create", "label": { "key": "Create the new container" }, "status": "done",
      "detail": { "key": "Keeps the folders, port and run-as user" }, "progress": null },
    { "key": "verify", "label": { "key": "Make sure it works" }, "status": "running", "detail": null,
      "progress": { "percent": 15, "detail": { "key": "Waiting for the health check, {seconds} / {limit} seconds", "args": { "seconds": 18, "limit": 120 } } } },
    { "key": "cleanup", "label": { "key": "Remove the old container" }, "status": "pending", "detail": null, "progress": null }
  ],
  "failure": null,
  "result": null,
  "startedAt": "2026-11-24T02:23:12Z",
  "finishedAt": null,
  "log": [
    { "time": "2026-11-24T02:23:12Z", "msg": { "key": "Upgrading the service: {from} → {to}", "args": { "from": "1.3.2", "to": "1.4.0" } } },
    { "time": "2026-11-24T02:24:51Z", "raw": "Error: out of memory while updating the database" }
  ],
  "nextOffset": 2
}
```

- `kind`: `install`, `apply`, `ports` (new ports the website asked for),
  `upgrade` (the service's image), `package_upgrade` (this package),
  `start`, `stop`, `restart`, `remove`.
- `status`:

  | `status` | Meaning | Final |
  | --- | --- | --- |
  | `running` | Working | no |
  | `waiting` | An upgrade or a change of ports the service asked for waits for the service's `proceed` | no |
  | `succeeded` | Done | yes |
  | `failed` | Did not finish; nothing changed, or what changed is described in `failure` | yes |
  | `rolled_back` | The new container did not work; the previous one runs again | yes |
  | `cancelled` | The service cancelled before `proceed`, or (ports) did not send it within 60 seconds | yes |

- `origin`: `page` (this page asked) or `service` (the Vault for iCloud
  website asked, through the protocol).
- `from`, `to`: versions for `upgrade` and `package_upgrade` (and the
  version that runs, for `ports`; `to` is the version an `install` pulls),
  else `null`.
- `ports`: for `ports`, `{ "from": Ports, "to": Ports }` with `Ports` =
  `{ "httpPort", "httpsPort", "nasHttpPort", "nasHttpsPort" }` (the last two
  `null` with an own address); else `null`.
- `plan`: set when the job is a step of "upgrade everything"; `step` and `of`
  count from 1; `next` is `{ "kind": "upgrade", "to": "1.4.0" }` while a later
  step is still to come, else `null`.
- `steps`: in order. `status` is `pending`, `running`, `done`, `failed` or
  `skipped`; `detail` (a Msg or `null`) is a line under the label; `progress`
  is set on the running step when it can say how far it is (`percent` 0–100 or
  `null`, and a Msg). A rollback replaces the steps that will not run with a
  `rollback` step, so the list always reads as what happened.
- `failure` (with `failed` and `rolled_back`):

  ```json
  { "reason": "health_timeout", "seconds": 120, "freeBytes": null, "exitCode": null, "previous": "1.3.2",
    "address": null, "mac": null, "network": null, "port": null, "field": null, "by": null, "name": null, "detail": null }
  ```

  | `reason` | Kinds | Numbers |
  | --- | --- | --- |
  | `download_failed` | install, upgrade, package_upgrade | |
  | `disk_full` | install, upgrade, package_upgrade | `freeBytes` |
  | `port_in_use` | install, apply, ports | `port` when known; `field`, `by`, `name` (ports) |
  | `address_in_use` | install, apply | `address`, `mac` (a device on the network) or `detail` (a container) |
  | `address_timeout` | install, apply, ports, upgrade (DHCP) | `seconds` |
  | `network_missing` | install, apply | `network` (the interface) |
  | `folder_unwritable` | install, apply | |
  | `health_timeout` | install, apply, ports, upgrade | `seconds` |
  | `out_of_memory` | install, apply, ports, upgrade | `freeBytes` (memory) |
  | `exited` | install, apply, ports, upgrade, start, restart | `exitCode` |
  | `checksum_mismatch` | package_upgrade | |
  | `signature_refused` | package_upgrade (QTS refuses packages without a valid signature unless App Center allows them) | |
  | `install_failed` | package_upgrade | |
  | `docker_error` | every kind | |
  | `unknown` | every kind | |

  `previous` is the version (upgrade) that runs again after a rollback.
  `address_in_use` and `network_missing` are found before the old container
  is touched, so the job is `failed` with nothing changed.
  `detail` is a Msg with what the manager knows beyond the reason (Docker's
  text in `{error}`, a path), or `null`. The page words each reason itself
  and adds `detail` under it.
- `result` (with `succeeded`):

  | Kind | `result` |
  | --- | --- |
  | `install` | `{ "version": "1.3.2" }` |
  | `apply`, `ports` | `{ "changed": ["ports"], "restartedAt": "2026-11-24T02:25:06Z", "downtimeSeconds": 31 }` (`network`, `ports`, `folders`, `certificates`, `extra`, `user`) |
  | `upgrade` | `{ "version": "1.4.0", "restartedAt": "2026-11-24T02:25:06Z", "downtimeSeconds": 108 }` |
  | `package_upgrade` | `{ "version": "1.2.0" }` |
  | `start`, `stop`, `restart` | `{}` |
  | `remove` | `{ "keptFolders": true }` |

- `log`: entries from `offset` on (see `GET /jobs/{id}`). An entry is either
  `msg` (a Msg) or `raw` (text the manager did not write, such as a
  container's last output, shown as it is). `nextOffset` is the offset for
  the next poll.

Jobs are kept for 7 days, across restarts of the NAS and upgrades of the
package. A job file whose worker died reads as `failed` with reason
`unknown`.

Steps by kind (the `label` keys; the manager may skip a step, never reorder).
With an address from the router (DHCP), `install`, `apply`, `ports` and
`upgrade` have `address`: Get an address from the router, before `verify`
(Docker's start returns once the router has answered, about 40 seconds; 90
at most).

| Kind | Steps (`key`: label) |
| --- | --- |
| `install` | `folders`: Prepare the folders · `download`: Download Vault for iCloud · `create`: Create the container · `verify`: Make sure it works; on failure a `remove` step (Remove the container that did not start) replaces what will not run |
| `apply` | `stop`: Stop the current container and keep it aside · `create`: Create the container with the new settings · `verify`: Make sure it works · `cleanup`: Remove the old container; on failure the last becomes `rollback`: Switch back to the previous settings |
| `ports` | `check`: Check the new ports · `stop`, `create`: Create the container with the new ports · `verify` · `cleanup`, as `apply` |
| `upgrade` (origin `page`) | `download`: Download Vault for iCloud · `create`: Create the new container · `verify`: Make sure it works · `cleanup`: Remove the old container (and the images of earlier versions, see [Upgrades](#upgrades)); on failure the last becomes `rollback`: Switch back to {version} |
| `upgrade` (origin `service`) | as above, with `prepare`: Wait for Vault for iCloud to get ready, after `download` |
| `package_upgrade` | `download`: Download the package · `verify`: Check the file · `install`: Install · `reload`: Reload this page |
| `start` / `stop` / `restart` | `start`: Start the container / `stop`: Stop the container / `restart`: Restart the container |
| `remove` | `stop`: Stop the container · `remove`: Remove the container |

## Endpoints

All paths are relative to `/IcloudVault/api/v1`.

| Method and path | Body | Answer |
| --- | --- | --- |
| `GET /session` | | [Session](#get-session) |
| `GET /service` | | [Service](#get-service) |
| `GET /service/stats` | | [Stats](#get-servicestats) |
| `GET /service/logs?tail=200&level=error` | | [Log lines](#get-servicelogs) |
| `GET /service/logs/download` | | The whole container log as a file |
| `POST /service` | `{ "config": Config, "image": "ghcr.io/ctsite/icloud-vault@sha256:…" }` | `202 { "jobId" }` (kind `install`; see [`GET /service`](#get-service) `image`) |
| `PUT /service/config` | `{ "config": Config }` | `202 { "jobId" }` (kind `apply`) |
| `PUT /service/domain` | `{ "domain": "photos.example.com" }` | [The domain name](#put-servicedomain) |
| `POST /service/start` | | `202 { "jobId" }` |
| `POST /service/stop` | | `202 { "jobId" }` |
| `POST /service/restart` | | `202 { "jobId" }` |
| `DELETE /service` | | `202 { "jobId" }` (kind `remove`) |
| `GET /updates` | | [Updates](#get-updates) |
| `POST /updates/check` | | Updates, after asking GitHub |
| `POST /upgrades` | `{ "target": "service" \| "package" \| "all" }` | `202 { "jobId", "planId" }` |
| `GET /jobs?active=1` | | `{ "jobs": [Job without log] }` |
| `GET /jobs/{id}?offset=0` | | Job |
| `GET /fs?path=/share/Photos` | | [Folders](#get-fs) |
| `POST /fs/mkdir` | `{ "path": "/share/Photos/iCloud" }` | `{ "path" }` |
| `POST /check/folders` | `{ "config": Config }` | [Folder notes](#post-checkfolders) |
| `POST /check/port` | `{ "port": 8484 }` | [Port check](#post-checkport) |
| `POST /check/ip` | `{ "iface": "bond0", "ip": "192.168.1.50" }` | [Address check](#post-checkip) |
| `POST /check/domain` | `{ "domain": "photos.example.com", "mode": "own", "ip": "192.168.1.50", "host": "192.168.1.20" }` | [DNS check](#post-checkdomain) |
| `GET /networks` | | [Networks](#get-networks) |
| `GET /network/mapping?httpPort=80&httpsPort=443` | | [Mapping](#get-networkmapping) |
| `POST /service/address/seen` | | `{}` (see [`GET /service`](#get-service)) |
| `GET /nas/users` | | [NAS users](#get-nasusers) |

Every `202` answer starts a job; while one runs, every endpoint that would
start another answers `409 busy` with `details.jobId`. The page then follows
that job instead. The page follows a `start`, `stop`, `restart` or `remove`
it started with `GET /jobs/{id}` too, and opens the job's page when it does
not succeed.

### `GET /session`

```json
{
  "user": "admin",
  "manager": { "version": "1.1.0", "arch": "x86_64", "protocol": 1, "supportedImages": ">=1.0.0, <1.5.0", "defaultImage": "1.3.2" },
  "nas": { "hostname": "NAS", "timezone": "Asia/Taipei" },
  "docker": { "ok": true, "version": "27.1.2-qnap8", "error": null }
}
```

`docker.ok` is `false` when `system-docker` does not answer; every endpoint
that needs Docker then answers `503 docker_unavailable`. The page reads
`manager.version` to notice that a package upgrade has been installed (see
[Upgrade everything](#upgrade-everything)). `manager.defaultImage` is the
service version built into the package, which an install pulls only when
GitHub can't be asked; what an install pulls now is `image` of
[`GET /service`](#get-service).

### `GET /service`

Installed:

```json
{
  "installed": true,
  "container": Container,
  "config": Config,
  "address": { "ip": "192.168.1.50", "since": "2026-11-24T02:16:40Z", "moved": null, "network": Network },
  "https": null,
  "setupCode": "7KQ2-RM9X-HN3S",
  "job": Job | null
}
```

Not installed (no container with the package's label):

```json
{
  "installed": false,
  "container": null,
  "config": null,
  "address": null,
  "https": null,
  "setupCode": null,
  "job": null,
  "defaults": Config,
  "previous": Config | null,
  "previousKind": "removed" | "failed" | null,
  "image": { "version": "1.3.4", "reference": "ghcr.io/ctsite/icloud-vault@sha256:…", "sizeBytes": 208000000, "source": "github", "reason": null }
}
```

- `config`: what the container was made from, with the domain name in
  effect (`network.domain`): the one saved last, else the one in the
  container's label (a package installed again without its data folder).
- `address`: where the website is. With the NAS's address `ip`, `since`,
  `moved` and `network` are `null`: the page uses the host name it was
  opened with. With an own address: `ip` is the fixed address, or the one
  the router gave (`null` while the container is not running); `network` is
  the interface (as in `GET /networks`, `null` when it is gone). With DHCP,
  `since` is when the address was first seen, and `moved` (`{ "from":
  "192.168.1.48", "at": time }`) says the router has given another one since,
  until the page sends `POST /service/address/seen`. A change made in the
  settings starts afresh.
- `https`: what the service reports of its HTTPS; always `null` for now
  (the service has no report yet), and the page says to look on the
  website.
- `setupCode`: read from `<data folder>/setup-code` on the host while the
  website has no administrator yet (the file exists), else `null`. The page
  shows it with a copy button.
- `job`: the job that is running or waiting (any kind, any origin), without
  its log, or `null`. The page opens it.
- `defaults`: what the wizard starts from: `/share/Container/icloud-vault/data`,
  `…/cache`, `/share/Container/icloud-vault/icloud` (or the folders of the
  first shared folder when `Container` does not exist), the NAS's address
  with 8484 and 8485 (or the next free pair) on both sides, the default
  interface, the MAC address an own address would get (made the first time
  and kept, so the wizard can show it) and the first user that is not
  `admin`.
- `previous`: the config the manager kept from the last container that went
  away (with the domain name it had), so that installing again offers the
  same folders, port and name, with
  `previousKind` saying why: `removed` (`DELETE /service`, or the container
  was removed elsewhere) or `failed` (an `install` job did not succeed). A
  failed install removes the container it created (the image and the folders
  it created stay), so the page is back at the wizard with these settings.
- `image`: what an install pulls now, and its download size (`0` while the
  registry has not told it):
  - `source: "github"`: the newest published release of
    `ctsite/icloud-vault` that this package can run, from GitHub's last
    answer (see [`GET /updates`](#get-updates)): a release (no preview) with
    an `Image:` line naming one of the project's images by digest, inside
    `supportedImages`, whose `Requires package:` (if any) is not newer than
    this package, the newest by SemVer. `reference` is its image by digest.
    `reason` is `null`.
  - `source: "package"`: the version built into the package
    (`manager.defaultImage`, by digest when the package was built with one),
    because GitHub can't be asked; `reason` says why: `unchecked` (it has
    not been asked yet), `unreachable` or `rate_limited` (the last check
    failed; an earlier answer is not used), `none_fits` (it answered, and
    no release fits).

  The wizard asks GitHub (`POST /updates/check`) when it opens, unless the
  last check is less than 10 minutes old and did not fail, and waits up to
  15 seconds for the answer before it shows the version. `POST /service`
  takes the choice made at that moment into the job (`to`, and the image in
  its parameters, which the install pulls; nothing later changes them). The
  page sends the `image.reference` it showed as `image`: when the choice has
  changed since, the answer is `409 image_changed` and no job starts. A
  request without `image` installs the current choice.

  An install never pulls a version older than the one the chosen data
  folder's data was last run with (an older service refuses its database):
  that is `422 validation` on `folders.data`. The manager knows that version
  from the settings it kept of the last container (`previous`, when it used
  the same data folder: the version it ran, or the version a failed install
  started) and from the database copies upgrades leave in the folder
  (`icloud-vault-<from>.db`, the version before an upgrade, so a lower
  bound); without a database (`icloud-vault.db`) nothing is checked.

### `GET /service/stats`

```json
{ "cpuPercent": 2.1, "memoryBytes": 186000000, "memoryLimitBytes": 8000000000 }
```

All `null` when the container is not running. It takes about a second (Docker
samples the CPU twice), so the page asks for it separately from
`GET /service`.

### `GET /service/logs`

`tail` 1–2000 (default 200) lines from the end; `level=error` keeps lines at
warning level or above.

```json
{ "lines": [ { "time": "2026-11-24T02:16:12Z", "level": "info", "text": "Vault for iCloud 1.3.2 started, listening on 8484" } ], "truncated": true }
```

`level` is `error`, `warn`, `info`, `debug` or `null` (output without a
level). The manager reads Docker's log with timestamps, removes ANSI escapes
and takes the level from the service's log format. `truncated` is `true` when
older lines exist.

`GET /service/logs/download` answers `text/plain; charset=utf-8` with
`Content-Disposition: attachment; filename="icloud-vault-<yyyymmdd-hhmm>.log"`:
every line Docker keeps, as `<time> <text>`, at most 20 MB (the newest). The
page fetches it (so an ended session shows on the page as the usual error
envelope) and saves it under that name. Errors are the usual JSON envelope.

### `GET /updates`

```json
{
  "checkedAt": "2026-11-24T02:21:04Z",
  "error": null,
  "package": {
    "current": "1.1.0",
    "available": { "version": "1.2.0", "publishedAt": "2026-11-20T08:00:00Z", "notesUrl": "https://github.com/ctsite/icloud-vault-qnap/releases/tag/v1.2.0", "fileName": "icloud-vault-qnap_1.2.0_x86_64.qpkg", "sizeBytes": 2100000, "sha256": "9c41e2…b7d05a" }
  },
  "service": {
    "current": "1.3.2",
    "available": { "version": "1.4.0", "publishedAt": "2026-11-20T08:00:00Z", "notesUrl": "https://github.com/ctsite/icloud-vault/releases/tag/v1.4.0", "image": "ghcr.io/ctsite/icloud-vault@sha256:…", "sizeBytes": 206000000, "requiresPackage": "1.2.0" }
  }
}
```

- The manager asks GitHub (the releases of `ctsite/icloud-vault-qnap` and
  `ctsite/icloud-vault`) only in `POST /updates/check`, anonymously with
  `User-Agent: icloud-vault-qnap`, and keeps the answer in its data folder.
  The status page sends that request when it opens and `checkedAt` is `null`
  or more than 6 hours old (the install wizard: see `GET /service` `image`), and when the administrator presses "Check now". It takes
  at most 15 seconds.
- `available` is `null` when nothing newer exists. Only releases are
  considered (no previews). For the service, only releases with an
  `Image:` line are offered, and `requiresPackage` comes from their
  `Requires package:` line (the service's `docs/upgrades.md`); it is `null`
  when the release does not say.
- A service release outside `supportedImages` of this package, or whose
  `requiresPackage` is newer than this package, can only be installed after
  the package: the page numbers the two rows and makes "Upgrade everything"
  the main action.
- `error` is a Msg when the last check failed (`GitHub could not be reached`,
  `GitHub's rate limit was reached; checking again after {retryAt}`), with
  the previous answer kept.

### `POST /upgrades`

- `target: "service"` installs `service.available` (recreate with rollback,
  below). `409 package_too_old` when it needs a newer package.
- `target: "package"` installs `package.available`.
- `target: "all"` writes a plan (`planId`) to the manager's data folder and
  starts its first step, the package (`plan.step` 1 of 2,
  `next: { "kind": "upgrade", "to": … }`). When only one of the two has an
  update, it is that one alone and `planId` is `null`.

`409 no_update` when the target is up to date, `409 busy` while a job runs.

### `GET /jobs/{id}`

`offset` (default 0) is the number of log entries the page already has; the
answer holds the entries from there and `nextOffset`. The page polls once a
second while the job is not final and keeps polling through network errors
and `5xx` answers (the package may be replacing itself), backing off to every
5 seconds.

`GET /jobs?active=1` lists the jobs that are `running` or `waiting`; without
`active`, the last 20, each with its `plan`. The page finds the next step of
a plan there (the job with the same `plan.id` and the next `plan.step`), even
when that step is already over by the time the page has reloaded.

### `GET /fs`

`path` defaults to `/share`, which lists the shared folders.

```json
{
  "path": "/share/Photos",
  "parent": "/share",
  "dirs": [ { "name": "iCloud", "path": "/share/Photos/iCloud", "selectable": true } ],
  "freeBytes": 2540000000000
}
```

Only folders, sorted by name; hidden and system folders (folder rules) are
left out. `parent` is `null` at `/share`. `freeBytes` is the free space of
the volume `path` is on (`null` at `/share`). A `path` that breaks the folder
rules answers `422 validation` (field `path`).

`POST /fs/mkdir` creates one folder whose parent exists, owned by `admin`;
`422 validation` (field `path`) when the name or place is not allowed
(`A folder with this name already exists`, `A folder name can't contain / or start with a dot`).

### `POST /check/folders`

The folder rules for a whole config, plus what the manager finds on the disk.

```json
{
  "fields": {
    "folders.data": { "level": "info", "msg": { "key": "This folder already holds Vault for iCloud data (version {version}); the new container continues with it", "args": { "version": "1.3.2" } } },
    "folders.photos.0.host": { "level": "warning", "msg": { "key": "The run-as user can't write to this folder yet; the install gives it to that user" } },
    "folders.certificates": { "level": "info", "msg": { "key": "Found {count} certificate or key files, such as {fileName}; the run-as user {user} can read them.", "args": { "count": 3, "fileName": "fullchain.pem", "user": "photos" } } },
    "folders.extra.0.host": { "level": "warning", "msg": { "key": "This is a link to the NAS system folder {target}. It can be added, read-only.", "args": { "target": "/etc/config/stunnel" } }, "readOnly": true }
  }
}
```

`level` is `error` (the config would be refused), `warning` or `info`. Only
fields with something to say are listed. For the certificate folder the
manager looks only at what it can: the `.pem`, `.crt`, `.cer` and `.key`
files in it and whether the run-as user may read them by their owner and
mode (it does not read certificates; the website checks them). For an
other folder it says whether the run-as user may read it; `readOnly: true`
marks a folder that can only be mounted read-only. A `{kind}` argument is
`data`, `cache`, `backup`, `certificates` or `other`, a `{what}` argument
`data`, `cache`, `backups` or `temporary`; the page words them.

### `POST /check/port`

The NAS's side of a mapping.

```json
{ "valid": true, "available": false, "usedBy": { "kind": "qts", "name": "QTS" }, "msg": { "key": "QTS's own pages use this port. Choose another one." } }
```

- `valid` is `false` below 1024 (`msg`: `The NAS keeps the ports below 1024 for itself. Enter one from 1024 to 65535.`)
  and outside 1–65535 (`Enter a port from {min} to {max}`).
- `usedBy.kind`: `qts` (QTS's own web, file and system services), `container`
  (a container on either Docker daemon publishes it, or would when it
  starts; `name`), `process` (another program listens on it; `name` when
  known). This package's containers count as free.
- `msg` says what to do; with `available: true` it is `This port is free`.

### `POST /check/ip`

A fixed address on an interface, as the page types it (the page waits for
a pause in the typing; the answer takes up to about three seconds).

```json
{ "valid": true, "available": false, "reason": "lan", "msg": { "key": "A device is using this address right now (MAC address {mac}). Choose another one.", "args": { "mac": "a4:83:e7:12:9c:01" } }, "mac": "a4:83:e7:12:9c:01", "name": null }
```

- `valid` is `false` for what the address itself breaks (its form, the
  subnet, the network's own addresses, the NAS's, the router's), with the
  reason in `msg`.
- `reason`: `null` (free: `No device is using this address right now`),
  `container` (another container on either Docker is set to it or has it,
  stopped ones too; `name`), `lan` (a device answered the NAS's ARP probe;
  `mac`, and `name` when it is a container), `unchecked` (the NAS could not
  ask; `available` stays `true` and the install asks again). This package's
  own containers and MAC addresses do not count.
- Nobody answering means no device that is on now uses it; one that is off
  or asleep does not answer. The install and apply jobs ask again before
  anything changes.

### `PUT /service/domain`

Saves the domain name (`""` for none), at once and without a job: the
page's address and "Open" use it from the next `GET /service` on. The
container is not touched; the next one made takes it as its host name.

```json
{ "domain": "photos.example.com" }
```

The answer is the name as it is kept (lower case, no dot at the end).
`409 conflict` when there is no container; `422 validation` (field
`domain`) for a name that is not one; it is allowed while a job runs (the
job's new container takes the name in effect when it is made).

### `POST /check/domain`

Where a domain name points, as the NAS looks it up, against the addresses
the website has. It does not connect anywhere: with an own address the NAS
cannot reach the container, so only DNS is asked.

```json
{ "valid": true, "state": "elsewhere", "resolves": ["192.168.1.8"], "expected": ["192.168.1.20", "10.0.0.2"], "msg": null }
```

- The addresses to compare with come from `mode` and `ip` (the network the
  wizard is choosing), or, without `mode`, from the container's network:
  - `nas`: every IPv4 address of the NAS (loopback and link-local left
    out), those of its networks (`GET /networks`, the default first) before
    the rest; `host`, the address the page was opened with, comes first
    when it is one of them;
  - `own` with `ip`: that address (`422 validation`, field `ip`, when it is
    not one);
  - `own` without `ip` (DHCP): the address the router gave the container,
    while it runs with one; none before the install.
- `expected` lists them, the first being the one to point the name at.
- `state`:

  | `state` | When |
  | --- | --- |
  | `here` | An address the name has is one of `expected` |
  | `elsewhere` | The name has addresses, none of them in `expected` |
  | `missing` | The name has no IPv4 address (it is not found, or has no A record) |
  | `found` | The name has addresses, and there is none to compare with (`expected` is empty) |
  | `unchecked` | The NAS's resolver did not answer within 2 seconds |

- `resolves` are the name's IPv4 addresses, sorted.
- `valid` is `false` for a name that is not one (the rules of
  `network.domain`), with `state: null` and the reason in `msg`; `msg` is
  `null` otherwise, and the page words each state itself. No state keeps a
  name from being saved or installed with.

### `GET /networks`

The interfaces an own address can be on, from Container Station's
`qnetwork-tool vswitch list` (or `ethernet list` without virtual switches):

```json
{ "networks": [ { "iface": "bond0", "name": "Adapter 1+2", "switchName": "Virtual Switch 1", "subnet": "192.168.1.0/24",
  "gateway": "192.168.1.1", "nasAddress": "192.168.1.20", "first": "192.168.1.1", "last": "192.168.1.254", "default": true } ] }
```

Only interfaces of a virtual switch (or with an address) are listed;
`subnet`, `gateway`, `first` and `last` may be `null` (then only DHCP
works there). An empty list (no Container Station, no interface) means the
page cannot offer an own address.

### `GET /network/mapping`

The NAS's side a mapping of `httpPort` and `httpsPort` starts from, when
the settings move Vault for iCloud to the NAS's address: the same numbers
when the NAS can use them (1024 or more, free), else 8484 and 8485 or the
next free pair.

```json
{ "nasHttpPort": 8484, "nasHttpsPort": 8485 }
```

### `GET /nas/users`

```json
{ "users": [ { "name": "photos", "uid": 1001, "gid": 100, "group": "everyone", "admin": false } ] }
```

QTS users that can sign in, `admin` first; `gid` is the user's primary group.

## Upgrades

### The service's image

Started on the page (`POST /upgrades`), the manager:

1. pulls `service.available.image` by digest (step `download`, with
   `progress` in bytes);
2. stops the container with up to 60 seconds to stop (the service ends its
   syncs at a safe point), sets its restart policy to `no` and renames it
   `icloud-vault-previous`; copies `icloud-vault.db` from the stopped data
   folder to `<data folder>/icloud-vault-<from>.db` (the copy the website
   makes itself before an upgrade it asked for); creates the new container
   with the same config, environment, labels and limits and the new image,
   and starts it (step `create`);
3. waits up to 120 seconds for its health check (step `verify`, `progress`
   with the seconds);
4. on success removes the old container and then the images of earlier
   versions (step `cleanup`): every image of `ghcr.io/ctsite/icloud-vault` or
   `docker.io/ctsite/icloud-vault`, named only there, other than the one the
   new container runs. That is the version just replaced and any that earlier
   packages, failed upgrades or a removed container left. One a container
   uses (a stopped one too) stays. The others lose their names one by one,
   tags first, never forced, and the last name takes the image along: Docker
   removes an image by its id only when one tag at most names it. One that is
   gone already is fine. Otherwise it removes the new one; puts the copy
   back when the new version changed the database's structure (its
   `PRAGMA user_version` is greater), keeping the changed file as
   `icloud-vault.db.failed-<to>`; gives the old container its name and
   restart policy back and starts it (step `rollback`). The job ends
   `rolled_back` with the reason, and both images stay.

A pull that fails ends the job `failed` with nothing changed.

### What the service asks for

The website's "Upgrade" (About and updates) reaches the manager through the
protocol. Each protocol upgrade is a job of this API with `origin: "service"`
and the same `id`, so this page shows it while it runs and answers `409 busy`
to anything else. The two views of the job:

| Protocol `state` | Job `status` | Step running |
| --- | --- | --- |
| `preparing` | `running` | `download` |
| `ready` | `waiting` | `prepare` (the service pauses its syncs and backs up its database) |
| `running` | `running` | `create`, `verify` or `rollback` (protocol `step`: `stop`/`start` → `create`, `verify`, `rollback`) |
| `succeeded` | `succeeded` | |
| `rolled_back` | `rolled_back` | |
| `failed` | `failed` | |
| `cancelled` | `cancelled` | |

- Protocol `POST /upgrades` checks the image and the version range as the
  protocol says, then starts the job; `POST /upgrades/{id}/proceed` moves it
  from `waiting` to `running`; `DELETE /upgrades/{id}` cancels it.
- The protocol's `failure` is the job's `failure` (same reasons; the page's
  list is longer). The protocol's `log` is the job's `log` with each `msg`
  filled in English and each `raw` as it is, prefixed with the time.
- While a job of the page runs, protocol `POST /upgrades` answers
  `409 {"code": "busy"}`, and the reverse.
- The page offers nothing during `waiting` but the progress: the service
  drives that part, and gives up after 30 minutes on its own.

New ports (protocol `POST /network/ports`, capability `ports` in
`GET /info`) are a job of kind `ports`, `origin: "service"`, with the
service's id; `ports` holds the four ports before and after (the NAS side
follows a port of the website's pair when it was the same number, else it
stays). The job waits (`waiting`, protocol `ready`) for the service's
`proceed`, at most 60 seconds (`cancelled`, nothing changed), then checks
the ports again (step `check`; one taken in the meantime ends it `failed`,
`port_in_use`) and recreates the container as `apply` does. Protocol
`step`: `check`; `stop`; `start` for `create` and `address`; `verify`;
`rollback`. The protocol's `failure` carries `field`, `port`, `by` and
`name` for `port_in_use`; reasons the protocol does not know are
`unknown`. The page shows the job like any other, as asked for by the
website, and its settings and status follow the new ports when it ends.

### This package

A `package_upgrade` job downloads `package.available.fileName` from the
package's GitHub release over HTTPS (step `download`), compares its SHA-256
with the one published in the release (step `verify`), and hands it to QTS's
installer (step `install`, about 20 seconds). Installing replaces the manager
and the page; the job's worker keeps running from the old file until QTS's
installer returns, then marks `install` done and `reload` running. The new
manager, the first time it runs, marks `reload` done and the job
`succeeded`.

While QTS installs, requests may fail or answer `404`/`502` for a few seconds
(the Apache configuration is rewritten). The page keeps polling, and polls
`GET /session` as well: when `manager.version` equals the job's `to`, it
reloads itself, so the browser gets the new page. If that has not happened
after a minute, the page says to refresh by hand. The container is never
touched.

### Upgrade everything

`POST /upgrades {"target": "all"}` writes the plan, `{ "id", "steps":
["package_upgrade", "upgrade"], "to": { "package": "1.2.0", "service": "1.4.0" } }`,
to the manager's data folder (`<Install_Path>/data/`, kept across package
upgrades) and starts the package's job. Step 2 is started by the manager, not
by the page, so that it runs even when the browser is closed:

- the new package's service script runs `manager resume` when QTS starts the
  package after installing it, which starts the plan's next job;
- as a fallback, any API request finds a plan whose next step has not started
  and starts it.

The second job (`upgrade`, `plan.step` 2 of 2) checks the new manager's
`supportedImages` first, then runs as above. After reloading, the page finds
it in `GET /service` `job` while it runs, or in `GET /jobs` by `plan.id` once
it is over, and shows it as "Upgrade everything, step 2 of 2". A failed step
1 ends the plan; step 2 is not started.

## Message keys

Every Msg key the manager sends, by where it appears. Placeholders as listed.

### Errors and fields

- `The request was not understood`
- `Your QTS session has ended`
- `Only QTS administrators can manage Vault for iCloud`
- `This request did not come from the management page`
- `Not found`
- `Another task is still running. Wait for it to finish.`
- `The container already exists`
- `There is no container yet`
- `Nothing has changed`
- `There is nothing to upgrade`
- `Upgrade the package to {version} first`
- `The version to install is now {version}. Check it, then install again.`
- `Check the fields marked in red`
- `Something went wrong on the NAS: {error}`
- `Docker reported an error: {error}`
- `Container Station is not running`
- `QTS did not answer the sign-in check`
- `Choose a folder`
- `Only folders under {path} can be used`
- `System folders can't be used`
- `This folder does not exist, and neither does the folder above it`
- `The same folder is chosen twice`
- `A chosen folder can't be inside another chosen folder`
- `This folder already holds Vault for iCloud data (version {version}); the new container continues with it`
- `This folder already holds Vault for iCloud data; the new container continues with it`
- `This folder holds data of Vault for iCloud {version}, newer than {installs}, the newest version this package can install. Install a newer package first, or choose another folder.`
- `This folder holds data of Vault for iCloud {version}, newer than {installs}, the version built into this package, and GitHub can't be asked for a newer one right now. Try again later, or choose another folder.`
- `This folder is not empty; Vault for iCloud adds its own files next to what is there`
- `The run-as user can't write to this folder yet; the install gives it to that user`
- `This folder does not exist. Create it in File Station, or choose another one.`
- `This is a {kind} folder; it can't also be the certificate folder. Put the certificate in another folder.`
- `The {kind} folder {path} is inside this folder. Chosen folders can't contain each other; choose another one.`
- `This folder is inside the {kind} folder, so Vault for iCloud already sees it, at {path}. There is no need to add it.`
- `This folder is inside the data folder, so Vault for iCloud already reads it, as {path}. Leave this field empty.`
- `Found {count} certificate or key files, such as {fileName}; the run-as user {user} can read them.`
- `This folder has no .pem, .crt, .cer or .key files. You can enter it and put the certificate in later, or enter the folder that holds it.`
- `The run-as user {user} can't read {fileName}, so HTTPS can't start with it. Give {user} read access in File Station, then press “Check again”.`
- `This is a link to the NAS system folder {target}, whose files only admin can read, not the run-as user {user}. Copy the certificate to a shared folder {user} can read.`
- `This is a link to the NAS system folder {target}. It can be added, read-only.`
- `The folder exists; the run-as user {user} can read it.`
- `The run-as user {user} can't read this folder yet. Give it read access in File Station.`
- `The place starts with /, for example /mnt/import.`
- `/certs is kept for the HTTPS certificate folder. Choose another one, for example {example}.`
- `{path} is where Vault for iCloud keeps its {what}. Choose another one, for example {example}.`
- `Places under {root} are needed to run Vault for iCloud. Choose another one, for example {example}.`
- `Another folder above already uses {path}. Choose another one, for example {example}.`
- `A folder with this name already exists`
- `A folder name can't contain / or start with a dot`
- `Enter a port from {min} to {max}`
- `This port is free`
- `QTS's own pages use this port. Choose another one.`
- `The container {name} uses this port. Choose another one.`
- `Another program on the NAS uses this port. Choose another one.`
- `The NAS keeps the ports below 1024 for itself. Enter one from 1024 to 65535.`
- `The website and HTTPS can't use the same port on the NAS.`
- `The website and HTTPS can't use the same port.`
- `Choose a network`
- `The NAS no longer has the network {network}. Choose a network again in Settings, or use the NAS's address.`
- `Enter an address, for example 192.168.1.50.`
- `An address looks like 192.168.1.50: four numbers from 0 to 255.`
- `This network has no subnet for a fixed address. Choose Automatic (DHCP) instead.`
- `This address is not on {network}'s network. Use one from {first} to {last}.`
- `The network keeps this address for itself. Use one from {first} to {last}.`
- `This is the NAS's own address. To share it, choose “Use the NAS's address” instead.`
- `This is the router's address. Choose another one.`
- `The container {name} already uses this address. Choose another one.`
- `A device is using this address right now (MAC address {mac}). Choose another one.`
- `Can't check right now whether another device uses this address. You can go on; the install checks again.`
- `No device is using this address right now`
- `The name can only use letters, digits, hyphens and dots, for example photos.example.com.`
- `Enter the whole name, with at least one dot, for example photos.example.com.`
- `This is an address, not a name. Enter a name, for example photos.example.com.`
- `The name is too long: 253 characters at most.`
- `Choose a NAS user`
- `This NAS user no longer exists`
- `GitHub could not be reached`
- `GitHub's rate limit was reached; checking again after {retryAt}`

### Job steps and details

- `Prepare the folders`
- `Download Vault for iCloud`
- `Create the container`
- `Create the new container`
- `Create the container with the new settings`
- `Create the container with the new ports`
- `Check the new ports`
- `Stop the current container and keep it aside`
- `Get an address from the router`
- `Remove the container that did not start`
- `Make sure it works`
- `Remove the old container`
- `Switch back to {version}`
- `Switch back to the previous settings`
- `Wait for Vault for iCloud to get ready`
- `Download the package`
- `Check the file`
- `Install`
- `Reload this page`
- `Start the container`
- `Stop the container`
- `Restart the container`
- `Remove the container`
- `{sizeBytes}, {seconds} seconds`
- `{doneBytes} of {totalBytes}`
- `Keeps the folders, network and run-as user`
- `Kept as {name}`
- `On {network}, MAC address {mac}`
- `Website {http}, HTTPS {https}`
- `Usually about 40 seconds; waited {seconds} so far`
- `The router gave {address}`
- `The router gave no address within {seconds} seconds`
- `No program on the NAS uses {port}`
- `No program on the NAS uses {port} or {other}`
- `The ports on the NAS stay as they are`
- `The folders and the downloaded Vault for iCloud stay`
- `Waiting for the health check, {seconds} / {limit} seconds`
- `Passed the health check in {seconds} seconds`
- `Did not pass the health check within {seconds} seconds`
- `The previous container is back and passed its health check`
- `The previous settings are back`
- `Pausing syncs and backing up the database`
- `{fileName}, {sizeBytes}`
- `SHA-256 matches the one published on GitHub: {sha256}`
- `QTS installs it, about {seconds} seconds`
- `Created {count} folders`
- `Folders are ready`

### Job log lines

- `Installing Vault for iCloud {version}`
- `Created the folder {path}`
- `Downloading {image}`
- `Downloaded {sizeBytes}`
- `Created the container {name}`
- `Using the network {name} ({network})`
- `Created the network {name} ({network})`
- `The container {name} already uses {address}`
- `A device answers at {address} (MAC address {mac})`
- `No device answers at {address}`
- `Could not ask whether a device uses {address}; going on`
- `Started the container; waiting for the router to give an address`
- `Removed the container that did not start`
- `Started the container; waiting for its health check`
- `Passed the health check`
- `Done`
- `Applying the new settings`
- `Upgrading the service: {from} → {to}`
- `Stopped the old container and kept it as {name}`
- `Copied the database to {fileName}`
- `Created the new container with the same settings ({version})`
- `Started the new container; waiting for its health check`
- `Removed the old container {name}`
- `Removed the image of Vault for iCloud {version}`
- `The new container stopped: out of memory`
- `The new container stopped with exit code {exitCode}`
- `The container stopped with exit code {exitCode}`
- `Did not pass the health check within {seconds} seconds`
- `Removed the new container and gave {name} its name back`
- `Put the database copy back`
- `{version} passed its health check; switched back`
- `The previous settings passed the health check; switched back`
- `Last output of the new container:`
- `Last output of the container:`
- `Vault for iCloud asked to upgrade to {to}`
- `Waiting for Vault for iCloud to pause its syncs and back up its database`
- `Vault for iCloud is ready; replacing the container`
- `Vault for iCloud cancelled the upgrade`
- `Vault for iCloud asked for new ports: website {http}, HTTPS {https}`
- `Vault for iCloud paused its syncs; changing the ports`
- `Vault for iCloud did not go on; nothing changed`
- `Checked {port}: free`
- `Checked {port}: it is in use`
- `Upgrading this package: {from} → {to}`
- `Downloading {fileName}`
- `SHA-256 matches the published checksum`
- `SHA-256 does not match: expected {expected}, got {actual}`
- `Handing the package to QTS`
- `QTS installed version {version}`
- `QTS refused the package: {error}`
- `Could not download: {error}`
- `Next: upgrading the service to {version} once the package is installed`
- `Starting step 2: upgrading the service to {version}`
- `Stopped the container`
- `Started the container`
- `Restarted the container`
- `Removed the container {name}; the folders were kept`

## Manager notes

What the manager does beyond the contract above, for whoever changes it
(`manager/src/`).

- **One program.** `bin/icloud-vault-manager` is the CGI, the worker of a job
  (`job-run <id>`, started detached with its own session and the job's lock
  handed over), `resume` (below) and a command line for an administrator's
  shell: `icloud-vault-manager api GET /service`, `check-updates`,
  `--version`. It is a static x86_64 program; its only libraries are
  serde, serde_json, libc and sha2. The programs it runs are QTS's installer
  (a package upgrade) and Container Station's `qnetwork-tool`, with an argv,
  never through a shell.
- **Data.** `<Install_Path>/data/` (root only): `jobs/` (a job's file and its
  log, one JSON entry per line), `state/updates.json`, `state/previous.json`
  (the settings of the last container that went away, why, and the version
  that last ran on its data folder when known),
  `state/plan.json`, `state/mac.json` (the MAC address a new own address
  gets), `state/address.json` (the address last seen with DHCP),
  `state/domain.json` (the domain name saved last; removing the container
  moves it into `previous.json`), `run/` (the lock, the session cache,
  scratch files).
  `state/settings.json` may hold `managerUrl` to override the address below.
- **One job at a time.** Every job, whatever its kind or origin, holds one
  `flock`; a job whose worker died reads as `failed` (`unknown`). Page jobs
  are `j` and the time in milliseconds; the service's upgrades keep the id
  the service chose (letters, digits, `-`, `_`, at most 64).
- **The service's secret** is 32 random bytes in hex, made at install and
  kept through apply and upgrade (the new container gets the same
  environment). The manager reads it back from the container's environment,
  so a reinstalled package without its data folder still knows it.
- **Where the service reaches the manager:** `ICV_QPKG_MANAGER_URL` is
  `http://<host>:<QTS's HTTP port (System › Web Access Port)>/IcloudVault/api/service/v1`,
  where the host is, with the NAS's address, the gateway of
  system-docker's bridge network, and with an own address the NAS's own
  address on that interface (a `qnet` container and the NAS reach each
  other). It is fixed when the container is made: a NAS whose own address
  changes needs an apply (or upgrade) before the website reaches it again.
  The service follows no redirects and trusts no QTS certificate, so a QTS
  that sends its HTTP port to HTTPS keeps the service from reaching the
  manager.
- **Networks.** The interfaces come from `qnetwork-tool` (in Container
  Station's install folder, from `/etc/config/qpkg.conf`): `vswitch list`,
  one entry per physical interface of a virtual switch, and `arp --iface
  <switch> --ip <address> --format json --timeout 2` for the probe. A
  container with an own address joins a `qnet` network on system-docker:
  one bound to the same interface (in its IPAM or driver options) with the
  same subnet (fixed) or none (`0.0.0.0/0`, DHCP), or one the manager makes,
  `qnet-static-<iface>-icv` or `qnet-dhcp-<iface>-icv`, with the interface
  in both the driver's and the IPAM's options (labelled
  `icloud-vault-qnap.created=1`; the manager never removes networks). The
  endpoint gets `IPAMConfig.IPv4Address` (fixed) and `MacAddress`; the
  Engine API is `/v1.44` because older versions drop the endpoint's MAC
  address. The two Docker daemons do not share the address book of their
  `qnet` networks, so addresses and MAC addresses are checked against the
  containers of both, stopped ones too.
- **Recreating with an own address.** The old container's restart policy
  becomes `no` before it is renamed aside, or the NAS's next boot would
  start it and fight for the address. A new fixed address is checked once
  more (containers, then the ARP probe) before the old container is
  stopped. With DHCP, Docker's start answers once the router has given an
  address (about 40 seconds); after 90 seconds without one the job fails
  (`address_timeout`) and switches back. The health check runs inside the
  container, so it does not depend on the network; the manager itself never
  connects to the container (the setup code is a file in the data folder),
  which keeps working with an own address.
- **The DNS check** asks the NAS's own resolver (the C library's, with
  `/etc/hosts` and the NAS's DNS servers) on a thread of its own and stops
  waiting after 2 seconds, so a slow resolver never holds the request. The
  NAS's addresses are the `/32 host LOCAL` entries of `/proc/net/fib_trie`
  and those `qnetwork-tool` reports.
- **The image an install pulls** is chosen from GitHub's last answer kept in
  `state/updates.json` (`GET /service` `image`); GitHub is asked only by
  `POST /updates/check`, never by `POST /service`. The version built into
  the package, `ghcr.io/ctsite/icloud-vault:<default>` by tag or by digest
  when the package was built with one (`ICVQ_DEFAULT_IMAGE`,
  `ICVQ_DEFAULT_DIGEST`), is only the fallback. Upgrades, applying settings,
  changes of ports, rollbacks and package upgrades never use this choice:
  they keep the container's image or go by the digest of a release.
- **Sizes.** `image.sizeBytes` and `service.available.sizeBytes` are the
  linux/amd64 layers of the registry's manifest, asked anonymously during
  `POST /updates/check`; `0` until then. The check asks for the newest
  release's and the built-in version's; while there is no container it also
  asks for the release an install would pull when that is another one.
- **The package's releases.** A release `v<version>` of
  `ctsite/icloud-vault-qnap` carries `icloud-vault-qnap_<version>_x86_64.qpkg`;
  its SHA-256 is GitHub's own digest of the asset, else a line of the notes,
  `SHA-256: <hex>` or `<hex>  <file name>`. A release without one is not
  offered. Only files under
  `https://github.com/ctsite/icloud-vault-qnap/releases/download/` are
  downloaded, over HTTPS only (QTS's curl, redirects included).
- **This package's upgrade** runs its worker from a copy of the program in
  `run/`, since QTS's installer (`sh <file>.qpkg`) replaces the one in
  `bin/`. A refusal that mentions a signature is `signature_refused`,
  anything else `install_failed`. QTS starts the new package with its
  service script, which runs `icloud-vault-manager resume`: that waits
  (detached) until the old worker has returned from the installer, closes the
  job and starts step 2 of a plan.
- **Database copies.** Before a page upgrade the manager copies the stopped
  service's `icloud-vault.db` (and its `-wal`) to
  `icloud-vault-<from>.db`. "The schema changed" is SQLite's `user_version`,
  read from the database's first page or, when the WAL holds a newer
  committed copy of it, from the WAL. Every file of the data folder is opened
  without following links and created only when it is not there.
- **Health.** A new container must report `healthy` within 120 seconds (an
  upgrade the service asked for: its `healthTimeoutSeconds`); one that stops
  is `exited`, one killed for memory `out_of_memory` (with the NAS's
  available memory). After a start or a restart, a container that stops
  within five seconds fails the job.
- **The web server.** The package's Apache configuration
  (`shared/IcloudVault.sh`) runs only the manager, passes the service's
  `Authorization` header to it (`CGIPassAuth`, and `SetEnvIf` for an Apache
  without it), and is checked with the server's own `-t` before QTS's web
  server reloads: when the server accepts its configuration without the
  package's file and refuses it with the file, the file is taken out again
  and the package does not start.
- **Stand-ins.** Debug builds read switches the tests use (`ICVQ_ROOT` for a
  scratch host, `ICVQ_QTS_AUTH`, `ICVQ_GITHUB_API`, `ICVQ_REGISTRY`,
  `ICVQ_QNETWORK_TOOL`, `ICVQ_TEST_*`, such as `ICVQ_TEST_DNS`, a JSON file
  of names and addresses that stands in for the resolver); release builds
  ignore them. Three of them let a debug build run against a real Docker
  daemon that has other containers and images: `ICVQ_CONTAINER_NAME` names
  the service's container (and `<name>-previous` the one an upgrade keeps
  aside) instead of `icloud-vault`; `ICVQ_IMAGE_REPOSITORY`, a
  repository of a registry on loopback (`127.0.0.1:<port>/<path>` or
  `localhost:<port>/<path>`), replaces the project's two repositories in
  everything that names an image: the `Image:` lines it accepts, the pulls,
  and the images an upgrade removes afterwards; and `ICVQ_PUBLISH_ADDRESS`,
  a loopback IP address (in `127.0.0.0/8`, or `::1`), is the address every
  container the manager makes publishes its ports on, instead of every
  address of the NAS (any other value is ignored; a container with its own
  address publishes nothing either way). `ICVQ_DATA`,
  `ICVQ_DOCKER_SOCK` and `ICVQ_CS_DOCKER_SOCK` work in every build.

## Security headers

The package's Apache configuration serves `web/dist/` as static files only
(no handler can execute a file there) with:

```
Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'
X-Content-Type-Options: nosniff
Referrer-Policy: same-origin
Cache-Control: no-cache            (for .html, .js, .css, .json)
```

`frame-ancestors 'self'` lets the QTS desktop open the page in its own frame.
The page also carries a stricter policy of its own in a `<meta>` element
(`web/csp.ts`: no inline script, no `style` attributes in markup, nothing from
another origin), so both apply. The e2e tests serve the build under
`/IcloudVault/` with exactly this header, and fail on any violation.
