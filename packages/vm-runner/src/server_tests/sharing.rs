use super::support::*;
use super::*;

// TEST_SCENARIO: once the owner's claim is critically full, every write that adds much is refused with the reason the controller shows as full storage, and nothing is created for it: a create and a seed upload alike. An image is fetched onto the node's disk rather than the claim, so a new image for an existing machine is not refused. A machine that already exists still starts and restarts, so an owner whose agents are all asleep can get into one to clean it up, but at the disk size it has: a larger size waits for a start that finds room. A running machine whose spec asks for nothing new keeps running untouched.
#[tokio::test(flavor = "multi_thread")]
async fn a_critical_claim_refuses_big_writes_and_still_starts_existing_machines() {
    let (h, claim) = with_claim("storage-critical");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m2", spec(false)).unwrap();
    assert_eq!(h.settle("m2").await.state, STATE_STOPPED);
    let before = h.fake.calls();

    *locked(&claim) = filled(92);
    let created = h.server.put("m3", spec(true)).unwrap();
    assert_eq!(created.reason, REASON_STORAGE_FULL, "{created:?}");
    assert!(
        created.message.contains("used 92.0 of 100.0 GiB"),
        "{created:?}"
    );
    assert!(
        created.message.contains("can still be started"),
        "{created:?}"
    );
    assert!(read_spec(&h.dir.join("machines"), "m3").is_none());
    assert_eq!(
        h.server.claim_seed("m2", None).err().map(|e| e.status),
        Some(507)
    );
    let steady = h.server.put("m1", spec(true)).unwrap();
    assert_eq!(
        (steady.state.as_str(), steady.reason.as_str()),
        (STATE_RUNNING, "")
    );
    assert_eq!(h.fake.calls(), before, "nothing reached the runtime");

    let mut grown = spec(true);
    grown.storage_gib = 50;
    assert_eq!(h.server.put("m2", grown).unwrap().state, STATE_STARTING);
    let started = h.settle("m2").await;
    assert_eq!(
        (started.state.as_str(), started.disk_gib),
        (STATE_RUNNING, 5)
    );
    let mut changed = spec(true);
    changed.revision = "r2".into();
    h.server.put("m1", changed).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
}

// TEST_SCENARIO: once the claim is full, no machine boots while another is up, since a second boot's writes could drain the reserve every guest's writes depend on: a restart beside another running machine is refused (a start beside one is in the test below). A running machine that asks for nothing new still keeps running, and once room is freed the same restart goes through.
#[tokio::test(flavor = "multi_thread")]
async fn a_full_claim_refuses_a_boot_beside_a_running_machine() {
    let (h, claim) = with_claim("storage-full");
    for id in ["m1", "m2"] {
        h.server.put(id, spec(true)).unwrap();
        assert_eq!(h.settle(id).await.state, STATE_RUNNING);
    }
    let before = h.fake.calls();

    *locked(&claim) = filled(95);
    let mut changed = spec(true);
    changed.revision = "r2".into();
    let restarted = h.server.put("m1", changed.clone()).unwrap();
    assert_eq!(restarted.reason, REASON_STORAGE_FULL, "{restarted:?}");
    assert!(
        restarted.message.contains("can't be started"),
        "{restarted:?}"
    );
    let steady = h.server.put("m2", spec(true)).unwrap();
    assert_eq!(
        (steady.state.as_str(), steady.reason.as_str()),
        (STATE_RUNNING, "")
    );
    assert_eq!(h.fake.calls(), before, "nothing reached the runtime");
    assert_eq!(h.settle("m2").await.state, STATE_RUNNING);

    *locked(&claim) = filled(50);
    h.server.put("m1", changed).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_ne!(h.fake.calls(), before, "the restart reached the runtime");
}

// TEST_SCENARIO: an owner whose agents all sleep on a full claim can still start one, to open it and clear its caches; while that one is on its way up or running, a second start is refused, so two starts at once cannot both find none up.
#[tokio::test(flavor = "multi_thread")]
async fn a_full_claim_still_starts_one_machine_when_none_is_up() {
    let (h, claim) = with_claim("storage-full-one");
    for id in ["m1", "m2"] {
        h.server.put(id, spec(false)).unwrap();
        assert_eq!(h.settle(id).await.state, STATE_STOPPED);
    }
    *locked(&h.fake.start_delay) = Duration::from_millis(200);

    *locked(&claim) = filled(95);
    assert_eq!(
        h.server.put("m1", spec(true)).unwrap().state,
        STATE_STARTING
    );
    let beside = h.server.put("m2", spec(true)).unwrap();
    assert_eq!(beside.reason, REASON_STORAGE_FULL, "{beside:?}");
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let after = h.server.put("m2", spec(true)).unwrap();
    assert_eq!(after.reason, REASON_STORAGE_FULL, "{after:?}");
}

// TEST_SCENARIO: a wake that arrives while its machine is stopping is booted by the worker once the stop ends, not by the put that asked for it, so the worker holds that boot to the full claim too: another machine started meanwhile keeps the slot, and the wake is refused rather than booted beside it.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_queued_behind_a_stop_is_refused_once_another_machine_took_the_slot() {
    let (h, claim) = with_claim("storage-full-queued");
    *locked(&claim) = filled(50);
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m2", spec(false)).unwrap();
    assert_eq!(h.settle("m2").await.state, STATE_STOPPED);

    let (stopping, release) = h.fake.hold_stop();
    h.server.put("m1", spec(false)).unwrap();
    stopping
        .recv_timeout(ACTION_DEADLINE)
        .expect("the stop never reached the runtime");
    h.server.put("m1", spec(true)).unwrap();
    h.server.put("m2", spec(true)).unwrap();
    assert_eq!(h.settle("m2").await.state, STATE_RUNNING);
    *locked(&claim) = filled(95);
    release.send(()).unwrap();

    let woken = h.settle("m1").await;
    assert_eq!(woken.reason, REASON_STORAGE_FULL, "{woken:?}");
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
}

// TEST_SCENARIO: a wake queued behind a stop that asks for a larger disk is booted by the worker once the stop ends; if the claim filled meanwhile, the boot keeps the disk size it has, as a put's would, while it is still the one machine allowed up.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_queued_behind_a_stop_keeps_its_disk_size_on_a_full_claim() {
    let (h, claim) = with_claim("storage-full-growth");
    *locked(&claim) = filled(50);
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);

    let (stopping, release) = h.fake.hold_stop();
    h.server.put("m1", spec(false)).unwrap();
    stopping
        .recv_timeout(ACTION_DEADLINE)
        .expect("the stop never reached the runtime");
    let mut grown = spec(true);
    grown.storage_gib = 50;
    h.server.put("m1", grown).unwrap();
    *locked(&claim) = filled(95);
    release.send(()).unwrap();

    let woken = h.settle("m1").await;
    assert_eq!(
        (woken.state.as_str(), woken.disk_gib),
        (STATE_RUNNING, 5),
        "{woken:?}"
    );
}

// TEST_SCENARIO: a guest whose writes fail on a full claim makes its boot fail with nothing typed in the error, so a failed boot on a critical claim is reported as the owner's storage being full, with the console it left, rather than as a boot to retry.
#[tokio::test(flavor = "multi_thread")]
async fn a_boot_that_fails_on_a_critical_claim_reports_full_storage() {
    let (h, claim) = with_claim("storage-boot");
    *locked(&h.fake.start_delay) = Duration::from_millis(200);
    *locked(&h.fake.fail_start_once) = Some("start machine: guest agent never became ready".into());
    *locked(&h.fake.console) = "EXT4-fs (vda): failed to convert unwritten extents".into();
    h.server.put("m1", spec(true)).unwrap();
    h.wait_for_call("start m1").await;
    *locked(&claim) = filled(95);
    let failed = h.settle("m1").await;
    assert_eq!(failed.reason, REASON_STORAGE_FULL, "{failed:?}");
    assert!(
        failed.message.contains("used 95.0 of 100.0 GiB"),
        "{failed:?}"
    );
    assert!(failed.message.contains("EXT4-fs (vda)"), "{failed:?}");
}

// TEST_SCENARIO: a guest sees its own disk as free while the claim under it fills, so the runner marks every machine's share while the claim is short, and keeps the mark until use is back under the lower threshold, so a claim hovering on the line does not mark and unmark at every look.
#[tokio::test(flavor = "multi_thread")]
async fn a_short_claim_marks_every_share_until_it_has_room_again() {
    let (h, claim) = with_claim("storage-short");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    let mark = h
        .dir
        .join("machines/m1")
        .join(SHARE_DIR)
        .join(share::STORAGE_SHORT_FILE);
    for (percent, marked) in [(74, false), (80, true), (72, true), (65, false)] {
        *locked(&claim) = filled(percent);
        h.server.check_storage();
        assert_eq!(mark.exists(), marked, "at {percent}%");
    }
}

// TEST_SCENARIO: a guest's disk is sized at the whole claim, so the runner grants every machine's guest, at each look, all that is left below 95% of the claim, with an id new at every look so the guest counts its writes from the latest grant; a claim that cannot be measured grants nothing, so no guest is held to a grant nobody renews, and the runner records that it is no longer holding them, for its log.
#[tokio::test(flavor = "multi_thread")]
async fn every_look_grants_each_guest_its_room_on_the_claim() {
    let (h, claim) = with_claim("storage-room");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    let grant = h
        .dir
        .join("machines/m1")
        .join(SHARE_DIR)
        .join(share::STORAGE_ROOM_FILE);
    *locked(&claim) = filled(55);
    h.server.check_storage();
    let first = std::fs::read_to_string(&grant).unwrap();
    assert_eq!(
        first.split_whitespace().nth(1),
        Some((40u64 << 30).to_string().as_str()),
        "{first}"
    );
    h.server.check_storage();
    assert_ne!(std::fs::read_to_string(&grant).unwrap(), first);
    assert!(!h.server.storage_unmeasured.load(Ordering::Relaxed));
    *locked(&claim) = None;
    h.server.check_storage();
    assert!(!grant.exists());
    assert!(h.server.storage_unmeasured.load(Ordering::Relaxed));
    *locked(&claim) = filled(55);
    h.server.check_storage();
    assert!(!h.server.storage_unmeasured.load(Ordering::Relaxed));
}

// TEST_SCENARIO: the room below 95% is not split: every machine that is neither stopped nor absent is granted all of it, starting or running, so one agent that needs the room gets it beside any number of idle siblings. Their writes together may pass 95% before the next look, which the last 5% of the claim is kept for.
#[tokio::test(flavor = "multi_thread")]
async fn every_machine_up_is_granted_the_whole_room() {
    let (h, claim) = with_claim("storage-woken-together");
    let ids = ["m1", "m2"];
    for id in ids {
        h.server.put(id, spec(true)).unwrap();
        h.until(id, "running", |s| s.state == STATE_RUNNING).await;
        h.server.put(id, spec(false)).unwrap();
        h.until(id, "stopped", |s| s.state == STATE_STOPPED).await;
    }
    *locked(&claim) = filled(55);
    *locked(&h.fake.start_delay) = Duration::from_millis(500);
    locked(&h.fake.calls).clear();
    for id in ids {
        assert_eq!(h.server.put(id, spec(true)).unwrap().state, STATE_STARTING);
    }
    h.wait_for_call("start m2").await;
    h.server.check_storage();
    assert_eq!(h.grants(&ids), vec![40u64 << 30; 2]);
    for id in ids {
        h.until(id, "running", |s| s.state == STATE_RUNNING).await;
    }
    h.server.check_storage();
    assert_eq!(h.grants(&ids), vec![40u64 << 30; 2]);
}

// TEST_SCENARIO: a sibling machine's delete grows the grant of the machine that stays by every block the sibling held on the claim, at the next look: the delete removes the sibling's directory, and the look counts the claim's own blocks again. The claim is the runner's real directories, measured by their blocks as on an install, over a fixed size, so no other writer of the test host's disk moves the figure.
#[tokio::test(flavor = "multi_thread")]
async fn a_deleted_sibling_returns_its_blocks_to_the_grant_of_the_machine_that_stays() {
    let usable = 1u64 << 40;
    let h = Harness::with("storage-sibling-deleted", move |c| {
        let state = c.state_dir.clone();
        c.measure_storage = Arc::new(move || {
            crate::storage::measure(&[&state]).map(|claim| StorageUse {
                used: claim.used,
                usable,
            })
        });
    });
    for id in ["m1", "m2"] {
        h.server.put(id, spec(true)).unwrap();
        h.until(id, "running", |s| s.state == STATE_RUNNING).await;
    }
    let mut disk = fs::File::create(h.dir.join("machines/m2/disk")).unwrap();
    disk.write_all(&vec![1u8; 64 << 20]).unwrap();
    disk.sync_all().unwrap();
    drop(disk);
    h.server.check_storage();
    let [before, held] = h.grants(&["m1", "m2"])[..] else {
        unreachable!()
    };
    assert_eq!(
        before, held,
        "a running sibling was not granted the same room"
    );
    h.server.delete("m2").unwrap();
    h.server.check_storage();
    let [after] = h.grants(&["m1"])[..] else {
        unreachable!()
    };
    assert!(
        after >= before + (64 << 20),
        "the grant grew by {} bytes when a sibling holding 64 MiB was deleted",
        after.saturating_sub(before)
    );
    assert!(
        after < before + (65 << 20),
        "the grant grew by {} bytes, more than the sibling held",
        after - before
    );
}

// TEST_SCENARIO: a grant outlives the look that wrote it, so a machine that is stopped is granted nothing: started between two looks, it would otherwise boot on a room its share held while it was stopped, which the claim may no longer have. A start is a look of its own, so the machines woken together boot on the room the claim has now instead of on the floor alone.
#[tokio::test(flavor = "multi_thread")]
async fn a_sleeping_machine_is_granted_nothing_and_its_wake_looks_again() {
    let (h, claim) = with_claim("storage-woken-between");
    let ids = ["m1", "m2"];
    for id in ids {
        h.server.put(id, spec(true)).unwrap();
        h.until(id, "running", |s| s.state == STATE_RUNNING).await;
        h.server.put(id, spec(false)).unwrap();
        h.until(id, "stopped", |s| s.state == STATE_STOPPED).await;
    }
    let room = 40u64 << 30;
    *locked(&claim) = filled(55);
    h.server.check_storage();
    assert_eq!(
        h.grants(&ids),
        vec![0; 2],
        "a sleeping machine was granted room"
    );
    *locked(&h.fake.start_delay) = Duration::from_millis(500);
    locked(&h.fake.calls).clear();
    for id in ids {
        assert_eq!(h.server.put(id, spec(true)).unwrap().state, STATE_STARTING);
    }
    h.wait_for_call("start m2").await;
    assert_eq!(
        h.grants(&ids),
        vec![room; 2],
        "a wake booted on no grant of its own"
    );
    for id in ids {
        h.until(id, "running", |s| s.state == STATE_RUNNING).await;
    }
}

// TEST_SCENARIO: a look writes a grant into every machine's share, and each write fsyncs the file and the share's directory on the owner's claim. A stopped machine is granted nothing, and its own start takes a look before its guest boots, so a zero grant already written is left as it is; a running machine keeps a new grant at every look, since platform-init counts its writes from the grant it was given.
#[tokio::test(flavor = "multi_thread")]
async fn a_look_leaves_a_sleeping_machines_zero_grant_alone() {
    let (h, claim) = with_claim("storage-sleeping-grant");
    for id in ["m1", "m2"] {
        h.server.put(id, spec(true)).unwrap();
        h.until(id, "running", |s| s.state == STATE_RUNNING).await;
    }
    h.server.put("m2", spec(false)).unwrap();
    h.until("m2", "stopped", |s| s.state == STATE_STOPPED).await;
    *locked(&claim) = filled(55);
    let grant = |id: &str| {
        std::fs::read_to_string(
            h.dir
                .join("machines")
                .join(id)
                .join(SHARE_DIR)
                .join(share::STORAGE_ROOM_FILE),
        )
        .unwrap()
    };
    h.server.check_storage();
    let (asleep, awake) = (grant("m2"), grant("m1"));
    assert_eq!(
        asleep.split_whitespace().nth(1),
        Some("0"),
        "a sleeping machine was granted room: {asleep}"
    );
    h.server.check_storage();
    assert_eq!(
        grant("m2"),
        asleep,
        "a look rewrote a sleeping machine's zero grant"
    );
    assert_ne!(
        grant("m1"),
        awake,
        "a running machine was not granted again: {awake}"
    );
}

// TEST_SCENARIO: the two halves of a look count different machines. The room is granted to every machine that is up, so a starting machine boots on it as a running one does. The shortage is asked back of the running machines alone, since only a guest that runs can free its scratch, so a starting sibling does not halve what a running one is asked for.
#[tokio::test(flavor = "multi_thread")]
async fn a_running_and_a_starting_machine_both_get_the_room_but_only_the_running_one_sheds() {
    let (h, claim) = with_claim("storage-mixed");
    h.server.put("m1", spec(true)).unwrap();
    h.until("m1", "running", |s| s.state == STATE_RUNNING).await;
    h.server.put("m2", spec(true)).unwrap();
    h.until("m2", "running", |s| s.state == STATE_RUNNING).await;
    h.server.put("m2", spec(false)).unwrap();
    h.until("m2", "stopped", |s| s.state == STATE_STOPPED).await;
    *locked(&h.fake.start_delay) = Duration::from_millis(500);
    locked(&h.fake.calls).clear();
    assert_eq!(
        h.server.put("m2", spec(true)).unwrap().state,
        STATE_STARTING
    );
    h.wait_for_call("start m2").await;
    *locked(&claim) = filled(80);
    h.server.check_storage();
    let room = 15u64 << 30;
    assert_eq!(h.grants(&["m1", "m2"]), vec![room; 2]);
    let shed = std::fs::read_to_string(
        h.dir
            .join("machines/m1")
            .join(SHARE_DIR)
            .join(share::STORAGE_SHORT_FILE),
    )
    .expect("a short claim asks every share");
    assert_eq!(
        shed.split_whitespace().nth(1),
        Some((10u64 << 30).to_string().as_str()),
        "the running machine is asked the whole shortage: {shed}"
    );
    h.until("m2", "running", |s| s.state == STATE_RUNNING).await;
}

// TEST_SCENARIO: a look scans the machines and then writes every share, and two looks run at once: the periodic one and the one a start takes. A periodic look that scanned before a start, and stalled past it, must not write its older room over the newer one: that leaves the started machine at the floor it was granted while stopped. The shares hold the look that scanned last.
#[tokio::test(flavor = "multi_thread")]
async fn a_look_that_scanned_first_does_not_write_over_a_later_one() {
    let armed = Arc::new(AtomicBool::new(false));
    let scanned = Arc::new(AtomicBool::new(false));
    let stored: Arc<Mutex<Option<StorageUse>>> = Arc::default();
    let (measured, slow, told) = (stored.clone(), armed.clone(), scanned.clone());
    let h = Harness::with("storage-look-order", move |c| {
        c.measure_storage = Arc::new(move || {
            let storage = *locked(&measured);
            if slow.swap(false, Ordering::SeqCst) {
                told.store(true, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(300));
            }
            storage
        });
    });
    for id in ["m1", "m2"] {
        h.server.put(id, spec(true)).unwrap();
        h.until(id, "running", |s| s.state == STATE_RUNNING).await;
    }
    h.server.put("m2", spec(false)).unwrap();
    h.until("m2", "stopped", |s| s.state == STATE_STOPPED).await;
    *locked(&stored) = filled(55);
    armed.store(true, Ordering::SeqCst);
    let server = h.server.clone();
    let stalled = std::thread::spawn(move || server.check_storage());
    while !scanned.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(1));
    }
    *locked(&h.fake.start_delay) = Duration::from_millis(500);
    locked(&h.fake.calls).clear();
    assert_eq!(
        h.server.put("m2", spec(true)).unwrap().state,
        STATE_STARTING
    );
    h.wait_for_call("start m2").await;
    stalled.join().unwrap();
    let room = 40u64 << 30;
    let held = h.grants(&["m1", "m2"]);
    assert_eq!(
        held,
        vec![room; 2],
        "the shares do not hold the look that scanned last"
    );
    for id in ["m1", "m2"] {
        h.until(id, "running", |s| s.state == STATE_RUNNING).await;
    }
}

// TEST_SCENARIO: every machine that is up is granted the claim's room, and a runner that starts on records it cannot read must not take a running guest for a stopped one and grant it nothing, which holds its agent to the floor. A machine a VMM process still holds is recorded as unknown and counted as up, as admission counts it, so a restart changes no guest's grant while the record is unreadable.
#[tokio::test(flavor = "multi_thread")]
async fn a_machine_whose_state_cannot_be_read_at_startup_is_still_granted_the_room() {
    let (h, claim) = with_claim("startup-unread");
    let measured = claim.clone();
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    h.server.put("m2", spec(true)).unwrap();
    h.settle("m2").await;
    let grant = |h: &Harness, id: &str| {
        std::fs::read_to_string(
            h.dir
                .join("machines")
                .join(id)
                .join(SHARE_DIR)
                .join(share::STORAGE_ROOM_FILE),
        )
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .parse::<u64>()
        .unwrap()
    };
    *locked(&claim) = filled(55);
    h.server.check_storage();
    assert_eq!(
        grant(&h, "m1"),
        40 << 30,
        "a running machine is granted the room below 95% of the claim"
    );

    locked(&h.fake.state_fails_until_start).insert("m1".to_string());
    locked(&h.fake.vmms).insert("m1".to_string());
    let next = h
        .hand_off(move |c| {
            let measured = measured.clone();
            c.measure_storage = Arc::new(move || *locked(&measured));
        })
        .await;
    *locked(&claim) = filled(55);
    next.server.check_storage();
    assert_eq!(
        grant(&next, "m1"),
        40 << 30,
        "a machine whose record cannot be read at startup was taken for stopped and granted nothing"
    );
    next.server.close().await;
}

// TEST_SCENARIO: a machine the runner is stopping frees all of its scratch by going down, so it takes no part of the request a short claim sends the others: while its stop is in flight the shortage is split among the machines that stay, and each is asked for its full part, not for a share the machine on its way out cannot give.
#[tokio::test(flavor = "multi_thread")]
async fn a_machine_on_its_way_down_takes_no_part_of_the_shed_request() {
    let (h, claim) = with_claim("shed-stopping");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    h.server.put("m2", spec(true)).unwrap();
    h.settle("m2").await;
    *locked(&h.fake.stop_delay) = Duration::from_secs(2);
    assert_eq!(
        h.server.put("m1", spec(false)).unwrap().state,
        STATE_STOPPING
    );
    *locked(&claim) = filled(80);
    h.server.check_storage();
    let request = std::fs::read_to_string(
        h.dir
            .join("machines/m2")
            .join(SHARE_DIR)
            .join(share::STORAGE_SHORT_FILE),
    )
    .unwrap();
    assert_eq!(
        request.split_whitespace().nth(1).unwrap(),
        (10u64 << 30).to_string(),
        "the machine on its way down took half of the shortage the machine that stays has to free"
    );
}

// TEST_SCENARIO: a guest serves each request to give back scratch once, and only a running guest frees anything, so the shortage is split among the running machines alone. The runner keeps the same request while the claim stays short at about the same use, and sends a new one, with a new id and its part of the new shortage, only once the claim has filled SHED_STEP_PERCENT further; a claim that has room again clears it, and the next shortage is a new request.
#[tokio::test(flavor = "multi_thread")]
async fn a_short_claim_asks_again_only_when_it_fills_further() {
    let (h, claim) = with_claim("storage-reshed");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    h.server.put("m2", spec(false)).unwrap();
    h.settle("m2").await;
    let mark = h
        .dir
        .join("machines/m1")
        .join(SHARE_DIR)
        .join(share::STORAGE_SHORT_FILE);
    let request = |percent| {
        *locked(&claim) = filled(percent);
        h.server.check_storage();
        std::fs::read_to_string(&mark).ok()
    };
    let first = request(80).expect("a short claim asks");
    let bytes = |text: &str| {
        text.split_whitespace()
            .nth(1)
            .unwrap()
            .parse::<u64>()
            .unwrap()
    };
    assert_eq!(
        bytes(&first),
        10 << 30,
        "the running machine is asked for the whole shortage: {first}"
    );
    assert_eq!(
        request(82).as_deref(),
        Some(first.as_str()),
        "a small rise asks nothing new"
    );
    let second = request(85).expect("still short");
    assert_ne!(second, first, "a claim that filled further asks again");
    assert!(bytes(&second) > bytes(&first), "{second} {first}");
    assert_eq!(request(65), None);
    assert_ne!(request(80).as_deref(), Some(first.as_str()));
}

// TEST_SCENARIO: a guest whose own disk filled has an agent that exits as it starts, which on its own reads as a boot that failed. platform-init marks that exit on the console, and the runner reports it as a full home, which the controller shows as the full home volume a container agent reports.
#[tokio::test(flavor = "multi_thread")]
async fn a_boot_whose_console_shows_a_full_home_reports_it() {
    let h = Harness::new("home-full");
    *locked(&h.fake.fail_start_once) = Some("start machine: guest agent never became ready".into());
    *locked(&h.fake.console) = "[ 2.0] platform-init: the image entrypoint exited with status 1 after 1s; the agent's home is full".into();
    h.server.put("m1", spec(true)).unwrap();
    let failed = h.settle("m1").await;
    assert_eq!(failed.reason, REASON_HOME_FULL, "{failed:?}");
    assert!(
        failed.message.contains("This agent's storage is full"),
        "{failed:?}"
    );
}

// TEST_SCENARIO: a user whose storage is short is told what fills it, so the usage read names, beside each machine's disk, what a migration's seed takes of the claim.
#[tokio::test(flavor = "multi_thread")]
async fn the_usage_read_names_the_seeds() {
    let h = Harness::new("usage-parts");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    let seed = h
        .dir
        .join("machines/m1")
        .join(SHARE_DIR)
        .join(share::SEED_FILE);
    fs::write(&seed, vec![1u8; 1 << 20]).unwrap();
    let storage = h.server.usage().unwrap().storage;
    assert!(storage.seed_bytes >= 1 << 20, "{storage:?}");
}

// TEST_SCENARIO: a running agent that filled its disk says so: platform-init marks it on the console, which reaches the guest's kernel log, and the usage read names the machine's full home. The mark is read from where the last probe stopped, so it is found among the lines the VMM logs as the guest runs, and a mark of room back clears it. A machine that does not run carries no mark, whatever its log says.
#[tokio::test]
async fn a_running_machine_whose_guest_ran_out_of_room_says_so() {
    let h = Harness::new("guest-full");
    let log = h.dir.join("agent-startup-error.log");
    let mark = |text: &str| {
        let mut written = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log)
            .unwrap();
        written
            .write_all(format!("[ 1.0] init_or_kernel] {text}\n").as_bytes())
            .unwrap();
    };
    *locked(&h.fake.kernel) = Some(log.clone());
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    let full = |h: &Harness| {
        h.server
            .usage()
            .unwrap()
            .machines
            .into_iter()
            .find(|m| m.id == "m1")
            .map(|m| m.home_full)
    };
    assert_eq!(full(&h), Some(false), "nothing marked yet");

    mark(crate::guest::GUEST_FULL);
    h.server.probe("m1");
    assert_eq!(full(&h), Some(true), "the agent's writes fail");

    mark("the VMM relayed a connection");
    h.server.probe("m1");
    assert_eq!(full(&h), Some(true), "a mark is not undone by other lines");

    mark(crate::guest::GUEST_ROOM);
    h.server.probe("m1");
    assert_eq!(full(&h), Some(false), "the guest has room back");

    mark(crate::guest::GUEST_FULL);
    h.server.put("m1", spec(false)).unwrap();
    h.settle("m1").await;
    assert_eq!(full(&h), Some(false), "a stopped machine carries none");
}
