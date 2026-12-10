use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Path, Query, Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};

use serde::Deserialize;

use crate::api::{CloseLinks, ClosedLinks, MachineSpec, OpenLinks};
use crate::capability;
use crate::server::{Rejected, Server};

// UNIT_BOUNDARY_DESCRIPTION: the machine API as the controller's Go client reaches it: the routes, the bearer token, the status codes and the plain-text error bodies that client.go expects. Every handler hands its work to a blocking thread, because each one asks the runtime or the guest something that can take seconds.

pub fn router(server: Arc<Server>, token: Arc<Token>) -> Router {
    let machines = Router::new()
        .route("/release", get(release).post(name_release))
        .route("/machines", get(list))
        .route("/usage", get(usage))
        .route("/links", get(links))
        .route("/links/close", post(close_links))
        .route("/image-cache", get(image_cache))
        .route("/pressure", get(pressure))
        .route("/machines/{id}", get(status).put(ensure).delete(remove))
        .route_layer(middleware::from_fn_with_state(token, authorized))
        .with_state(server);
    Router::new()
        .route("/healthz", get(|| async { StatusCode::OK }))
        .merge(machines)
}

// UNIT_BOUNDARY_DESCRIPTION: the scrape endpoint, served on its own port and without the machine API's token. The token is what lets a caller create and delete machines, and a scraper that held it could do both; what this serves names no machine, image or owner, so the NetworkPolicy that admits only the platform's collector to its port is the whole of its gate.
pub fn metrics_router(server: Arc<Server>) -> Router {
    Router::new().route(
        "/metrics",
        get(move || {
            let server = server.clone();
            async move {
                match tokio::task::spawn_blocking(move || server.metrics_text()).await {
                    Ok(text) => (
                        StatusCode::OK,
                        [("content-type", "text/plain; version=0.0.4; charset=utf-8")],
                        text,
                    )
                        .into_response(),
                    Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
                }
            }
        }),
    )
}

// UNIT_BOUNDARY_DESCRIPTION: the error body the controller's client expects: the message and a newline as text/plain. The client puts this text, trimmed, into its error.
fn plain(status: StatusCode, message: &str) -> Response {
    (
        status,
        [("content-type", "text/plain; charset=utf-8")],
        format!("{message}\n"),
    )
        .into_response()
}

fn rejected(rejected: Rejected) -> Response {
    plain(
        StatusCode::from_u16(rejected.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        &rejected.message,
    )
}

// UNIT_BOUNDARY_DESCRIPTION: how often the token file is read again. The kubelet rewrites a projected Secret in place within about a minute of a change, so a token the controller replaced is honoured without restarting the pod, and every machine with it.
pub const TOKEN_RELOAD: Duration = Duration::from_secs(10);

// UNIT_BOUNDARY_DESCRIPTION: the machine API's bearer token, as the runner's credentials volume holds it now. The file is read at start, where a missing or empty token is fatal, and again every TOKEN_RELOAD; a read that fails or finds the file empty keeps the token already held, because the kubelet swaps a projected volume's files through a symlink and a read can land between two of its steps.
pub struct Token {
    path: Option<PathBuf>,
    current: RwLock<Arc<str>>,
}

impl Token {
    pub fn fixed(token: &str) -> Arc<Self> {
        Arc::new(Self {
            path: None,
            current: RwLock::new(Arc::from(token)),
        })
    }

    pub fn from_file(path: PathBuf) -> anyhow::Result<Arc<Self>> {
        let token = read_token(&path)?;
        Ok(Arc::new(Self {
            path: Some(path),
            current: RwLock::new(Arc::from(token)),
        }))
    }

    pub fn reload(&self) {
        let Some(path) = &self.path else {
            return;
        };
        match read_token(path) {
            Ok(token) => {
                let mut current = self.current.write().unwrap_or_else(|e| e.into_inner());
                if *current.as_ref() != token {
                    *current = Arc::from(token);
                    tracing::info!(path = %path.display(), "the machine API token changed, the new one is in use");
                }
            }
            Err(e) => {
                tracing::warn!(path = %path.display(), error = %e, "the token file could not be read again, the token held is kept")
            }
        }
    }

    pub fn keep_fresh(self: Arc<Self>) {
        crate::every(TOKEN_RELOAD, None, move || self.reload());
    }

    fn matches(&self, got: &[u8]) -> bool {
        let current = self
            .current
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        constant_time_eq(got, current.as_bytes())
    }

    fn usage_ok(&self, got: &str) -> bool {
        let current = self
            .current
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        capability::verify_usage(current.as_bytes(), got)
    }

    fn links_ok(&self, got: &str) -> bool {
        let current = self
            .current
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        capability::verify_links(current.as_bytes(), got)
    }

    // UNIT_BOUNDARY_DESCRIPTION: the key link tickets are checked under, derived from the token held now, so a ticket signed under a token the controller has replaced opens nothing.
    pub fn ticket_key(&self) -> [u8; 32] {
        let current = self
            .current
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        capability::ticket_key(current.as_bytes())
    }
}

fn read_token(path: &std::path::Path) -> anyhow::Result<String> {
    let token = std::fs::read_to_string(path)
        .map_err(|e| anyhow::anyhow!("reading {}: {e}", path.display()))?;
    let token = token.trim();
    anyhow::ensure!(
        !token.is_empty(),
        "the token file {} is empty",
        path.display()
    );
    Ok(token.to_string())
}

// UNIT_BOUNDARY_DESCRIPTION: the controller is the runner's only caller with its token, and a request without it gets nothing, not even a status. The api-server is the exception, and holds two capabilities in place of the token, each let in to its own routes alone: the usage capability to `GET /usage`, and the links capability to `GET /links` and `POST /links/close`. Neither creates, changes or deletes a machine. Every comparison takes the same time however much of the bearer matches.
async fn authorized(State(token): State<Arc<Token>>, request: Request, next: Next) -> Response {
    let got = request
        .headers()
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let got = got.strip_prefix("Bearer ").unwrap_or(got).to_string();
    if token.matches(got.as_bytes()) {
        return next.run(request).await;
    }
    let capability_opens = match (request.method().as_str(), request.uri().path()) {
        ("GET", "/usage") => token.usage_ok(&got),
        ("GET", "/links") | ("POST", "/links/close") => token.links_ok(&got),
        _ => false,
    };
    if capability_opens {
        return next.run(request).await;
    }
    plain(StatusCode::UNAUTHORIZED, "unauthorized")
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

async fn blocking(work: impl FnOnce() -> Response + Send + 'static) -> Response {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|e| plain(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))
}

// UNIT_BOUNDARY_DESCRIPTION: the release the pod's loader runs, as it last wrote it into the loader directory the controller names. A runner with no loader, or one whose loader has not written yet, answers an empty status.
async fn release() -> Response {
    let status = std::env::var_os(crate::release::LOADER_DIR_ENV)
        .map(|dir| crate::release::read_status(&crate::release::status_file(dir.as_ref())))
        .unwrap_or_default();
    Json(status).into_response()
}

// UNIT_BOUNDARY_DESCRIPTION: the controller names the release the pod's loader should run, and the digests of its release manifest. The runner writes both into the loader directory, which the loader reads every second, so a hand-off starts seconds after the call. A runner with no loader has nothing to hand its machines to, and says so. The name is an image reference the loader only hashes into a directory name, so it is checked for size and printable characters alone; a digest is a hex sha256 under its algorithm's name, which is all the loader compares. The digests are written first, so the loader reads no name without them, and a call naming none leaves an empty file, so a digest never outlives the release it came with.
async fn name_release(body: Bytes) -> Response {
    let Some(dir) = std::env::var_os(crate::release::LOADER_DIR_ENV).filter(|d| !d.is_empty())
    else {
        return plain(
            StatusCode::CONFLICT,
            "this runner has no loader to hand its machines to another release",
        );
    };
    let named: crate::api::RunnerReleaseName = match serde_json::from_slice(&body) {
        Ok(named) => named,
        Err(e) => return plain(StatusCode::BAD_REQUEST, &e.to_string()),
    };
    if named.release.is_empty()
        || named.release.len() > 512
        || !named.release.chars().all(|c| c.is_ascii_graphic())
    {
        return plain(StatusCode::BAD_REQUEST, "invalid release reference");
    }
    if named.digests.len() > 16
        || named.digests.iter().any(|digest| {
            let hex = digest.strip_prefix("sha256:").unwrap_or(digest);
            hex.len() != 64 || !hex.chars().all(|c| c.is_ascii_hexdigit())
        })
    {
        return plain(StatusCode::BAD_REQUEST, "invalid release digest");
    }
    if named.digests.is_empty() {
        tracing::info!(
            release = %named.release,
            "the controller named no digest, so the release is not checked against one"
        );
    }
    blocking(move || {
        let dir = std::path::Path::new(&dir);
        let outcome = crate::files::write(
            &crate::release::target_digest_file(dir),
            named.digests.join("\n").as_bytes(),
            0o644,
        )
        .and_then(|()| {
            crate::files::write(
                &crate::release::target_file(dir),
                named.release.as_bytes(),
                0o644,
            )
        });
        match outcome {
            Ok(()) => StatusCode::NO_CONTENT.into_response(),
            Err(e) => plain(StatusCode::INTERNAL_SERVER_ERROR, &format!("{e:#}")),
        }
    })
    .await
}

async fn usage(State(server): State<Arc<Server>>) -> Response {
    blocking(move || match server.usage() {
        Ok(usage) => Json(usage).into_response(),
        Err(e) => plain(StatusCode::INTERNAL_SERVER_ERROR, &format!("{e:#}")),
    })
    .await
}

// UNIT_BOUNDARY_DESCRIPTION: the links open between this runner's machines, for the api-server to decide each again.
async fn links(State(server): State<Arc<Server>>) -> Response {
    Json(OpenLinks {
        links: server.open_links(),
    })
    .into_response()
}

// UNIT_BOUNDARY_DESCRIPTION: closes the named links, for the api-server once its decision no longer allows them, and says how many were still open. Closing only ever takes access away, so an id that names no link is not an error.
async fn close_links(State(server): State<Arc<Server>>, body: Bytes) -> Response {
    let close: CloseLinks = match serde_json::from_slice(&body) {
        Ok(close) => close,
        Err(e) => return plain(StatusCode::BAD_REQUEST, &e.to_string()),
    };
    Json(ClosedLinks {
        closed: server.close_links(&close.ids),
    })
    .into_response()
}

async fn list(State(server): State<Arc<Server>>) -> Response {
    blocking(move || match server.list() {
        Ok(ids) => Json(ids).into_response(),
        Err(e) => plain(StatusCode::INTERNAL_SERVER_ERROR, &format!("{e:#}")),
    })
    .await
}

// UNIT_BOUNDARY_DESCRIPTION: one connect to the node image cache service, answered at once: the controller asks before it holds this runner's changed pod back for a busy agent of the owner's.
async fn image_cache(State(server): State<Arc<Server>>) -> Response {
    blocking(move || Json(server.image_cache()).into_response()).await
}

// UNIT_BOUNDARY_DESCRIPTION: a status read that names `wait`, in seconds, and the `since` version the caller last saw waits until the machine's status version differs from it, or until the wait ends. Without `wait` it answers at once.
#[derive(Default, Deserialize)]
#[serde(default)]
struct StatusWait {
    wait: u64,
    since: u64,
}

// UNIT_BOUNDARY_DESCRIPTION: what the two long-poll reads share: `wait` and `since` are read once, and a read without `wait` answers at once rather than waiting. `read` gets the `since` version and the wait, which is None when the caller asked for no wait.
async fn long_poll(
    query: Result<Query<StatusWait>, QueryRejection>,
    read: impl FnOnce(u64, Option<Duration>) -> Response + Send + 'static,
) -> Response {
    let Ok(Query(asked)) = query else {
        return plain(StatusCode::BAD_REQUEST, "invalid wait or since");
    };
    let wait = (asked.wait != 0).then(|| Duration::from_secs(asked.wait));
    blocking(move || read(asked.since, wait)).await
}

async fn status(
    State(server): State<Arc<Server>>,
    Path(id): Path<String>,
    query: Result<Query<StatusWait>, QueryRejection>,
) -> Response {
    long_poll(query, move |since, wait| {
        let read = match wait {
            None => server.get(&id),
            Some(wait) => server.wait(&id, since, wait),
        };
        match read {
            Ok(status) => Json(status).into_response(),
            Err(e) => rejected(e),
        }
    })
    .await
}

// UNIT_BOUNDARY_DESCRIPTION: the runner's memory pressure, read with `wait` and `since` as a machine's status is, against the pressure version.
async fn pressure(
    State(server): State<Arc<Server>>,
    query: Result<Query<StatusWait>, QueryRejection>,
) -> Response {
    long_poll(query, move |since, wait| {
        let read = match wait {
            None => server.pressure(),
            Some(wait) => server.wait_pressure(since, wait),
        };
        Json(read).into_response()
    })
    .await
}
async fn ensure(
    State(server): State<Arc<Server>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    if !crate::state::is_machine_id(&id) {
        return plain(StatusCode::BAD_REQUEST, "invalid machine id");
    }
    let spec: MachineSpec = match serde_json::from_slice(&body) {
        Ok(spec) => spec,
        Err(e) => return plain(StatusCode::BAD_REQUEST, &e.to_string()),
    };
    blocking(move || match server.put(&id, spec) {
        Ok(status) => Json(status).into_response(),
        Err(e) => rejected(e),
    })
    .await
}

async fn remove(State(server): State<Arc<Server>>, Path(id): Path<String>) -> Response {
    blocking(move || match server.delete(&id) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => rejected(e),
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{MachineStatus, State, STATE_CREATING};
    use crate::runtime::{ImageTree, Machine, Runtime, Update};
    use crate::server::Config;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    // UNIT_BOUNDARY_DESCRIPTION: a runtime that reports every machine in one state the test sets, for tests about what may be done to a machine in a given state.
    struct Parked(std::sync::Mutex<State>);

    impl Runtime for Parked {
        fn state(&self, _: &str) -> anyhow::Result<State> {
            Ok(*crate::locked(&self.0))
        }
        fn create(&self, _: &str, _: &Machine<'_>) -> anyhow::Result<()> {
            Ok(())
        }
        fn update(&self, _: &str, _: &Update<'_>) -> anyhow::Result<()> {
            Ok(())
        }
        fn start(
            &self,
            _: &str,
            _: i32,
            _: i32,
            _: Option<&str>,
            _: Option<&std::path::Path>,
        ) -> anyhow::Result<()> {
            Ok(())
        }
        fn stop(&self, _: &str) -> anyhow::Result<()> {
            Ok(())
        }
        fn delete(&self, _: &str) -> anyhow::Result<()> {
            Ok(())
        }
        fn image_tree(&self, _: &str) -> anyhow::Result<Option<ImageTree>> {
            Ok(None)
        }
    }

    struct Api {
        router: Router,
        dir: crate::testdir::TempDir,
    }

    impl Api {
        fn state_dir(&self) -> std::path::PathBuf {
            self.dir.path().join("machines")
        }

        // UNIT_BOUNDARY_DESCRIPTION: leaves a machine on disk as a create would, with its share and its stored spec, without fetching an image.
        fn created(&self, id: &str, storage_gib: i32) -> std::path::PathBuf {
            let share = self.state_dir().join(id).join(crate::share::SHARE_DIR);
            std::fs::create_dir_all(&share).unwrap();
            crate::state::write_spec(
                &self.state_dir(),
                id,
                &MachineSpec {
                    image: "quay.io/x/vm:1".into(),
                    storage_gib,
                    ..Default::default()
                },
            )
            .unwrap();
            share
        }
    }

    fn api(name: &str) -> Api {
        api_on(name, Arc::new(Parked(State::Absent.into())))
    }

    fn api_on(name: &str, runtime: Arc<dyn Runtime>) -> Api {
        let dir = crate::testdir::TempDir::new(&format!("http-{name}"));
        let server = Server::start(
            Config {
                state_dir: dir.path().join("machines"),
                image_dir: dir.path().join("images"),
                images: None,
                image_budget: 0,
                init: None,
                runc: None,
                ports: 31000..=31099,
                memory_mib: 1 << 20,
                reserve_mib: 0,
                headroom_mib: 0,
                boot_mib: 0,
                listen: Some(Arc::new(|_| std::net::TcpListener::bind("127.0.0.1:0"))),
                runtime: None,
                cgroup_dir: None,
                measure_storage: Arc::new(|| None),
                ticket_key: Arc::new(|| crate::capability::ticket_key(b"test")),
            },
            runtime,
        )
        .unwrap();
        Api {
            router: router(server, Token::fixed("secret")),
            dir,
        }
    }

    async fn call(
        api: &Api,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: &str,
    ) -> (StatusCode, String) {
        send(api, method, path, token, body.as_bytes().to_vec()).await
    }

    async fn send(
        api: &Api,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Vec<u8>,
    ) -> (StatusCode, String) {
        let mut request = Request::builder().method(method).uri(path);
        if let Some(token) = token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        let response = api
            .router
            .clone()
            .oneshot(request.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, String::from_utf8_lossy(&bytes).into_owned())
    }

    const SPEC: &str = r#"{"image":"quay.io/x/vm:1","cpus":1,"memoryMiB":512,"storageGiB":1,"allowCidrs":["10.0.0.1/32"],"running":false}"#;

    // TEST_SCENARIO: the controller is the only caller. A request with no token or the wrong one gets 401 and nothing else, on every route but the pod's own health probe, which kubelet calls with no credentials.
    #[tokio::test(flavor = "multi_thread")]
    async fn only_the_controllers_token_is_answered() {
        let api = api("auth");
        assert_eq!(
            call(&api, "GET", "/healthz", None, "").await.0,
            StatusCode::OK
        );
        for (method, path) in [
            ("GET", "/release"),
            ("POST", "/release"),
            ("GET", "/machines"),
            ("GET", "/machines/m1"),
            ("PUT", "/machines/m1"),
            ("DELETE", "/machines/m1"),
        ] {
            assert_eq!(
                call(&api, method, path, None, SPEC).await,
                (StatusCode::UNAUTHORIZED, "unauthorized\n".to_string()),
                "{method} {path}"
            );
            assert_eq!(
                call(&api, method, path, Some("wrong"), SPEC).await.0,
                StatusCode::UNAUTHORIZED,
                "{method} {path}"
            );
        }
    }

    // TEST_SCENARIO: the controller reads which release the pod runs from the runner, which serves what the loader last wrote, and an empty status from a pod with no loader rather than an error. It names a release over the same API: the runner writes it, and the digests that came with it, where the loader reads them, refuses a name or a digest that is not one, and a runner with no loader refuses the call rather than dropping it. One test, because the loader directory is the process's environment.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_release_the_loader_wrote_is_served_and_a_named_one_reaches_it() {
        let api = api("release");
        let (code, body) = call(&api, "GET", "/release", Some("secret"), "").await;
        assert_eq!((code, body.as_str()), (StatusCode::OK, r#"{"running":""}"#));
        let (one, two) = (
            "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
            "d1d2d3d4d5d6d7d8d9da0bba1b2b3b4b5b6b7b8b9b0bbb1b2b3b4b5b6b7bab1b",
        );
        let digests = format!(
            r#"{{"release":"quay.io/x/vm-runner@sha256:2","digests":["sha256:{one}","{two}"]}}"#
        );
        assert_eq!(
            call(&api, "POST", "/release", Some("secret"), &digests)
                .await
                .0,
            StatusCode::CONFLICT
        );
        let status = crate::api::RunnerRelease {
            running: "runner:1".into(),
            ..Default::default()
        };
        crate::release::write_status(&crate::release::status_file(api.dir.path()), &status)
            .unwrap();
        std::env::set_var(crate::release::LOADER_DIR_ENV, api.dir.path());
        let (code, body) = call(&api, "GET", "/release", Some("secret"), "").await;
        let named = call(&api, "POST", "/release", Some("secret"), &digests)
            .await
            .0;
        let written = (
            crate::release::read_target(&crate::release::target_file(api.dir.path())),
            crate::release::read_target(&crate::release::target_digest_file(api.dir.path())),
        );
        let without = r#"{"release":"quay.io/x/vm-runner@sha256:9"}"#;
        let named_without = call(&api, "POST", "/release", Some("secret"), without)
            .await
            .0;
        let mut refused = vec![];
        for body in [
            r#"{"release":""}"#,
            r#"{"release":"a\nb"}"#,
            r#"{"release":"runner:2","digests":["not a digest"]}"#,
            r#"{"release":"runner:2","digests":["sha256:nothex"]}"#,
            "not json",
        ] {
            refused.push(call(&api, "POST", "/release", Some("secret"), body).await.0);
        }
        std::env::remove_var(crate::release::LOADER_DIR_ENV);
        assert_eq!(named, StatusCode::NO_CONTENT);
        assert_eq!(
            written,
            (
                "quay.io/x/vm-runner@sha256:2".to_string(),
                format!("sha256:{one}\n{two}")
            )
        );
        assert_eq!(named_without, StatusCode::NO_CONTENT);
        assert_eq!(
            crate::release::read_target(&crate::release::target_digest_file(api.dir.path())),
            "",
            "a call naming no digest leaves none from the one before"
        );
        assert_eq!(refused, [StatusCode::BAD_REQUEST; 5]);
        assert_eq!(
            (code, body.as_str()),
            (StatusCode::OK, r#"{"running":"runner:1"}"#)
        );
    }

    // TEST_SCENARIO: a machine id becomes a directory name, so one that could leave the state directory is refused with 400 before anything reads the disk, with the wording the controller has always surfaced for it.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_machine_id_that_could_escape_is_refused() {
        let api = api("guard");
        for method in ["GET", "PUT", "DELETE"] {
            assert_eq!(
                call(&api, method, "/machines/..", Some("secret"), SPEC).await,
                (StatusCode::BAD_REQUEST, "invalid machine id\n".to_string()),
                "{method}"
            );
        }
    }

    // TEST_SCENARIO: a body that is not a spec, or a running spec missing what a machine needs, is the caller's mistake and gets 400 with the reason, not a 500 or a machine created from zeroes.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_malformed_or_incomplete_spec_is_the_callers_mistake() {
        let api = api("body");
        assert_eq!(
            call(&api, "PUT", "/machines/m1", Some("secret"), "not json")
                .await
                .0,
            StatusCode::BAD_REQUEST
        );
        let (status, body) = call(
            &api,
            "PUT",
            "/machines/m1",
            Some("secret"),
            r#"{"image":"quay.io/x/vm:1","running":true}"#,
        )
        .await;
        assert_eq!(
            (status, body),
            (
                StatusCode::BAD_REQUEST,
                format!("{}\n", crate::plan::REQUIRED)
            )
        );
    }

    // TEST_SCENARIO: the round trip the controller makes: a PUT answers with the machine's status as JSON the Go client decodes, a GET reads it back, the list names the machine, and a DELETE answers 204 with no body.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_controllers_round_trip_is_answered_in_its_shapes() {
        let api = api("round-trip");
        let running = SPEC.replace(r#""running":false"#, r#""running":true"#);
        let (status, body) = call(&api, "PUT", "/machines/m1", Some("secret"), &running).await;
        assert_eq!(status, StatusCode::OK);
        let answer: MachineStatus = serde_json::from_str(&body).unwrap();
        assert_eq!(answer.state, STATE_CREATING);

        let (status, body) = call(&api, "GET", "/machines/m1", Some("secret"), "").await;
        assert_eq!(status, StatusCode::OK);
        serde_json::from_str::<MachineStatus>(&body).unwrap();

        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let ids = loop {
            let (status, body) = call(&api, "GET", "/machines", Some("secret"), "").await;
            assert_eq!(status, StatusCode::OK);
            let ids: Vec<String> = serde_json::from_str(&body).unwrap();
            if !ids.is_empty() || std::time::Instant::now() >= deadline {
                break ids;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        };
        assert_eq!(
            ids,
            vec!["m1"],
            "the list names the machine once its create has begun"
        );

        assert_eq!(
            call(&api, "DELETE", "/machines/m1", Some("secret"), "").await,
            (StatusCode::NO_CONTENT, String::new())
        );
        let (_, body) = call(&api, "GET", "/machines", Some("secret"), "").await;
        assert_eq!(
            body.trim(),
            "[]",
            "an empty list must be [] as the Go client decodes it, not null"
        );
    }

    // TEST_SCENARIO: the controller's watcher reads a machine's status with `wait` and `since`. A read naming the version it already holds is answered once the wait ends, with that version; one naming another version is answered at once; a query that is not two numbers is the caller's mistake.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_status_read_can_wait_for_a_change() {
        let api = api("wait");
        let (_, body) = call(
            &api,
            "PUT",
            "/machines/m1",
            Some("secret"),
            r#"{"running":false}"#,
        )
        .await;
        let held: MachineStatus = serde_json::from_str(&body).unwrap();
        assert_ne!(held.version, 0);

        let started = std::time::Instant::now();
        let path = format!("/machines/m1?wait=1&since={}", held.version);
        let (status, body) = call(&api, "GET", &path, Some("secret"), "").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            started.elapsed() >= Duration::from_secs(1),
            "the read did not wait"
        );
        let answer: MachineStatus = serde_json::from_str(&body).unwrap();
        assert_eq!(answer.version, held.version);

        let started = std::time::Instant::now();
        let path = format!("/machines/m1?wait=10&since={}", held.version - 1);
        let (status, _) = call(&api, "GET", &path, Some("secret"), "").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "a stale version waited"
        );

        assert_eq!(
            call(&api, "GET", "/machines/m1?wait=soon", Some("secret"), "").await,
            (
                StatusCode::BAD_REQUEST,
                "invalid wait or since\n".to_string()
            )
        );
    }

    // TEST_SCENARIO: the api-server carries the usage capability instead of the runner's token. It opens the usage read and nothing else, and neither does a usage capability minted under another runner's token.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_usage_capability_opens_only_the_usage_read() {
        let api = api_on("usage-scope", Arc::new(Parked(State::Stopped.into())));
        api.created("m1", 1);
        let usage = capability::mint_usage(b"secret");
        for (method, path) in [
            ("GET", "/machines"),
            ("GET", "/machines/m1"),
            ("PUT", "/machines/m1"),
            ("DELETE", "/machines/m1"),
        ] {
            assert_eq!(
                call(&api, method, path, Some(&usage), SPEC).await,
                (StatusCode::UNAUTHORIZED, "unauthorized\n".to_string()),
                "{method} {path}"
            );
        }
        assert_eq!(
            call(
                &api,
                "GET",
                "/usage",
                Some(&capability::mint_usage(b"other")),
                ""
            )
            .await
            .0,
            StatusCode::UNAUTHORIZED
        );
        let (status, body) = call(&api, "GET", "/usage", Some(&usage), "").await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let read: crate::api::RunnerUsage = serde_json::from_str(&body).unwrap();
        assert_eq!(read.machines.len(), 1, "{body}");
        assert_eq!(read.machines[0].id, "m1");
    }

    // TEST_SCENARIO: the api-server carries the links capability to read the open links and close them. It opens those two routes and nothing else, the usage read included; the usage capability does not open them, and neither does a links capability made under another runner's token. Closing an id that names no open link is answered, not refused.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_links_capability_opens_only_the_link_routes() {
        let api = api_on("links-scope", Arc::new(Parked(State::Stopped.into())));
        api.created("m1", 1);
        let links = capability::mint_links(b"secret");
        for (method, path) in [
            ("GET", "/release"),
            ("POST", "/release"),
            ("GET", "/usage"),
            ("GET", "/image-cache"),
            ("GET", "/pressure"),
            ("GET", "/machines"),
            ("GET", "/machines/m1"),
            ("PUT", "/machines/m1"),
            ("DELETE", "/machines/m1"),
            ("POST", "/links"),
            ("GET", "/links/close"),
        ] {
            let status = call(&api, method, path, Some(&links), SPEC).await.0;
            assert!(
                status == StatusCode::UNAUTHORIZED || status == StatusCode::METHOD_NOT_ALLOWED,
                "{method} {path} answered {status}"
            );
        }
        let close = r#"{"ids":["000102030405060708090a0b0c0d0e0f"]}"#;
        for wrong in [
            capability::mint_links(b"other"),
            capability::mint_usage(b"secret"),
        ] {
            for (method, path, body) in [("GET", "/links", ""), ("POST", "/links/close", close)] {
                assert_eq!(
                    call(&api, method, path, Some(&wrong), body).await,
                    (StatusCode::UNAUTHORIZED, "unauthorized\n".to_string()),
                    "{method} {path}"
                );
            }
        }
        assert_eq!(
            call(&api, "GET", "/links", Some(&links), "").await,
            (StatusCode::OK, r#"{"links":[]}"#.to_string())
        );
        assert_eq!(
            call(&api, "POST", "/links/close", Some(&links), close).await,
            (StatusCode::OK, r#"{"closed":0}"#.to_string())
        );
        assert_eq!(
            call(&api, "POST", "/links/close", Some(&links), "not json")
                .await
                .0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            call(&api, "GET", "/links", Some("secret"), "").await.0,
            StatusCode::OK
        );
    }

    // TEST_SCENARIO: the controller replaces the token in the runner's Secret and the kubelet rewrites the file. The next read takes the new token and the old one stops working, and with it the ticket key and the links capability derived from it; a file caught empty or missing mid-swap keeps the token already held rather than locking the controller out.
    #[test]
    fn a_rewritten_token_file_is_taken_and_a_broken_one_is_not() {
        let dir = crate::testdir::TempDir::new("http-token-reload");
        let path = dir.path().join("token");
        std::fs::write(&path, "first\n").unwrap();
        let token = Token::from_file(path.clone()).unwrap();
        assert!(token.matches(b"first"));

        assert_eq!(token.ticket_key(), capability::ticket_key(b"first"));
        assert!(token.links_ok(&capability::mint_links(b"first")));

        std::fs::write(&path, "second").unwrap();
        token.reload();
        assert!(token.matches(b"second"));
        assert!(!token.matches(b"first"));
        assert_eq!(token.ticket_key(), capability::ticket_key(b"second"));
        assert!(token.links_ok(&capability::mint_links(b"second")));
        assert!(!token.links_ok(&capability::mint_links(b"first")));

        std::fs::write(&path, "  \n").unwrap();
        token.reload();
        assert!(token.matches(b"second"));

        std::fs::remove_file(&path).unwrap();
        token.reload();
        assert!(token.matches(b"second"));
    }

    // TEST_SCENARIO: a runner started without a usable token would answer every call 401, so a missing or empty file stops it at start.
    #[test]
    fn a_runner_does_not_start_without_a_token() {
        let dir = crate::testdir::TempDir::new("http-token-start");
        let path = dir.path().join("token");
        assert!(Token::from_file(path.clone()).is_err());
        std::fs::write(&path, "\n").unwrap();
        assert!(Token::from_file(path).is_err());
    }

    // TEST_SCENARIO: the token comparison must not stop at the first differing byte, and must refuse a token that is a prefix of the real one — the two shortcuts a hand-written comparison takes.
    #[test]
    fn the_token_is_compared_whole() {
        assert!(constant_time_eq(b"secret", b"secret"));
        assert!(!constant_time_eq(b"secre", b"secret"));
        assert!(!constant_time_eq(b"secreT", b"secret"));
        assert!(!constant_time_eq(b"", b"secret"));
    }
}
