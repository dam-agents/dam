use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use smolvm::config::{PublishedSocketConfig, SocketDirection};
use tokio_util::sync::CancellationToken;

use crate::ticket::{self, Spent};
use crate::ListenerRegistry;

// UNIT_BOUNDARY_DESCRIPTION: the link between machines. A machine reaches another's SSH server over two vsock ports of each machine, which smolvm maps to Unix sockets in each machine's own directory, the only directory its VMM may touch. The dial port only dials out: its guest connects to the host and libkrun connects to a socket the runner listens on. The accept port only accepts: libkrun listens on a socket in its directory and hands each connection to the guest's listener. Only the runner joins the two, and it has no rule of its own about who may reach whom: the guest shows a link ticket on its first line (crate::ticket), which the api-server gave after its access decision allowed this one link, and the runner joins the dialing machine to the target the ticket names only when the ticket holds. The runner knows the dialing machine from the socket the connection arrived on, never from what the guest says. It keeps every open link by the id of its ticket, so the api-server can list them and have one closed when its decision changes.

pub const LEGACY_GUEST_PATH: &str = "/run/platform/env-link";
pub const DIAL_GUEST_PATH: &str = "/run/platform/link-dial";
pub const ACCEPT_GUEST_PATH: &str = "/run/platform/link-accept";

pub const AGENT_LINK_SOCKET: &str = "env-link.sock";
pub const ENVIRONMENT_LINK_SOCKET: &str = "env-sshd.sock";

const DIAL_TIMEOUT: Duration = Duration::from_secs(5);

// UNIT_BOUNDARY_DESCRIPTION: both halves of the link on every machine, in a fixed order, since smolvm numbers published sockets by their place from 6100 up: the dial socket first (guest port 6100, where every guest's dialer connects) and the accept socket second (6101, where the guest's init listens). A machine that may not dial still has the dial socket, which libkrun only connects through when the guest dials, and the runner never listens on it; a machine that accepts from no one still has the accept socket, on which its guest listens for nothing.
pub fn published_sockets(vm_dir: &Path) -> [PublishedSocketConfig; 2] {
    let at = |socket: &str| Some(vm_dir.join(socket).to_string_lossy().into_owned());
    [
        PublishedSocketConfig {
            direction: SocketDirection::Mount,
            guest_path: DIAL_GUEST_PATH.into(),
            host_path: at(AGENT_LINK_SOCKET),
            baud: None,
        },
        PublishedSocketConfig {
            direction: SocketDirection::Expose,
            guest_path: ACCEPT_GUEST_PATH.into(),
            host_path: at(ENVIRONMENT_LINK_SOCKET),
            baud: None,
        },
    ]
}

// UNIT_BOUNDARY_DESCRIPTION: a machine's published sockets with its two link sockets first and second (published_sockets), which smolvm maps to the first two published vsock ports, with their host ends in the machine's own smolvm directory, the one directory Landlock leaves the VMM. The ones an earlier start added are replaced, the single socket of an older runner included. The runner writes them into the machine's record before each start, as smolvm launches the record's sockets and refuses a boot config changed after it wrote it.
pub fn with_link_sockets(
    vm_dir: &Path,
    sockets: &[PublishedSocketConfig],
) -> Vec<PublishedSocketConfig> {
    let link = [LEGACY_GUEST_PATH, DIAL_GUEST_PATH, ACCEPT_GUEST_PATH];
    published_sockets(vm_dir)
        .into_iter()
        .chain(
            sockets
                .iter()
                .filter(|s| !link.contains(&s.guest_path.as_str()))
                .cloned(),
        )
        .collect()
}

// UNIT_BOUNDARY_DESCRIPTION: where a machine's smolvm directory is, or nothing for a runtime with none.
pub type Dirs = dyn Fn(&str) -> Option<PathBuf> + Send + Sync;

// UNIT_BOUNDARY_DESCRIPTION: the runner's ticket key as it is now (capability::ticket_key of the token the runner holds), asked for at every ticket, so a ticket signed under a token the controller has replaced opens nothing.
pub type TicketKey = dyn Fn() -> [u8; 32] + Send + Sync;

// UNIT_BOUNDARY_DESCRIPTION: one open link as the api-server reads it: the id of the ticket that opened it, the machine that dialed, the machine it reached, and the id of the API key the api-server decided with, which it decides the link again with. It names ids only.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct OpenLink {
    pub id: String,
    pub dialer: String,
    pub target: String,
    pub key: String,
}

// UNIT_BOUNDARY_DESCRIPTION: the most links one machine may hold open at once. A link is one SSH connection, so a machine that copies many files at once still fits; past it a dial is refused with the reason, and the runner's memory and the api-server's check of every open link stay bounded whatever one guest does.
const OPEN_LINKS_PER_DIALER: usize = 64;

// UNIT_BOUNDARY_DESCRIPTION: the links open now, each with the switch that closes it. A link is here from the moment its two machines are joined until its bytes stop, however they stop: the entry leaves with the connection, so the list never names a link that is gone. An id is listed once: a link whose id is already open is refused rather than written over the open one, so every running link stays in the list and within reach of a close, and a link's end removes its own entry only.
#[derive(Default)]
struct Open {
    links: Mutex<HashMap<String, Entry>>,
    opened: std::sync::atomic::AtomicU64,
}

struct Entry {
    link: OpenLink,
    closed: CancellationToken,
    serial: u64,
}

struct Opened {
    open: Arc<Open>,
    id: String,
    serial: u64,
    closed: CancellationToken,
}

impl Open {
    fn add(self: &Arc<Self>, link: OpenLink) -> Result<Opened, String> {
        let mut links = crate::locked(&self.links);
        if links.contains_key(&link.id) {
            return Err("the link ticket was already used".into());
        }
        let held = links
            .values()
            .filter(|entry| entry.link.dialer == link.dialer)
            .count();
        if held >= OPEN_LINKS_PER_DIALER {
            return Err(format!(
                "{} already holds {OPEN_LINKS_PER_DIALER} open links",
                link.dialer
            ));
        }
        let closed = CancellationToken::new();
        let serial = self
            .opened
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let id = link.id.clone();
        links.insert(
            id.clone(),
            Entry {
                link,
                closed: closed.clone(),
                serial,
            },
        );
        Ok(Opened {
            open: self.clone(),
            id,
            serial,
            closed,
        })
    }
}

impl Drop for Opened {
    fn drop(&mut self) {
        let mut links = crate::locked(&self.open.links);
        if links
            .get(&self.id)
            .is_some_and(|entry| entry.serial == self.serial)
        {
            links.remove(&self.id);
        }
    }
}

#[derive(Clone)]
struct Admission {
    dirs: Arc<Dirs>,
    key: Arc<TicketKey>,
    spent: Arc<Spent>,
    open: Arc<Open>,
}

pub struct Links {
    admission: Admission,
    listeners: ListenerRegistry,
}

impl Links {
    pub fn new(runtime: tokio::runtime::Handle, dirs: Arc<Dirs>, key: Arc<TicketKey>) -> Self {
        Self {
            admission: Admission {
                dirs,
                key,
                spent: Arc::new(Spent::default()),
                open: Arc::new(Open::default()),
            },
            listeners: ListenerRegistry::new(runtime),
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: listens on a machine's dial socket, replacing a listener a crashed runner left. Called on every create, reshape and runner start for every machine; a second call for a machine already served does nothing. Every machine is served alike: what a machine may reach is the ticket's to say.
    pub fn serve(&self, machine: &str) -> anyhow::Result<()> {
        let admission = self.admission.clone();
        let dialer = machine.to_string();
        self.listeners.serve(
            machine,
            || {
                let Some(dir) = (self.admission.dirs)(machine) else {
                    return Ok(None);
                };
                let path = dir.join(AGENT_LINK_SOCKET);
                if let Some(dir) = path.parent() {
                    std::fs::create_dir_all(dir)?;
                }
                let _ = std::fs::remove_file(&path);
                let listener = std::os::unix::net::UnixListener::bind(&path)
                    .map_err(|e| anyhow::anyhow!("listening on {}: {e}", path.display()))?;
                listener.set_nonblocking(true)?;
                Ok(Some(tokio::net::UnixListener::from_std(listener)?))
            },
            move |conn| {
                let admission = admission.clone();
                let dialer = dialer.clone();
                async move {
                    if let Err(e) = splice(&admission, &dialer, conn).await {
                        tracing::info!(machine = %dialer, error = %e, "link refused");
                    }
                }
            },
        )
    }

    pub fn stop(&self, machine: &str) {
        self.listeners.stop(machine);
    }

    pub fn stop_all(&self) {
        self.listeners.stop_all();
    }

    // UNIT_BOUNDARY_DESCRIPTION: the links open now, in the order of their ids so two reads of the same links are equal.
    pub fn open(&self) -> Vec<OpenLink> {
        let mut links: Vec<OpenLink> = crate::locked(&self.admission.open.links)
            .values()
            .map(|entry| entry.link.clone())
            .collect();
        links.sort_by(|a, b| a.id.cmp(&b.id));
        links
    }

    // UNIT_BOUNDARY_DESCRIPTION: closes the open links with these ids and says how many it found. Both machines see their connection end. An id that names no open link is not an error: the link ended by itself, which is what the caller wanted.
    pub fn close(&self, ids: &[String]) -> usize {
        let links = crate::locked(&self.admission.open.links);
        ids.iter()
            .filter_map(|id| links.get(id))
            .map(|entry| entry.closed.cancel())
            .count()
    }

    #[cfg(test)]
    pub fn is_serving(&self, machine: &str) -> bool {
        self.listeners.contains(machine)
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

// UNIT_BOUNDARY_DESCRIPTION: one connection from a dialing guest. Its first line is a link ticket; the runner joins it to the accept socket of the target the ticket names only when ticket::check admits the ticket for this very machine, answers `ok` or a reason, and from then on copies bytes both ways on the one connection the dialer opened, until either end stops or the link is closed.
async fn splice(
    admission: &Admission,
    dialer: &str,
    mut conn: tokio::net::UnixStream,
) -> anyhow::Result<()> {
    use tokio::io::AsyncWriteExt;
    let (shown, buffered) = match read_ticket(&mut conn).await {
        Ok(read) => read,
        Err(why) => return refuse(&mut conn, why).await,
    };
    let key = (admission.key)();
    let ticket = match ticket::check(&key, &admission.spent, &shown, dialer, now()) {
        Ok(ticket) => ticket,
        Err(refusal) => return refuse(&mut conn, refusal.reason().into()).await,
    };
    let mut upstream = match resolve(&*admission.dirs, &ticket.target).await {
        Ok(upstream) => upstream,
        Err(why) => return refuse(&mut conn, why).await,
    };
    let opened = match admission.open.add(OpenLink {
        id: ticket.nonce,
        dialer: dialer.to_string(),
        target: ticket.target.clone(),
        key: ticket.key,
    }) {
        Ok(opened) => opened,
        Err(why) => return refuse(&mut conn, why).await,
    };
    conn.write_all(b"ok\n").await?;
    if !buffered.is_empty() {
        upstream.write_all(&buffered).await?;
    }
    tracing::info!(machine = %dialer, target = %ticket.target, link = %opened.id, "link opened");
    tokio::select! {
        _ = tokio::io::copy_bidirectional(&mut conn, &mut upstream) => {}
        _ = opened.closed.cancelled() => {
            tracing::info!(machine = %dialer, target = %ticket.target, link = %opened.id, "link closed");
        }
    }
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: the ticket on the connection's first line, within ticket::TEXT_LIMIT bytes and DIAL_TIMEOUT, and whatever the guest sent past it, which belongs to the target's SSH server.
async fn read_ticket(conn: &mut tokio::net::UnixStream) -> Result<(String, Vec<u8>), String> {
    use tokio::io::AsyncReadExt;
    const NONE: &str = "a link needs a ticket";
    let mut got = Vec::new();
    let read = tokio::time::timeout(DIAL_TIMEOUT, async {
        let mut chunk = [0u8; 512];
        while !got.contains(&b'\n') && got.len() <= ticket::TEXT_LIMIT {
            let n = conn.read(&mut chunk).await?;
            if n == 0 {
                break;
            }
            got.extend_from_slice(&chunk[..n]);
        }
        std::io::Result::Ok(())
    })
    .await;
    if !matches!(read, Ok(Ok(()))) {
        return Err(NONE.into());
    }
    let Some(end) = got.iter().position(|&b| b == b'\n') else {
        return Err(NONE.into());
    };
    let Ok(shown) = std::str::from_utf8(&got[..end]) else {
        return Err(NONE.into());
    };
    Ok((shown.to_string(), got[end + 1..].to_vec()))
}

async fn resolve(dirs: &Dirs, target: &str) -> Result<tokio::net::UnixStream, String> {
    let dir = dirs(target).ok_or_else(|| format!("{target} has no machine here"))?;
    let dial = tokio::time::timeout(
        DIAL_TIMEOUT,
        tokio::net::UnixStream::connect(dir.join(ENVIRONMENT_LINK_SOCKET)),
    )
    .await;
    match dial {
        Ok(Ok(upstream)) => Ok(upstream),
        _ => Err(format!("{target} is not running")),
    }
}

async fn refuse(conn: &mut tokio::net::UnixStream, why: String) -> anyhow::Result<()> {
    use tokio::io::AsyncWriteExt;
    let _ = conn.write_all(format!("refused {why}\n").as_bytes()).await;
    anyhow::bail!(why)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testdir::TempDir;
    use crate::ticket::Ticket;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    // TEST_OVERVIEW: the runner joins two machines on a ticket and on nothing else. These tests run real sockets in a temporary directory: a fake SSH server on a machine's accept socket, and a dialer on another machine's dial socket. What makes a ticket good or bad is held in crate::ticket's own tests; here each test holds one thing about the join.

    const AGENT: &str = "agent-0123456789abcdef";
    const OTHER: &str = "agent-fedcba9876543210";
    const CHILD: &str = "agent-c000000000000001";
    const TOKEN: &[u8] = b"token";
    const KEY_ID: &str = "0b9d4f7e-52c1-4f0a-9d63-1f2e3a4b5c6d";

    // TEST_SCENARIO: every machine publishes the dial socket first (mount: libkrun connects to the runner's socket) and the accept socket second (expose: libkrun listens), each with its host end in the machine's own directory, so the guest ports are the same on every machine.
    #[test]
    fn every_machine_publishes_dial_then_accept() {
        let [dial, accept] = published_sockets(Path::new("/vm/a"));
        assert_eq!(dial.direction, SocketDirection::Mount);
        assert_eq!(dial.host_path.as_deref(), Some("/vm/a/env-link.sock"));
        assert_eq!(accept.direction, SocketDirection::Expose);
        assert_eq!(accept.host_path.as_deref(), Some("/vm/a/env-sshd.sock"));
    }

    // TEST_SCENARIO: a machine's record gets its two link sockets, dial first and accept second so they take the first two published vsock ports, in place of the ones an earlier start added, the single socket of an older runner included, and every other socket kept after them.
    #[test]
    fn a_start_puts_the_link_sockets_first_in_the_record() {
        let dir = TempDir::new("link-sockets");
        let socket = |direction, guest_path: &str| PublishedSocketConfig {
            direction,
            guest_path: guest_path.into(),
            host_path: None,
            baud: None,
        };
        let recorded = vec![
            socket(SocketDirection::Mount, LEGACY_GUEST_PATH),
            socket(SocketDirection::Expose, "/app.sock"),
        ];
        let once = with_link_sockets(dir.path(), &recorded);
        let twice = with_link_sockets(dir.path(), &once);
        assert_eq!(once, twice);
        let paths: Vec<&str> = twice.iter().map(|s| s.guest_path.as_str()).collect();
        assert_eq!(paths, vec![DIAL_GUEST_PATH, ACCEPT_GUEST_PATH, "/app.sock"]);
        let [dial, accept] = published_sockets(dir.path());
        assert_eq!(twice[0], dial);
        assert_eq!(twice[1], accept);
    }

    struct Fixture {
        root: TempDir,
        links: Links,
        tickets: std::sync::atomic::AtomicU64,
        accepted: Arc<std::sync::atomic::AtomicUsize>,
        ended: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl Fixture {
        fn new() -> Self {
            let root = TempDir::new("link");
            let base = root.path().to_path_buf();
            let links = Links::new(
                tokio::runtime::Handle::current(),
                Arc::new(move |id: &str| Some(base.join(id))),
                Arc::new(|| crate::capability::ticket_key(TOKEN)),
            );
            Self {
                root,
                links,
                tickets: Default::default(),
                accepted: Default::default(),
                ended: Default::default(),
            }
        }

        // UNIT_BOUNDARY_DESCRIPTION: how many connections the machines' SSH servers have accepted, and how many of those they have seen end.
        fn accepted(&self) -> usize {
            self.accepted.load(std::sync::atomic::Ordering::SeqCst)
        }

        fn ended(&self) -> usize {
            self.ended.load(std::sync::atomic::Ordering::SeqCst)
        }

        fn dir(&self, id: &str) -> PathBuf {
            let dir = self.root.path().join(id);
            std::fs::create_dir_all(&dir).unwrap();
            dir
        }

        // UNIT_BOUNDARY_DESCRIPTION: a ticket as the api-server would give it now for this link, each with a nonce of its own.
        fn ticket(&self, dialer: &str, target: &str) -> String {
            let n = self
                .tickets
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            ticket::mint(
                &crate::capability::ticket_key(TOKEN),
                &Ticket {
                    dialer: dialer.into(),
                    target: target.into(),
                    key: KEY_ID.into(),
                    nonce: format!("{n:032x}"),
                    expires: now() + 30,
                },
            )
        }

        // UNIT_BOUNDARY_DESCRIPTION: a machine's SSH server, which echoes what it gets, prefixed, on its accept socket, and then holds the connection until the other end goes. It counts every connection it accepts and every one it sees end.
        fn accepting(&self, id: &str) {
            let listener =
                tokio::net::UnixListener::bind(self.dir(id).join(ENVIRONMENT_LINK_SOCKET)).unwrap();
            let (accepted, ended) = (self.accepted.clone(), self.ended.clone());
            tokio::spawn(async move {
                while let Ok((mut conn, _)) = listener.accept().await {
                    accepted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let ended = ended.clone();
                    tokio::spawn(async move {
                        let mut buf = [0u8; 64];
                        let n = conn.read(&mut buf).await.unwrap_or(0);
                        if n > 0 {
                            let _ = conn.write_all(b"sshd:").await;
                            let _ = conn.write_all(&buf[..n]).await;
                            while conn.read(&mut buf).await.is_ok_and(|n| n > 0) {}
                        }
                        ended.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    });
                }
            });
        }

        async fn connect(&self, machine: &str, first: &str) -> tokio::net::UnixStream {
            self.dir(machine);
            self.links.serve(machine).unwrap();
            let mut conn =
                tokio::net::UnixStream::connect(self.dir(machine).join(AGENT_LINK_SOCKET))
                    .await
                    .unwrap();
            conn.write_all(first.as_bytes()).await.unwrap();
            conn
        }

        // UNIT_BOUNDARY_DESCRIPTION: what a dialer reads back within a moment of sending its first bytes: the runner's answer and whatever the target said after it.
        async fn dial(&self, machine: &str, first: &str) -> String {
            let mut conn = self.connect(machine, first).await;
            read_for(&mut conn, Duration::from_millis(300)).await
        }
    }

    async fn read_for(conn: &mut tokio::net::UnixStream, wait: Duration) -> String {
        let mut out = Vec::new();
        let mut buf = [0u8; 256];
        while let Ok(Ok(n)) = tokio::time::timeout(wait, conn.read(&mut buf)).await {
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    // TEST_SCENARIO: a machine that shows a ticket for a link from itself reaches the SSH server of the target the ticket names, with the bytes it sent past the ticket passed on.
    #[tokio::test]
    async fn a_ticket_opens_the_link_it_names() {
        let f = Fixture::new();
        f.accepting(CHILD);
        let first = format!("{}\nSSH-2.0", f.ticket(AGENT, CHILD));
        assert_eq!(f.dial(AGENT, &first).await, "ok\nsshd:SSH-2.0");
    }

    // TEST_SCENARIO: the runner has no rule of its own about who reaches whom: with a ticket a machine reaches any machine on the runner, the other way round too, so the api-server's decision is the only one.
    #[tokio::test]
    async fn the_ticket_alone_says_who_reaches_whom() {
        let f = Fixture::new();
        f.accepting(CHILD);
        f.accepting(AGENT);
        for (dialer, target) in [(AGENT, CHILD), (CHILD, AGENT), (OTHER, CHILD)] {
            let first = format!("{}\nhi", f.ticket(dialer, target));
            assert_eq!(f.dial(dialer, &first).await, "ok\nsshd:hi");
        }
    }

    // TEST_SCENARIO: nothing but a good ticket opens a link: the bare name of a machine, as a dialer from before tickets sends it, no first line at all, another machine's ticket, and a ticket signed under another runner's key are each refused with the reason, and no byte reaches the target.
    #[tokio::test]
    async fn without_a_good_ticket_no_link_opens() {
        let f = Fixture::new();
        f.accepting(CHILD);
        assert_eq!(
            f.dial(AGENT, &format!("{CHILD}\nSSH-2.0")).await,
            "refused the link ticket is not a ticket\n"
        );
        assert_eq!(
            f.dial(AGENT, "\n").await,
            "refused the link ticket is not a ticket\n"
        );
        let stolen = format!("{}\n", f.ticket(AGENT, CHILD));
        assert_eq!(
            f.dial(OTHER, &stolen).await,
            "refused the link ticket was given to another machine\n"
        );
        let foreign = ticket::mint(
            &crate::capability::ticket_key(b"another token"),
            &Ticket {
                dialer: AGENT.into(),
                target: CHILD.into(),
                key: KEY_ID.into(),
                nonce: "ab".repeat(16),
                expires: now() + 30,
            },
        );
        assert_eq!(
            f.dial(AGENT, &format!("{foreign}\n")).await,
            "refused the link ticket was not signed for this runner\n"
        );
        assert_eq!(f.links.open(), vec![]);
        assert_eq!(f.accepted(), 0);
    }

    // TEST_SCENARIO: a ticket opens one link: shown a second time, by the same machine, it is refused.
    #[tokio::test]
    async fn a_ticket_opens_one_link() {
        let f = Fixture::new();
        f.accepting(CHILD);
        let first = format!("{}\n", f.ticket(AGENT, CHILD));
        assert_eq!(f.dial(AGENT, &first).await, "ok\n");
        assert_eq!(
            f.dial(AGENT, &first).await,
            "refused the link ticket was already used\n"
        );
    }

    // TEST_SCENARIO: a first line longer than a ticket may be is refused without reading on, so a guest cannot make the runner hold what it sends.
    #[tokio::test]
    async fn an_endless_first_line_is_refused() {
        let f = Fixture::new();
        let line = "a".repeat(4 * ticket::TEXT_LIMIT);
        assert_eq!(
            f.dial(AGENT, &line).await,
            "refused a link needs a ticket\n"
        );
    }

    // TEST_SCENARIO: a target that is not running has no socket, and the dialer is told so rather than left hanging; the dialer wakes it on exactly these words. A target this runner has no machine for is named as such.
    #[tokio::test]
    async fn a_stopped_target_is_reported() {
        let f = Fixture::new();
        f.dir(CHILD);
        assert_eq!(
            f.dial(AGENT, &format!("{}\n", f.ticket(AGENT, CHILD)))
                .await,
            format!("refused {CHILD} is not running\n")
        );
        let root = TempDir::new("link-none");
        let known = root.path().join(AGENT);
        let links = Links::new(
            tokio::runtime::Handle::current(),
            Arc::new(move |id: &str| (id == AGENT).then(|| known.clone())),
            Arc::new(|| crate::capability::ticket_key(TOKEN)),
        );
        links.serve(AGENT).unwrap();
        let mut conn =
            tokio::net::UnixStream::connect(root.path().join(AGENT).join(AGENT_LINK_SOCKET))
                .await
                .unwrap();
        conn.write_all(format!("{}\n", f.ticket(AGENT, OTHER)).as_bytes())
            .await
            .unwrap();
        assert_eq!(
            read_for(&mut conn, Duration::from_millis(300)).await,
            format!("refused {OTHER} has no machine here\n")
        );
    }

    // TEST_SCENARIO: an open link is listed by the id of its ticket with the two machines it joins; closing it by that id ends the dialer's connection and takes it off the list, another open link stays, and an id that names no link closes nothing.
    #[tokio::test]
    async fn an_open_link_is_listed_and_closed() {
        let f = Fixture::new();
        f.accepting(CHILD);
        let mut first = f
            .connect(AGENT, &format!("{}\n", f.ticket(AGENT, CHILD)))
            .await;
        let mut second = f
            .connect(OTHER, &format!("{}\n", f.ticket(OTHER, CHILD)))
            .await;
        assert_eq!(
            read_for(&mut first, Duration::from_millis(300)).await,
            "ok\n"
        );
        assert_eq!(
            read_for(&mut second, Duration::from_millis(300)).await,
            "ok\n"
        );
        let open = f.links.open();
        assert_eq!(
            open,
            vec![
                OpenLink {
                    id: format!("{:032x}", 0),
                    dialer: AGENT.into(),
                    target: CHILD.into(),
                    key: KEY_ID.into(),
                },
                OpenLink {
                    id: format!("{:032x}", 1),
                    dialer: OTHER.into(),
                    target: CHILD.into(),
                    key: KEY_ID.into(),
                },
            ]
        );
        assert_eq!(f.links.close(&["f".repeat(32)]), 0);
        assert_eq!(f.links.close(&[open[0].id.clone()]), 1);
        let mut end = [0u8; 1];
        let ended = tokio::time::timeout(Duration::from_secs(5), first.read(&mut end)).await;
        assert!(matches!(ended, Ok(Ok(0))), "{ended:?}");
        for _ in 0..50 {
            if f.links.open().len() == 1 && f.ended() == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(f.links.open(), vec![open[1].clone()]);
        assert_eq!((f.accepted(), f.ended()), (2, 1));
        second.write_all(b"still").await.unwrap();
    }

    // TEST_SCENARIO: a link that ends by itself, because the dialer hangs up, leaves the list without being closed.
    #[tokio::test]
    async fn a_link_that_ends_leaves_the_list() {
        let f = Fixture::new();
        f.accepting(CHILD);
        let mut conn = f
            .connect(AGENT, &format!("{}\n", f.ticket(AGENT, CHILD)))
            .await;
        assert_eq!(
            read_for(&mut conn, Duration::from_millis(300)).await,
            "ok\n"
        );
        assert_eq!(f.links.open().len(), 1);
        drop(conn);
        for _ in 0..50 {
            if f.links.open().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(f.links.open(), vec![]);
    }

    fn link(id: &str, dialer: &str) -> OpenLink {
        OpenLink {
            id: id.into(),
            dialer: dialer.into(),
            target: CHILD.into(),
            key: KEY_ID.into(),
        }
    }

    // TEST_SCENARIO: an id is listed once. A second link under an id that is open is refused and the open one stays listed and within reach of a close; the refused one's end removes nothing. Once the first has ended, its id is free again.
    #[test]
    fn an_open_id_is_never_written_over() {
        let open = Arc::new(Open::default());
        let first = open.add(link("aa", AGENT)).unwrap();
        assert_eq!(
            open.add(link("aa", OTHER)).err().as_deref(),
            Some("the link ticket was already used")
        );
        let listed = crate::locked(&open.links).get("aa").map(|e| e.link.clone());
        assert_eq!(listed, Some(link("aa", AGENT)));
        assert!(!first.closed.is_cancelled());
        drop(first);
        assert!(crate::locked(&open.links).is_empty());
        let again = open.add(link("aa", OTHER)).unwrap();
        assert_eq!(crate::locked(&open.links).len(), 1);
        drop(again);
    }

    // TEST_SCENARIO: a link's end removes its own entry only: an entry another link holds under the same id, which the list never allows but a mistake could write, is left alone.
    #[test]
    fn a_links_end_removes_only_its_own_entry() {
        let open = Arc::new(Open::default());
        let first = open.add(link("aa", AGENT)).unwrap();
        let stale = Opened {
            open: open.clone(),
            id: "aa".into(),
            serial: first.serial + 1,
            closed: CancellationToken::new(),
        };
        drop(stale);
        assert_eq!(crate::locked(&open.links).len(), 1);
        drop(first);
        assert!(crate::locked(&open.links).is_empty());
    }

    // TEST_SCENARIO: one machine holds at most OPEN_LINKS_PER_DIALER links: the next is refused with the reason while another machine still opens one, and a link that ends makes room again.
    #[test]
    fn a_machine_holds_only_so_many_links() {
        let open = Arc::new(Open::default());
        let mut held: Vec<Opened> = (0..OPEN_LINKS_PER_DIALER)
            .map(|n| open.add(link(&format!("{n:032x}"), AGENT)).unwrap())
            .collect();
        assert_eq!(
            open.add(link("over", AGENT)).err(),
            Some(format!(
                "{AGENT} already holds {OPEN_LINKS_PER_DIALER} open links"
            ))
        );
        let other = open.add(link("other", OTHER)).unwrap();
        held.pop();
        assert!(open.add(link("room", AGENT)).is_ok());
        drop(other);
    }
}
