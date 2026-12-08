use super::support::*;
use super::*;

// TEST_SCENARIO: a runner has a range of ports and no more; a machine past it is refused under a reason of its own, with a message saying so, since a stopped machine keeps its port and only deleting one frees a port. A delete arriving while a start is genuinely running waits for it rather than racing it, and removes the machine after.
#[tokio::test(flavor = "multi_thread")]
async fn ports_are_unique_and_a_delete_waits_for_work_in_flight() {
    let h = Harness::new("ports");
    for id in ["agent-a", "agent-b"] {
        h.server.put(id, spec(true)).unwrap();
        h.settle(id).await;
    }
    assert_eq!(h.settle("agent-b").await.port, i32::from(h.base + 1));
    h.server.put("agent-c", spec(true)).unwrap();
    let full = h.settle("agent-c").await;
    assert_eq!(full.state, STATE_ABSENT);
    assert!(full.message.contains("no free machine port"), "{full:?}");
    assert_eq!(full.reason, REASON_OUT_OF_PORTS);

    let server = h.server.clone();
    tokio::task::spawn_blocking(move || server.delete("agent-a").unwrap())
        .await
        .unwrap();
    assert_eq!(h.settle("agent-a").await.state, STATE_ABSENT);

    *locked(&h.fake.start_delay) = Duration::from_millis(300);
    let retried = h.server.put("agent-c", spec(true)).unwrap();
    assert_eq!(
        retried.state, STATE_CREATING,
        "the port went free but the put started no attempt: {retried:?}"
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while !h.fake.calls().iter().any(|c| c == "start agent-c") {
        assert!(
            Instant::now() < deadline,
            "the start never reached the runtime"
        );
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    let blocked = Instant::now();
    let server = h.server.clone();
    tokio::task::spawn_blocking(move || server.delete("agent-c").unwrap())
        .await
        .unwrap();
    assert!(
        blocked.elapsed() > Duration::from_millis(200),
        "the delete raced the in-flight start instead of waiting it out"
    );
    let calls = h.fake.calls();
    assert_eq!(
        &calls[calls.len() - 2..],
        ["start agent-c", "delete agent-c"],
        "{calls:?}"
    );
}

// TEST_SCENARIO: a runner that adopts a machine and cannot bind its port keeps trying while the machine answers, so a bind that fails at adoption does not leave the machine unreachable through its Service for good. The bind stays taken until the machine reports ready, so a retry that only came back to an unanswered machine would leave it unpublished; the guest is then reached through the published port, with no new spec sent.
#[tokio::test(flavor = "multi_thread")]
async fn a_port_that_cannot_be_bound_at_adoption_is_published_once_it_can() {
    let h = Harness::new("republish-retry");
    let _guest = guest(h.base);
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    h.server.hand_off().await;
    assert!(!h.server.forwarder.is_published("m1"));

    let held = Arc::new(AtomicBool::new(true));
    let refusing = held.clone();
    let listen: Arc<Listen> = Arc::new(move |port| {
        if refusing.load(Ordering::SeqCst) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::AddrInUse,
                "the port is still held",
            ));
        }
        retrying_listen()(port)
    });
    let next = Harness {
        dir: h.dir.clone(),
        fake: h.fake.clone(),
        server: Server::start(
            Config {
                state_dir: h.dir.join("machines"),
                image_dir: h.dir.join("images"),
                images: None,
                image_budget: 1 << 40,
                init: None,
                runc: None,
                ports: h.base..=h.base + 1,
                memory_mib: 1 << 20,
                reserve_mib: 0,
                headroom_mib: 0,
                boot_mib: 0,
                listen: Some(listen),
                runtime: None,
                cgroup_dir: None,
                measure_storage: Arc::new(|| None),
            },
            h.fake.clone(),
        )
        .unwrap(),
        base: h.base,
    };
    next.until("m1", "ready", |s| s.ready).await;
    assert!(
        !next.server.forwarder.is_published("m1"),
        "the port was published while the bind was refused"
    );
    let calls = next.fake.calls();

    held.store(false, Ordering::SeqCst);
    let deadline = Instant::now() + ACTION_DEADLINE;
    while !next.server.forwarder.is_published("m1") {
        assert!(
            Instant::now() < deadline,
            "the port was never published again"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(
        next.fake.calls(),
        calls,
        "publishing took an action of its own"
    );

    let mut conn = std::net::TcpStream::connect(("127.0.0.1", h.base)).unwrap();
    conn.write_all(b"GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        .unwrap();
    let mut reply = String::new();
    conn.read_to_string(&mut reply).unwrap();
    assert!(reply.starts_with("HTTP/1.1 200"), "{reply}");
    next.server.close().await;
}

// TEST_SCENARIO: a restarted runner has lost its listeners, but the machines' ports are still on disk. It publishes each of them again as it starts, so the agents' Services keep reaching them.
#[tokio::test(flavor = "multi_thread")]
async fn a_restarted_runner_republishes_its_ports() {
    let h = Harness::new("republish");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    h.server.close().await;
    assert!(!h.server.forwarder.is_published("m1"));
    let port = h.base;
    let listen = retrying_listen();
    let again = Server::start(
        Config {
            state_dir: h.dir.join("machines"),
            image_dir: h.dir.join("images"),
            images: None,
            image_budget: 1 << 40,
            init: None,
            runc: None,
            ports: port..=port + 1,
            memory_mib: 1 << 20,
            reserve_mib: 0,
            headroom_mib: 0,
            boot_mib: 0,
            listen: Some(listen),
            runtime: None,
            cgroup_dir: None,
            measure_storage: Arc::new(|| None),
        },
        h.fake.clone(),
    )
    .unwrap();
    assert!(again.forwarder.is_published("m1"));
    again.close().await;
}

// TEST_SCENARIO: the allocator reads which ports are taken from the machines' files, so a port file it cannot trust is a port it cannot rule out. Zero parses and names no port at all; taken for a free one, it hands a published machine's port to a sibling, written down before anything binds.
#[tokio::test(flavor = "multi_thread")]
async fn a_port_file_naming_no_port_fails_allocation() {
    assert_allocation_refused_over("port-zero", "0").await;
}

// TEST_SCENARIO: the same for a value too large to be one: a machine's guest port sits at its published port plus the loopback offset, and a value that pushes past the last port there is no more usable than zero, while reading it as taken would hide the port the machine really holds.
#[tokio::test(flavor = "multi_thread")]
async fn a_port_with_no_room_for_the_loopback_offset_fails_allocation() {
    assert_allocation_refused_over("port-overflow", "65000").await;
}

async fn assert_allocation_refused_over(harness: &str, unusable: &str) {
    let h = Harness::new(harness);
    h.server.put("agent-a", spec(true)).unwrap();
    h.settle("agent-a").await;
    assert!(h.server.forwarder.is_published("agent-a"));
    fs::write(
        h.dir
            .join("machines")
            .join("agent-a")
            .join(crate::state::PORT_FILE),
        unusable,
    )
    .unwrap();
    let chosen = h
        .dir
        .join("machines")
        .join("agent-b")
        .join(crate::state::PORT_FILE);

    h.server.put("agent-b", spec(true)).unwrap();
    let refused = h.settle("agent-b").await;
    assert_eq!(refused.reason, REASON_BOOT_FAILED, "{refused:?}");
    assert!(
        refused.message.contains("names no usable port"),
        "the allocation failed for another reason: {refused:?}"
    );
    assert!(
        !h.server.forwarder.is_published("agent-b"),
        "a machine was published on a port the runner could not rule out"
    );
    assert!(
        !chosen.exists(),
        "the allocation wrote down a port it chose without reading every one taken"
    );
}

// TEST_SCENARIO: a same-image restart publishes the machine's port before attempting to stop the old VM, so after a hand-off when the port cannot yet be bound, a revision-only update fails with the bind error and leaves the running VM untouched.
#[tokio::test(flavor = "multi_thread")]
async fn a_same_image_restart_does_not_stop_a_running_vm_when_its_port_cannot_be_bound() {
    let h = Harness::new("restart-port-busy");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.hand_off().await;

    let listen: Arc<Listen> = Arc::new(|_| {
        Err(std::io::Error::new(
            std::io::ErrorKind::AddrInUse,
            "the port is still held",
        ))
    });
    let next = Harness {
        dir: h.dir.clone(),
        fake: h.fake.clone(),
        server: Server::start(
            Config {
                state_dir: h.dir.join("machines"),
                image_dir: h.dir.join("images"),
                images: Some(node_cache_in(&h.dir, 1 << 40)),
                image_budget: 1 << 40,
                init: Some(h.dir.join("platform-init")),
                runc: None,
                ports: h.base..=h.base + 1,
                memory_mib: 1 << 20,
                reserve_mib: 0,
                headroom_mib: 0,
                boot_mib: 0,
                listen: Some(listen),
                runtime: None,
                cgroup_dir: None,
                measure_storage: Arc::new(|| None),
            },
            h.fake.clone(),
        )
        .unwrap(),
        base: h.base,
    };

    let mut revised = spec(true);
    revised.revision = "r2".into();
    next.server.put("m1", revised).unwrap();
    let status = next.settle("m1").await;
    assert_eq!(status.reason, REASON_BOOT_FAILED, "{status:?}");
    assert!(
        status.message.contains("the port is still held"),
        "the restart failed for another reason than port publication: {status:?}"
    );
    assert!(
        !next.fake.calls().contains(&"stop m1".to_string()),
        "the running VM was stopped before port publication succeeded: {:?}",
        next.fake.calls()
    );
    assert_eq!(next.fake.state("m1").unwrap(), State::Running);
    next.server.close().await;
}
