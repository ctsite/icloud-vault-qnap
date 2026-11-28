//! Background jobs (docs/api.md, "Job"). One job runs at a time, whatever its kind or who asked for it: the request
//! takes the lock (`flock` on `run/locks/service.lock`), writes the job file and starts a detached worker
//! (`job-run <id>`) that inherits the locked file, so the lock is never free between the answer and the worker. The
//! kernel releases it when the worker exits, however it exits, so a job file that is not final while the lock is
//! free (or held by another job) belongs to a dead worker and reads as `failed` with reason `unknown`.
//!
//! The worker alone writes the job file while it runs. The two signals a request may give it (the service's
//! `proceed` and `cancel`) are marker files next to it, created once and never overwritten.

use crate::error::ApiError;
use crate::msg::Msg;
use crate::store::Store;
use crate::util::{self, now_rfc3339, write_atomic};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Jobs are kept this long.
const KEEP_SECS: i64 = 7 * 86_400;
/// The one lock every job holds.
pub const LOCK: &str = "service";
const LOCK_FD_ENV: &str = "ICVQ_LOCK_FD";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub percent: Option<u8>,
    pub detail: Option<Msg>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub key: String,
    pub label: Msg,
    pub status: String,
    pub detail: Option<Msg>,
    pub progress: Option<Progress>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct Failure {
    pub reason: String,
    pub seconds: Option<u64>,
    pub free_bytes: Option<u64>,
    pub exit_code: Option<i64>,
    pub previous: Option<String>,
    #[serde(flatten)]
    pub about: Box<About>,
    pub detail: Option<Box<Msg>>,
}

/// What a failure is about, when it is about an address, a network or a port.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct About {
    pub address: Option<String>,
    /// The MAC address of the device that has the address.
    pub mac: Option<String>,
    pub network: Option<String>,
    pub port: Option<u16>,
    pub field: Option<String>,
    /// Who uses a port (`qts`, `container`, `program`) and its name, when it is known.
    pub by: Option<String>,
    pub name: Option<String>,
}

impl Failure {
    pub fn new(reason: &str) -> Self {
        Failure { reason: reason.into(), ..Default::default() }
    }

    pub fn about(mut self, about: About) -> Self {
        self.about = Box::new(about);
        self
    }

    pub fn with_detail(mut self, detail: Msg) -> Self {
        self.detail = Some(Box::new(detail));
        self
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanRef {
    pub id: String,
    pub step: u32,
    pub of: u32,
    pub next: Option<Value>,
}

/// A job as the page's API shows it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub status: String,
    pub origin: String,
    pub from: Option<String>,
    pub to: Option<String>,
    pub plan: Option<PlanRef>,
    /// A change of ports the website asked for: `{ "from": Ports, "to": Ports }`.
    #[serde(default)]
    pub ports: Option<Value>,
    pub steps: Vec<Step>,
    pub failure: Option<Failure>,
    pub result: Option<Value>,
    pub started_at: String,
    pub finished_at: Option<String>,
}

/// What the service's protocol shows of an upgrade it asked for, beyond the job.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Protocol {
    /// The protocol's `step`: `download`, `stop`, `start`, `verify`, `rollback`.
    pub step: Option<String>,
    pub step_started_at: Option<String>,
    pub done_bytes: u64,
    pub total_bytes: u64,
    /// When the old container stopped.
    pub stopped_at: Option<String>,
    pub restarted_at: Option<String>,
}

/// A job file: the job plus what the worker needs.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JobFile {
    #[serde(flatten)]
    pub job: Job,
    #[serde(default)]
    pub params: Value,
    #[serde(default)]
    pub protocol: Protocol,
}

pub fn is_final(status: &str) -> bool {
    !matches!(status, "running" | "waiting")
}

fn step(key: &str, label: Msg) -> Step {
    Step { key: key.into(), label, status: "pending".into(), detail: None, progress: None }
}

/// The steps of each kind of job, in order (docs/api.md, "Steps by kind"). `address`: the container gets its address
/// from the router (DHCP), which is a step of its own.
pub fn steps_of(kind: &str, origin: &str, address: bool) -> Vec<Step> {
    let address_step = || step("address", msg!("Get an address from the router"));
    let mut s = match kind {
        "install" => vec![
            step("folders", msg!("Prepare the folders")),
            step("download", msg!("Download Vault for iCloud")),
            step("create", msg!("Create the container")),
        ],
        "apply" => vec![
            step("stop", msg!("Stop the current container and keep it aside")),
            step("create", msg!("Create the container with the new settings")),
        ],
        "ports" => vec![
            step("check", msg!("Check the new ports")),
            step("stop", msg!("Stop the current container and keep it aside")),
            step("create", msg!("Create the container with the new ports")),
        ],
        "upgrade" => {
            let mut s = vec![step("download", msg!("Download Vault for iCloud"))];
            if origin == "service" {
                s.push(step("prepare", msg!("Wait for Vault for iCloud to get ready")));
            }
            s.push(step("create", msg!("Create the new container")));
            s
        }
        "package_upgrade" => vec![
            step("download", msg!("Download the package")),
            step("verify", msg!("Check the file")),
            step("install", msg!("Install")),
            step("reload", msg!("Reload this page")),
        ],
        "start" => vec![step("start", msg!("Start the container"))],
        "stop" => vec![step("stop", msg!("Stop the container"))],
        "restart" => vec![step("restart", msg!("Restart the container"))],
        "remove" => vec![step("stop", msg!("Stop the container")), step("remove", msg!("Remove the container"))],
        _ => Vec::new(),
    };
    if matches!(kind, "install" | "apply" | "ports" | "upgrade") {
        if address {
            s.push(address_step());
        }
        s.push(step("verify", msg!("Make sure it works")));
        if kind != "install" {
            s.push(step("cleanup", msg!("Remove the old container")));
        }
    }
    s
}

// ---------------------------------------------------------------------------------------------------------------
// The lock

/// An exclusive `flock` on `run/locks/<key>.lock`, released when dropped (or when the process dies).
#[derive(Debug)]
pub struct Lock {
    file: File,
}

impl Lock {
    pub fn fd(&self) -> RawFd {
        self.file.as_raw_fd()
    }

    /// Records who holds the lock (a job id, or nothing for a short operation of a request).
    pub fn set_holder(&mut self, holder: &str) {
        let _ = self.file.set_len(0);
        let _ = self.file.seek(SeekFrom::Start(0));
        let _ = self.file.write_all(holder.as_bytes());
        let _ = self.file.flush();
    }
}

fn lock_path(store: &Store) -> PathBuf {
    store.locks_dir().join(format!("{LOCK}.lock"))
}

fn open_lock(store: &Store) -> std::io::Result<File> {
    OpenOptions::new().read(true).write(true).create(true).truncate(false).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(lock_path(store))
}

fn flock(f: &File, wait: bool) -> bool {
    let op = if wait { libc::LOCK_EX } else { libc::LOCK_EX | libc::LOCK_NB };
    // SAFETY: flock on a valid descriptor owned by `f`.
    unsafe { libc::flock(f.as_raw_fd(), op) == 0 }
}

/// Takes the lock without waiting for a holder, but retries for `patience` so that a reader that is only testing the
/// lock for a moment is not mistaken for a running job.
pub fn try_lock(store: &Store, patience: Duration) -> std::io::Result<Option<Lock>> {
    let file = open_lock(store)?;
    let until = Instant::now() + patience;
    loop {
        if flock(&file, false) {
            return Ok(Some(Lock { file }));
        }
        if Instant::now() >= until {
            return Ok(None);
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// Takes the lock for a request, or answers `409 busy` with the running job.
pub fn lock_or_busy(store: &Store) -> Result<Lock, ApiError> {
    match try_lock(store, Duration::from_millis(400))? {
        Some(mut l) => {
            l.set_holder("");
            Ok(l)
        }
        None => Err(ApiError::busy(holder(store).as_deref())),
    }
}

/// The job holding the lock, if a job holds it.
pub fn holder(store: &Store) -> Option<String> {
    let mut f = open_lock(store).ok()?;
    if flock(&f, false) {
        return None; // free (dropping `f` releases it)
    }
    let mut s = String::new();
    f.read_to_string(&mut s).ok()?;
    let s = s.trim().to_string();
    (!s.is_empty()).then_some(s)
}

// ---------------------------------------------------------------------------------------------------------------
// Job files

/// A job id: the page's (`j` and digits) or the one the service chose for its upgrade.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn job_path(store: &Store, id: &str) -> PathBuf {
    store.jobs_dir().join(format!("{id}.json"))
}

fn log_path(store: &Store, id: &str) -> PathBuf {
    store.jobs_dir().join(format!("{id}.log"))
}

pub fn marker_path(store: &Store, id: &str, what: &str) -> PathBuf {
    store.jobs_dir().join(format!("{id}.{what}"))
}

pub fn load(store: &Store, id: &str) -> Option<JobFile> {
    if !valid_id(id) {
        return None;
    }
    serde_json::from_slice(&util::read_limited(&job_path(store, id), 4 << 20)?).ok()
}

pub fn save(store: &Store, jf: &JobFile) -> std::io::Result<()> {
    write_atomic(&job_path(store, &jf.job.id), &serde_json::to_vec_pretty(jf).unwrap_or_default(), 0o600)
}

/// Closes a job whose worker is gone: the running step failed, the job failed with reason `unknown`.
fn close_dead(jf: &mut JobFile) {
    jf.job.status = "failed".into();
    jf.job.failure = Some(Failure::new("unknown"));
    jf.job.finished_at = Some(now_rfc3339());
    for s in jf.job.steps.iter_mut().filter(|s| s.status == "running") {
        s.status = "failed".into();
        s.progress = None;
    }
}

/// A job file, with a job whose worker is gone marked as failed.
pub fn load_checked(store: &Store, id: &str) -> Option<JobFile> {
    let jf = load(store, id)?;
    if is_final(&jf.job.status) || holder(store).as_deref() == Some(id) {
        return Some(jf);
    }
    // The lock is free or another job has it: read again (the worker may just have finished) and close it.
    let mut jf = load(store, id)?;
    if !is_final(&jf.job.status) {
        // A package upgrade whose new manager has taken over is closed by it, not here.
        if crate::package::finish_installed(store, &mut jf) {
            return Some(jf);
        }
        close_dead(&mut jf);
        let _ = save(store, &jf);
    }
    Some(jf)
}

/// One entry of a job's log.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LogEntry {
    pub time: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub msg: Option<Msg>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
}

/// Every entry of a job's log.
pub fn read_log(store: &Store, id: &str) -> Vec<LogEntry> {
    let Some(bytes) = util::read_limited(&log_path(store, id), 16 << 20) else { return Vec::new() };
    String::from_utf8_lossy(&bytes).lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

/// `GET /jobs/{id}`: the job and its log from `offset`.
pub fn view(store: &Store, id: &str, offset: usize) -> Option<Value> {
    let jf = load_checked(store, id)?;
    let mut v = serde_json::to_value(&jf.job).ok()?;
    let log = read_log(store, id);
    let next = log.len();
    v["log"] = json!(log.into_iter().skip(offset).collect::<Vec<_>>());
    v["nextOffset"] = json!(next);
    Some(v)
}

/// The ids of the job files, newest first.
fn ids(store: &Store) -> Vec<(i64, String)> {
    let mut ids: Vec<(i64, String)> = fs::read_dir(store.jobs_dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let id = name.strip_suffix(".json")?.to_string();
            let t = e.metadata().ok()?.ctime();
            valid_id(&id).then_some((t, id))
        })
        .collect();
    ids.sort_by(|a, b| b.cmp(a));
    ids
}

/// `GET /jobs`: the jobs that run or wait, or the last 20.
pub fn list(store: &Store, active_only: bool) -> Vec<Job> {
    let mut out: Vec<Job> = Vec::new();
    for (_, id) in ids(store) {
        let Some(jf) = load_checked(store, &id) else { continue };
        if active_only && is_final(&jf.job.status) {
            continue;
        }
        out.push(jf.job);
    }
    out.sort_by(|a, b| b.started_at.cmp(&a.started_at).then_with(|| b.id.cmp(&a.id)));
    if !active_only {
        out.truncate(20);
    }
    out
}

/// The job that runs or waits now, if any.
pub fn active(store: &Store) -> Option<Job> {
    let id = holder(store)?;
    let jf = load_checked(store, &id)?;
    (!is_final(&jf.job.status)).then_some(jf.job)
}

/// Removes finished jobs older than a week, and the copies of the program old package upgrades ran from.
fn prune(store: &Store) {
    let now = util::now_secs();
    for e in fs::read_dir(store.jobs_dir()).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".json") else { continue };
        let Ok(meta) = e.metadata() else { continue };
        if now - meta.mtime() < KEEP_SECS {
            continue;
        }
        if load(store, id).is_some_and(|j| !is_final(&j.job.status)) {
            continue;
        }
        let _ = fs::remove_file(e.path());
        let _ = fs::remove_file(log_path(store, id));
        for m in ["proceed", "cancel"] {
            let _ = fs::remove_file(marker_path(store, id, m));
        }
    }
    for e in fs::read_dir(store.run_dir()).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let old = e.metadata().ok().is_some_and(|m| now - m.mtime() > 86_400);
        if name.starts_with("worker-") && old {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// A new id for a job of the page: `j` and the time in milliseconds.
pub fn new_id(store: &Store) -> String {
    let mut t = util::now_millis();
    loop {
        let id = format!("j{t}");
        if !job_path(store, &id).exists() {
            return id;
        }
        t += 1;
    }
}

/// What a new job is.
pub struct NewJob {
    pub id: String,
    pub kind: String,
    pub origin: String,
    pub from: Option<String>,
    pub to: Option<String>,
    pub plan: Option<PlanRef>,
    pub params: Value,
    /// The container gets its address from the router (the job has a step for it).
    pub address: bool,
    pub ports: Option<Value>,
}

impl NewJob {
    /// A job of the page.
    pub fn page(store: &Store, kind: &str, params: Value) -> NewJob {
        NewJob {
            id: new_id(store),
            kind: kind.into(),
            origin: "page".into(),
            from: None,
            to: None,
            plan: None,
            params,
            address: false,
            ports: None,
        }
    }
}

/// Starts a job: writes its file and starts the detached worker, which takes over `lock`. Returns the job.
pub fn launch(store: &Store, mut lock: Lock, new: NewJob) -> Result<JobFile, ApiError> {
    prune(store);
    // The holder is written before the job file, so a reader never sees the new job with someone else's lock.
    lock.set_holder(&new.id);
    let mut jf = JobFile {
        job: Job {
            id: new.id.clone(),
            steps: steps_of(&new.kind, &new.origin, new.address),
            kind: new.kind,
            status: "running".into(),
            origin: new.origin,
            from: new.from,
            to: new.to,
            plan: new.plan,
            ports: new.ports,
            failure: None,
            result: None,
            started_at: now_rfc3339(),
            finished_at: None,
        },
        params: new.params,
        protocol: Protocol::default(),
    };
    save(store, &jf)?;
    // A package upgrade replaces this program while its worker runs: the worker runs from a copy.
    let from_copy = jf.job.kind == "package_upgrade";
    if let Err(e) = spawn_worker(store, &lock, &jf.job.id, from_copy) {
        close_dead(&mut jf);
        let _ = save(store, &jf);
        return Err(ApiError::internal(&format!("the background task could not be started: {e}")));
    }
    Ok(jf)
}

/// The environment a worker gets: the data folder, and the switches the caller had.
fn worker_env(store: &Store, cmd: &mut Command) {
    cmd.env_clear().env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin").env("ICVQ_DATA", &store.root);
    for (k, v) in std::env::vars_os() {
        if k.to_string_lossy().starts_with("ICVQ_") && k != LOCK_FD_ENV {
            cmd.env(k, v);
        }
    }
}

/// Re-executes this program as `job-run <id>` in its own session, with standard input from /dev/null, output to
/// `run/worker.log`, a clean environment and no descriptor of ours except the lock.
fn spawn_worker(store: &Store, lock: &Lock, id: &str, from_copy: bool) -> std::io::Result<()> {
    let mut exe = std::env::current_exe()?;
    if from_copy {
        let copy = store.run_dir().join(format!("worker-{id}"));
        let _ = fs::remove_file(&copy);
        let mut out = OpenOptions::new().write(true).create_new(true).mode(0o700).open(&copy)?;
        std::io::copy(&mut File::open(&exe)?, &mut out)?;
        out.sync_all()?;
        exe = copy;
    }
    let out = OpenOptions::new().create(true).append(true).mode(0o600).open(store.run_dir().join("worker.log"))?;
    let err = out.try_clone()?;
    let lock_fd = lock.fd();
    let mut cmd = Command::new(exe);
    cmd.arg("job-run").arg(id);
    worker_env(store, &mut cmd);
    cmd.env(LOCK_FD_ENV, lock_fd.to_string());
    cmd.stdin(Stdio::null()).stdout(out).stderr(err);
    // SAFETY: only async-signal-safe calls (setsid, fcntl, sysconf) between fork and exec.
    unsafe {
        cmd.pre_exec(move || {
            libc::setsid();
            let max = match libc::sysconf(libc::_SC_OPEN_MAX) {
                n if n > 0 => n.min(65_536) as RawFd,
                _ => 4096,
            };
            for fd in 3..max {
                if fd != lock_fd {
                    libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
                }
            }
            if libc::fcntl(lock_fd, libc::F_SETFD, 0) == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    // The child is not waited for: it outlives this process and is adopted by init.
    cmd.spawn().map(drop)
}

/// Starts this program detached with `args` (no lock handed over), for work that must outlive the caller.
pub fn spawn_detached(store: &Store, args: &[&str]) -> std::io::Result<()> {
    let exe = std::env::current_exe()?;
    let out = OpenOptions::new().create(true).append(true).mode(0o600).open(store.run_dir().join("worker.log"))?;
    let err = out.try_clone()?;
    let mut cmd = Command::new(exe);
    cmd.args(args);
    worker_env(store, &mut cmd);
    cmd.stdin(Stdio::null()).stdout(out).stderr(err);
    // SAFETY: only async-signal-safe calls between fork and exec.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            let max = match libc::sysconf(libc::_SC_OPEN_MAX) {
                n if n > 0 => n.min(65_536) as RawFd,
                _ => 4096,
            };
            for fd in 3..max {
                libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
            }
            Ok(())
        });
    }
    cmd.spawn().map(drop)
}

/// The worker's lock: the descriptor inherited from the request, checked to be that lock file; or, when the worker
/// was started by hand, the lock taken now.
pub fn worker_lock(store: &Store) -> Option<Lock> {
    if let Some(fd) = std::env::var(LOCK_FD_ENV).ok().and_then(|v| v.parse::<RawFd>().ok()) {
        // SAFETY: the descriptor was passed to us for this purpose; it is checked before use and owned from here on.
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(fd, &mut st) } == 0 {
            let meta = fs::metadata(lock_path(store)).ok()?;
            if st.st_dev as u64 == meta.dev() && st.st_ino as u64 == meta.ino() {
                let file = unsafe { <File as std::os::fd::FromRawFd>::from_raw_fd(fd) };
                if flock(&file, false) {
                    return Some(Lock { file });
                }
            }
        }
        return None;
    }
    try_lock(store, Duration::ZERO).ok().flatten()
}

/// Waits up to `limit` for the lock (another worker finishing).
pub fn wait_lock(store: &Store, limit: Duration) -> Option<Lock> {
    let until = Instant::now() + limit;
    loop {
        match try_lock(store, Duration::ZERO) {
            Ok(Some(l)) => return Some(l),
            // The data folder is gone (the package was removed): nothing to wait for.
            Err(_) => return None,
            Ok(None) => {}
        }
        if Instant::now() >= until {
            return None;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Worker side

/// The worker's handle on its job: updates the job file and appends to the log.
pub struct Ctx<'a> {
    pub store: &'a Store,
    pub file: JobFile,
    log: Option<File>,
    last_save: Instant,
}

impl<'a> Ctx<'a> {
    pub fn new(store: &'a Store, file: JobFile) -> Self {
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(log_path(store, &file.job.id))
            .ok();
        Ctx { store, file, log, last_save: Instant::now() }
    }

    pub fn save(&mut self) {
        let _ = save(self.store, &self.file);
        self.last_save = Instant::now();
    }

    fn append(&mut self, entry: &LogEntry) {
        if let Some(f) = self.log.as_mut() {
            let _ = writeln!(f, "{}", serde_json::to_string(entry).unwrap_or_default());
        }
    }

    pub fn log(&mut self, msg: Msg) {
        self.append(&LogEntry { time: now_rfc3339(), msg: Some(msg), raw: None });
    }

    /// Text that is not translated (a container's own output, a program's error), one entry per line.
    pub fn raw(&mut self, text: &str) {
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            self.append(&LogEntry { time: now_rfc3339(), msg: None, raw: Some(line.to_string()) });
        }
    }

    fn step_mut(&mut self, key: &str) -> Option<&mut Step> {
        self.file.job.steps.iter_mut().find(|s| s.key == key)
    }

    /// Sets a step's status; a step that starts loses its progress, one that ends keeps its detail.
    pub fn step(&mut self, key: &str, status: &str) {
        if let Some(s) = self.step_mut(key) {
            s.status = status.into();
            s.progress = None;
        }
        if status == "running" {
            self.file.protocol.step_started_at = Some(now_rfc3339());
        }
        self.save();
    }

    pub fn detail(&mut self, key: &str, detail: Option<Msg>) {
        if let Some(s) = self.step_mut(key) {
            s.detail = detail;
        }
        self.save();
    }

    /// The protocol's step, for the service's view of its upgrade.
    pub fn protocol_step(&mut self, step: &str) {
        self.file.protocol.step = Some(step.into());
        self.file.protocol.step_started_at = Some(now_rfc3339());
        self.save();
    }

    /// Progress of the running step; written at most a few times a second unless `force`.
    pub fn progress(&mut self, key: &str, percent: Option<u8>, detail: Option<Msg>, force: bool) {
        if let Some(s) = self.step_mut(key) {
            s.progress = Some(Progress { percent, detail });
        }
        if force || self.last_save.elapsed() >= Duration::from_millis(400) {
            self.save();
        }
    }

    /// Replaces the steps from `key` on (those that will not run) with one step, as a rollback does.
    pub fn replace_rest(&mut self, from_key: &str, with: Step) {
        if let Some(i) = self.file.job.steps.iter().position(|s| s.key == from_key) {
            self.file.job.steps.truncate(i);
        }
        self.file.job.steps.push(with);
        self.save();
    }

    pub fn set_status(&mut self, status: &str) {
        self.file.job.status = status.into();
        self.save();
    }

    /// Ends the job: running steps end as `done` or `failed`, pending ones stay pending (they never ran).
    pub fn finish(&mut self, status: &str, result: Option<Value>, failure: Option<Failure>) {
        for s in self.file.job.steps.iter_mut() {
            if s.status == "running" {
                s.status = if status == "succeeded" { "done".into() } else { "failed".into() };
            }
            s.progress = None;
        }
        if status == "succeeded"
            && let Some(p) = self.file.job.plan.as_mut()
        {
            p.next = None;
        }
        self.file.job.status = status.into();
        self.file.job.result = result;
        self.file.job.failure = failure;
        self.file.job.finished_at = Some(now_rfc3339());
        self.save();
    }

    /// Whether the request side has left the marker `what` (`proceed`, `cancel`).
    pub fn marked(&self, what: &str) -> bool {
        marker_path(self.store, &self.file.job.id, what).exists()
    }
}

/// Leaves a marker for a job's worker; `false` when it was there already.
pub fn mark(store: &Store, id: &str, what: &str) -> std::io::Result<bool> {
    match OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(marker_path(store, id, what)) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::tests::temp_store;

    fn job(id: &str, kind: &str) -> JobFile {
        JobFile {
            job: Job {
                id: id.into(),
                kind: kind.into(),
                status: "running".into(),
                origin: "page".into(),
                from: None,
                to: None,
                plan: None,
                ports: None,
                steps: steps_of(kind, "page", false),
                failure: None,
                result: None,
                started_at: now_rfc3339(),
                finished_at: None,
            },
            params: Value::Null,
            protocol: Protocol::default(),
        }
    }

    #[test]
    fn ids_and_steps() {
        assert!(valid_id("j1764000000000"));
        assert!(valid_id("u1764000000000"));
        assert!(!valid_id("../../etc/passwd"));
        assert!(!valid_id(""));
        let keys = |kind: &str, origin: &str, a: bool| steps_of(kind, origin, a).iter().map(|s| s.key.clone()).collect::<Vec<_>>();
        assert_eq!(keys("upgrade", "page", false), ["download", "create", "verify", "cleanup"]);
        assert_eq!(keys("upgrade", "service", false), ["download", "prepare", "create", "verify", "cleanup"]);
        assert_eq!(keys("install", "page", false), ["folders", "download", "create", "verify"]);
        assert_eq!(keys("install", "page", true), ["folders", "download", "create", "address", "verify"]);
        assert_eq!(keys("apply", "page", true), ["stop", "create", "address", "verify", "cleanup"]);
        assert_eq!(keys("ports", "service", false), ["check", "stop", "create", "verify", "cleanup"]);
        assert_eq!(keys("package_upgrade", "page", false), ["download", "verify", "install", "reload"]);
    }

    #[test]
    fn the_lock_is_exclusive_and_names_its_holder() {
        let s = temp_store("lock");
        let mut a = try_lock(&s, Duration::ZERO).unwrap().unwrap();
        a.set_holder("j1");
        assert!(try_lock(&s, Duration::from_millis(60)).unwrap().is_none());
        assert_eq!(holder(&s).as_deref(), Some("j1"));
        assert_eq!(lock_or_busy(&s).unwrap_err().code, "busy");
        drop(a);
        assert_eq!(holder(&s), None);
        assert!(try_lock(&s, Duration::ZERO).unwrap().is_some());
        let _ = fs::remove_dir_all(&s.root);
    }

    #[test]
    fn a_job_without_its_worker_is_failed() {
        let s = temp_store("dead");
        save(&s, &job("j1", "apply")).unwrap();
        let mut l = try_lock(&s, Duration::ZERO).unwrap().unwrap();
        l.set_holder("j1");
        assert_eq!(load_checked(&s, "j1").unwrap().job.status, "running");
        assert_eq!(list(&s, true).len(), 1);
        assert_eq!(active(&s).unwrap().id, "j1");
        l.set_holder("j2");
        let jf = load_checked(&s, "j1").unwrap();
        assert_eq!(jf.job.status, "failed");
        assert_eq!(jf.job.failure.unwrap().reason, "unknown");
        drop(l);
        assert!(list(&s, true).is_empty());
        assert_eq!(list(&s, false).len(), 1);
        let _ = fs::remove_dir_all(&s.root);
    }

    #[test]
    fn logs_are_read_by_entry() {
        let s = temp_store("log");
        save(&s, &job("j1", "stop")).unwrap();
        let mut c = Ctx::new(&s, job("j1", "stop"));
        c.log(msg!("Stopped the container"));
        c.raw("ERROR one\n\nERROR two");
        let v = view(&s, "j1", 0).unwrap();
        assert_eq!(v["nextOffset"], 3);
        assert_eq!(v["log"][0]["msg"]["key"], "Stopped the container");
        assert_eq!(v["log"][2]["raw"], "ERROR two");
        assert!(v["log"][0].get("raw").is_none());
        let v = view(&s, "j1", 2).unwrap();
        assert_eq!(v["log"].as_array().unwrap().len(), 1);
        let _ = fs::remove_dir_all(&s.root);
    }

    #[test]
    fn finishing_closes_the_steps() {
        let s = temp_store("finish");
        let mut c = Ctx::new(&s, job("j1", "apply"));
        c.step("stop", "done");
        c.step("create", "running");
        c.progress("create", Some(10), None, true);
        c.finish("failed", None, Some(Failure::new("docker_error")));
        let st: Vec<&str> = c.file.job.steps.iter().map(|s| s.status.as_str()).collect();
        assert_eq!(st, ["done", "failed", "pending", "pending"]);
        assert!(c.file.job.steps.iter().all(|s| s.progress.is_none()));
        assert!(c.file.job.finished_at.is_some());
        let _ = fs::remove_dir_all(&s.root);
    }

    #[test]
    fn markers_are_made_once() {
        let s = temp_store("mark");
        assert!(mark(&s, "u1", "proceed").unwrap());
        assert!(!mark(&s, "u1", "proceed").unwrap());
        let _ = fs::remove_dir_all(&s.root);
    }
}
