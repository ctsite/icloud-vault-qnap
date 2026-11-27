# The manager API

The package has one program on the NAS, the **manager**: a CGI that QTS's
administration web server (Apache, ports 8080/443) runs for every request.
It answers two callers:

| Caller | Base URL | Authentication | Contract |
| --- | --- | --- | --- |
| The management page (`web/`) | `/IcloudVault/api/v1` | The QTS session of an administrator | This document |
| The Vault for iCloud service, from inside its container | `/IcloudVault/api/service/v1` | `Authorization: Bearer <ICV_QPKG_TOKEN>` | The service's [package-manager-protocol.md](https://github.com/ctsite/icloud-vault/blob/main/docs/package-manager-protocol.md), protocol 1; how it meets this API is in [Upgrades the service asks for](#upgrades-the-service-asks-for) |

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
| 422 | `validation` | A field is wrong; `fields` maps its path to a Msg | `Check the fields marked in red` |
| 500 | `internal` | A bug or an unexpected system error | `Something went wrong on the NAS: {error}` |
| 502 | `docker_error` | Docker answered with an error | `Docker reported an error: {error}` |
| 503 | `docker_unavailable` | `system-docker` does not answer (Container Station is stopped) | `Container Station is not running` |
| 503 | `qts_unavailable` | QTS did not answer the session check | `QTS did not answer the sign-in check` |

`fields` paths are relative to the object sent: `port`, `user`,
`folders.data`, `folders.cache`, `folders.photos.1.host`.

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
    ]
  },
  "port": 8484,
  "user": { "name": "photos", "uid": 1001, "gid": 100 }
}
```

| Field | Rules |
| --- | --- |
| `folders.data` | Mounted at `/data`. Folder rules below. |
| `folders.cache` | Mounted at `/cache`. Folder rules below. |
| `folders.photos` | 1 to 8 entries. `host`: folder rules below. `container`: `/icloud` or `/icloud<n>` (`n` 2–99), unique. The page gives the first `/icloud` and each added one the lowest free `/icloud<n>`; a path never changes once the container uses it, because the service's backup folders are stored as container paths. The manager sets `ICV_BACKUP_ROOTS` to the container paths joined with `:`. |
| `port` | 1024–65535. The NAS port, published to the same port in the container; the manager sets `ICV_HTTP_PORT` to it, so the service's own port setting follows (its website's **System › Network and HTTPS** shows it as set by the package). |
| `user` | A QTS user from `GET /nas/users`. The manager sets `PUID` and `PGID` to `uid` and `gid`; the service makes `/data` and `/cache` belong to them and writes the backed-up photos as that user. `uid` 0 (`admin`) keeps root and is allowed with a warning. |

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
  photo archive);
- a folder that does not exist yet is accepted when the nearest folder above
  it that exists is inside a shared folder and passes the rules; the install
  or apply job creates it (and the missing folders above it), owned by the
  run-as user.

The container gets more than the config: `TZ` (the NAS's time zone),
`ICV_QPKG_MANAGER_URL` and `ICV_QPKG_TOKEN` (see the protocol), restart
policy `unless-stopped`, `--stop-timeout 60`, a `/tmp` tmpfs and the labels
the manager recognises it by (`icloud-vault-qnap.managed=1` and the config as
JSON in `icloud-vault-qnap.config`, so a reinstalled package can take the
container over again). The container's name is `icloud-vault`.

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
  "image": "ghcr.io/ctsite/icloud-vault@sha256:4f1c…e07a"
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

- `kind`: `install`, `apply`, `upgrade` (the service's image),
  `package_upgrade` (this package), `start`, `stop`, `restart`, `remove`.
- `status`:

  | `status` | Meaning | Final |
  | --- | --- | --- |
  | `running` | Working | no |
  | `waiting` | An upgrade the service asked for has its image and waits for the service's `proceed` | no |
  | `succeeded` | Done | yes |
  | `failed` | Did not finish; nothing changed, or what changed is described in `failure` | yes |
  | `rolled_back` | The new container did not work; the previous one runs again | yes |
  | `cancelled` | The service cancelled its upgrade before `proceed` | yes |

- `origin`: `page` (this page asked) or `service` (the Vault for iCloud
  website asked, through the protocol).
- `from`, `to`: versions for `upgrade` and `package_upgrade`, else `null`.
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
  { "reason": "health_timeout", "seconds": 120, "freeBytes": null, "exitCode": null, "previous": "1.3.2", "detail": null }
  ```

  | `reason` | Kinds | Numbers |
  | --- | --- | --- |
  | `download_failed` | install, upgrade, package_upgrade | |
  | `disk_full` | install, upgrade, package_upgrade | `freeBytes` |
  | `port_in_use` | install, apply | |
  | `folder_unwritable` | install, apply | |
  | `health_timeout` | install, apply, upgrade | `seconds` |
  | `out_of_memory` | install, apply, upgrade | `freeBytes` (memory) |
  | `exited` | install, apply, upgrade, start, restart | `exitCode` |
  | `checksum_mismatch` | package_upgrade | |
  | `signature_refused` | package_upgrade (QTS refuses packages without a valid signature unless App Center allows them) | |
  | `install_failed` | package_upgrade | |
  | `docker_error` | every kind | |
  | `unknown` | every kind | |

  `previous` is the version (upgrade) that runs again after a rollback.
  `detail` is a Msg with what the manager knows beyond the reason (Docker's
  text in `{error}`, a path), or `null`. The page words each reason itself
  and adds `detail` under it.
- `result` (with `succeeded`):

  | Kind | `result` |
  | --- | --- |
  | `install` | `{ "version": "1.3.2" }` |
  | `apply` | `{ "changed": ["port"] }` (`folders`, `port`, `user`) |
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

Steps by kind (the `label` keys; the manager may skip a step, never reorder):

| Kind | Steps (`key`: label) |
| --- | --- |
| `install` | `folders`: Prepare the folders · `download`: Download the image · `create`: Create the container · `verify`: Make sure it works |
| `apply` | `stop`: Stop the container · `create`: Create the container with the new settings · `verify`: Make sure it works · `cleanup`: Remove the old container; on failure the last becomes `rollback`: Switch back to the previous settings |
| `upgrade` (origin `page`) | `download`: Download the image · `create`: Create the new container · `verify`: Make sure it works · `cleanup`: Remove the old container; on failure the last becomes `rollback`: Switch back to {version} |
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
| `POST /service` | `{ "config": Config }` | `202 { "jobId" }` (kind `install`) |
| `PUT /service/config` | `{ "config": Config }` | `202 { "jobId" }` (kind `apply`) |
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
[Upgrade everything](#upgrade-everything)).

### `GET /service`

Installed:

```json
{
  "installed": true,
  "container": Container,
  "config": Config,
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
  "setupCode": null,
  "job": null,
  "defaults": Config,
  "previous": Config | null,
  "previousKind": "removed" | "failed" | null,
  "image": { "version": "1.3.2", "reference": "ghcr.io/ctsite/icloud-vault:1.3.2", "sizeBytes": 210000000 }
}
```

- `setupCode`: read from `<data folder>/setup-code` on the host while the
  website has no administrator yet (the file exists), else `null`. The page
  shows it with a copy button.
- `job`: the job that is running or waiting (any kind, any origin), without
  its log, or `null`. The page opens it.
- `defaults`: what the wizard starts from: `/share/Container/icloud-vault/data`,
  `…/cache`, `/share/Container/icloud-vault/icloud` (or the folders of the
  largest volume when `Container` does not exist), port 8484 (or the next free
  one) and the first user that is not `admin`.
- `previous`: the config the manager kept from the last container that went
  away, so that installing again offers the same folders and port, with
  `previousKind` saying why: `removed` (`DELETE /service`, or the container
  was removed elsewhere) or `failed` (an `install` job did not succeed). A
  failed install removes the container it created (the image and the folders
  it created stay), so the page is back at the wizard with these settings.
- `image`: the version the package installs (its default) and its download
  size.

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
  The page sends that request when it opens and `checkedAt` is `null` or more
  than 6 hours old, and when the administrator presses "Check now". It takes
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
    "folders.photos.0.host": { "level": "warning", "msg": { "key": "The run-as user can't write to this folder yet; the install gives it to that user" } }
  }
}
```

`level` is `error` (the config would be refused), `warning` or `info`. Only
fields with something to say are listed.

### `POST /check/port`

```json
{ "valid": true, "available": false, "usedBy": { "kind": "qts", "name": "QTS" }, "msg": { "key": "QTS uses this port" } }
```

- `valid` is `false` outside 1024–65535 (`msg`: `Enter a port from {min} to {max}`).
- `usedBy.kind`: `qts` (QTS's own web, file and system services), `container`
  (a container on either Docker daemon publishes it; `name`), `process`
  (another program listens on it; `name` when known). The installed
  container's own port counts as free.
- `msg` says what to do; with `available: true` it is `This port is free`.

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
4. on success removes the old container (step `cleanup`). Otherwise it removes
   the new one; puts the copy back when the new version changed the
   database's structure (its `PRAGMA user_version` is greater), keeping the
   changed file as `icloud-vault.db.failed-<to>`; gives the old container its
   name and restart policy back and starts it (step `rollback`). The job ends
   `rolled_back` with the reason.

A pull that fails ends the job `failed` with nothing changed.

### Upgrades the service asks for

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
- `This folder is not empty; Vault for iCloud adds its own files next to what is there`
- `The run-as user can't write to this folder yet; the install gives it to that user`
- `A folder with this name already exists`
- `A folder name can't contain / or start with a dot`
- `Enter a port from {min} to {max}`
- `QTS uses this port`
- `Another container uses this port ({name})`
- `Another program on the NAS uses this port ({name})`
- `Another program on the NAS uses this port`
- `This port is free`
- `Choose a NAS user`
- `This NAS user no longer exists`
- `GitHub could not be reached`
- `GitHub's rate limit was reached; checking again after {retryAt}`

### Job steps and details

- `Prepare the folders`
- `Download the image`
- `Create the container`
- `Create the new container`
- `Create the container with the new settings`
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
- `Keeps the folders, port and run-as user`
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
  serde, serde_json, libc and sha2.
- **Data.** `<Install_Path>/data/` (root only): `jobs/` (a job's file and its
  log, one JSON entry per line), `state/updates.json`, `state/previous.json`,
  `state/plan.json`, `run/` (the lock, the session cache, scratch files).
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
  `http://<gateway of system-docker's bridge network>:<QTS's HTTP port
  (System › Web Access Port)>/IcloudVault/api/service/v1`. The service
  follows no redirects and trusts no QTS certificate, so a QTS that sends
  its HTTP port to HTTPS keeps the service from reaching the manager.
- **The image an install pulls** is `ghcr.io/ctsite/icloud-vault:<default>`
  by tag, or by digest when the package was built with one
  (`ICVQ_DEFAULT_DIGEST`); upgrades always go by the digest of a release.
- **Sizes.** `image.sizeBytes` and `service.available.sizeBytes` are the
  linux/amd64 layers of the registry's manifest, asked anonymously during
  `POST /updates/check`; `0` until then.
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
  `ICVQ_TEST_*`); release builds ignore them. `ICVQ_DATA`,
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
