use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::time::Duration;

// UNIT_BOUNDARY_DESCRIPTION: the file smolvm points a machine's virtual console at, in the directory it keeps for that machine. The runtime writes it from the host side, so the runner reads it without touching the guest's disk — which is the guest's own filesystem, and parsing one the guest has had root on is not something the host should do.
pub const CONSOLE_LOG: &str = "agent-console.log";

// UNIT_BOUNDARY_DESCRIPTION: the log smolvm's VMM writes beside the console. The console file holds only the guest agent's output: the guest kernel's own console is a port smolvm connects to nothing, and the VMM logs each line the kernel prints to it here, under KERNEL_TARGET at error level, which the runner's `info` filter keeps. platform-init's refusals, hand-offs and exits are kernel lines, so this is the one place the host sees them. The VMM writes it from the host side, like the console, and a start empties it with the console, so it holds one boot.
pub const VMM_LOG: &str = "agent-startup-error.log";
const KERNEL_TARGET: &[u8] = b" init_or_kernel] ";

// UNIT_BOUNDARY_DESCRIPTION: how much of each of the console's two sources a status carries. The status becomes the Agent's condition message, which the API server rejects over 32 KiB, and the message already holds the error that came before the console; a few kilobytes is the last screen of a boot, which is where a boot that failed stops.
pub const CONSOLE_TAIL_BYTES: u64 = 4096;

// UNIT_BOUNDARY_DESCRIPTION: the most of a machine's kernel log one probe reads as it goes. The VMM writes a line for every connection it relays, so the log grows with what a guest does and not with what the runner needs, and the mark that decides a guest's room is the newest one: a read that would take more begins at the window's start instead, and what it skipped holds only marks a later one outranks.
pub const KERNEL_READ_MAX: u64 = 1 << 20;

// UNIT_BOUNDARY_DESCRIPTION: how long after a start a guest that has not answered its health check is worth explaining. A cold boot that expands the runtime's disk templates takes about twenty-five seconds, so a guest silent for longer than this is stuck rather than slow. The same window paces how often the tail is read again, so a stuck machine rewrites its Agent's condition about once a minute and not on every poll.
pub const SLOW_BOOT_AFTER: Duration = Duration::from_secs(60);

pub const SLOW_BOOT: &str =
    "the guest is not answering its health check, and it was last asked to start more than 1m0s ago";

// UNIT_BOUNDARY_DESCRIPTION: how large a machine's console or VMM log may grow before the runner cuts it back. The VMM writes both from the host side, onto the claim every machine of the owner keeps its disks on, as fast as the guest makes it: whatever the guest prints to its console, and a line for every connection it opens. The runner checks every TRIM_EVERY, so a log can pass the cap by what a guest writes in that time.
pub const LOG_CAP_BYTES: u64 = 16 << 20;

pub const TRIM_EVERY: Duration = Duration::from_secs(10);

const CONSOLE_ENDS: &str = "\nthe guest console ends:\n";

// UNIT_BOUNDARY_DESCRIPTION: whether the guest's last entrypoint exit or refused boot in a console tail was with the agent's home full, as platform-init marks it (guest::HOME_FULL). Only the last one counts, so a home freed since, whose entrypoint then exited for another reason, is not reported full.
pub fn home_full(tail: &str) -> bool {
    tail.lines()
        .rev()
        .find(|line| line.contains(ENTRYPOINT_EXITED) || line.contains(BOOT_REFUSED))
        .is_some_and(|line| line.contains(crate::guest::HOME_FULL))
}

const ENTRYPOINT_EXITED: &str = "platform-init: the image entrypoint ";
const BOOT_REFUSED: &str = "platform-init: FATAL: ";

// UNIT_BOUNDARY_DESCRIPTION: the marks platform-init prints on the console about a guest that keeps running: guest::GUEST_FULL while the agent's writes fail with no space left, guest::GUEST_NEARLY_FULL while it may write a little more before they do, and guest::GUEST_ROOM once its storage gave it room again. The mark read is the one the guest made last, which is the one the kernel stamped latest: a cut of the log can leave a newer mark ahead of an older one (trim_with), so the file's order alone would keep a guest that has room reading as full for as long as it runs, with no line coming to correct it. A line the kernel did not stamp keeps the file's order, and nothing is read as full when the text holds no mark at all.
pub fn room_full(text: &str) -> Option<bool> {
    const MARKS: [&str; 3] = [
        crate::guest::GUEST_FULL,
        crate::guest::GUEST_NEARLY_FULL,
        crate::guest::GUEST_ROOM,
    ];
    let mut last: Option<(Option<f64>, bool)> = None;
    for line in text
        .lines()
        .filter(|line| MARKS.iter().any(|word| line.contains(word)))
    {
        let at = uptime(line);
        let later = match last {
            Some((was, _)) => match (was, at) {
                (Some(was), Some(at)) => at >= was,
                _ => true,
            },
            None => true,
        };
        if later {
            last = Some((at, line.contains(crate::guest::GUEST_FULL)));
        }
    }
    last.map(|(_, full)| full)
}

// UNIT_BOUNDARY_DESCRIPTION: how long after its boot the kernel printed a line, from the "[   123.456789]" the kernel puts first on each of its console lines, or None for a line it did not stamp.
fn uptime(line: &str) -> Option<f64> {
    line.split(['[', ']'])
        .skip(1)
        .step_by(2)
        .find_map(|field| field.trim().parse().ok())
}

// UNIT_BOUNDARY_DESCRIPTION: what a machine's kernel log gained since `from` bytes, and the offset to read from next time: the whole lines written after it, and one that is still being written left for the next read. A log shorter than `from` was emptied by a new boot, so it is read whole. The log holds a line for every connection the VMM relays, so the marks a minute old are not at its end, which is why the runner keeps an offset per machine rather than reading the tail.
pub fn kernel_since(path: &Path, from: u64) -> (u64, String) {
    let Ok(mut file) = fs::File::open(path) else {
        return (from, String::new());
    };
    let len = file.metadata().map_or(0, |info| info.len());
    let from = if len < from { 0 } else { from };
    // UNIT_BOUNDARY_DESCRIPTION: a read that would take more than the window begins at the window's start instead, at the first whole line in it, so the newest marks are read and the middle of a flood is not. The offset it reports is still the end it reached, so the next read goes on from there.
    let skipped = len - from > KERNEL_READ_MAX;
    let mut start = if skipped { len - KERNEL_READ_MAX } else { from };
    // UNIT_BOUNDARY_DESCRIPTION: the window begins at a whole line, and a byte before it that ends a line means it already does. The read takes the length the window was measured on, so what the VMM appended while it ran is left to the next read rather than carried into this one.
    if skipped && !follows_newline(&file, start) {
        if let Some(cut) = skip_to_line(&mut file, start) {
            start += cut;
        }
    }
    let mut bytes = Vec::new();
    let take = len.saturating_sub(start);
    if file.seek(SeekFrom::Start(start)).is_err()
        || file.take(take).read_to_end(&mut bytes).is_err()
    {
        return (from, String::new());
    }
    bytes.truncate(
        bytes
            .iter()
            .rposition(|b| *b == b'\n')
            .map_or(0, |at| at + 1),
    );
    (
        start + bytes.len() as u64,
        String::from_utf8_lossy(&bytes).into_owned(),
    )
}

pub fn with_console(message: &str, tail: &str) -> String {
    if tail.is_empty() {
        return message.to_string();
    }
    format!("{message}{CONSOLE_ENDS}{tail}")
}

// UNIT_BOUNDARY_DESCRIPTION: the end of a machine's console, from the directory smolvm keeps for it: the guest kernel's lines, then the guest agent's. They come from two files on two clocks, so they are not interleaved; the kernel's go first, because a refusal to boot is one of them.
pub fn machine_tail(dir: &Path) -> String {
    [
        kernel_tail(&dir.join(VMM_LOG), CONSOLE_TAIL_BYTES),
        tail_of(&dir.join(CONSOLE_LOG), CONSOLE_TAIL_BYTES),
    ]
    .into_iter()
    .filter(|tail| !tail.is_empty())
    .collect::<Vec<_>>()
    .join("\n")
}

// UNIT_BOUNDARY_DESCRIPTION: the last `limit` bytes of the kernel's lines in the VMM log, as printable text, searched for within the log's last `scan` bytes. The VMM writes lines of its own as well, so the kernel's few lines are searched for through the end of the file: a window of its end may hold none of them once a guest has run for a while, and a search past the cap the trim keeps would bring more of the VMM's own lines into the runner for a boot's opening lines. KNOWN CEILING: a boot whose kernel lines are older than `scan` of what the VMM logged after them shows none of them, and the console's own tail is still there.
fn kernel_tail(path: &Path, limit: u64) -> String {
    kernel_tail_within(path, limit, LOG_CAP_BYTES)
}

fn kernel_tail_within(path: &Path, limit: u64, scan: u64) -> String {
    let Ok(mut file) = fs::File::open(path) else {
        return String::new();
    };
    let Ok(size) = file.metadata().map(|m| m.len()) else {
        return String::new();
    };
    let start = size.saturating_sub(scan);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return String::new();
    }
    let whole_first_line = start == 0 || follows_newline(&file, start);
    let mut body = Vec::new();
    if file.take(size - start).read_to_end(&mut body).is_err() {
        return String::new();
    }
    if !whole_first_line {
        match body.iter().position(|b| *b == b'\n') {
            Some(cut) => {
                body.drain(..=cut);
            }
            None => return String::new(),
        }
    }
    let limit = usize::try_from(limit).unwrap_or(usize::MAX);
    let mut kept = Vec::new();
    for line in body.split(|b| *b == b'\n') {
        let Some(at) = find(line, KERNEL_TARGET) else {
            continue;
        };
        kept.extend_from_slice(&line[at + KERNEL_TARGET.len()..]);
        kept.push(b'\n');
        if kept.len() > limit.saturating_mul(2) {
            kept.drain(..kept.len() - limit - 1);
        }
    }
    kept.pop();
    cut_to(&kept, limit)
}

// UNIT_BOUNDARY_DESCRIPTION: whether the byte before `at` ends a line, so a window beginning there already begins at a whole one: a window of a fixed size falls where it falls, and the line it lands in is complete whenever the byte before it is a newline.
fn follows_newline(file: &fs::File, at: u64) -> bool {
    if at == 0 {
        return true;
    }
    let Ok(mut probe) = file.try_clone() else {
        return false;
    };
    let mut before = [0u8; 1];
    probe.seek(SeekFrom::Start(at - 1)).is_ok()
        && probe.read_exact(&mut before).is_ok()
        && before[0] == b'\n'
}

// UNIT_BOUNDARY_DESCRIPTION: how far from `at` the line it lands in ends, so a window can begin after it, or None when this much of it holds no end of line.
fn skip_to_line(file: &mut fs::File, at: u64) -> Option<u64> {
    let mut rest = Vec::new();
    file.seek(SeekFrom::Start(at)).ok()?;
    Read::by_ref(file)
        .take(1 << 16)
        .read_to_end(&mut rest)
        .ok()?;
    rest.iter()
        .position(|b| *b == b'\n')
        .map(|cut| cut as u64 + 1)
}

fn find(line: &[u8], needle: &[u8]) -> Option<usize> {
    line.windows(needle.len()).position(|w| w == needle)
}

// UNIT_BOUNDARY_DESCRIPTION: the last `limit` bytes of the console, from the first whole line in them, as printable text. smolvm's agent logs every connection it accepts, one for each command the runner runs in the guest, and enough of them are all the tail would hold; they say nothing about the guest and are dropped, from a window sixteen times the limit, so the guest's own last lines stay in view.
pub fn tail_of(path: &Path, limit: u64) -> String {
    let Ok(mut file) = fs::File::open(path) else {
        return String::new();
    };
    let Ok(size) = file.metadata().map(|m| m.len()) else {
        return String::new();
    };
    let window = limit.saturating_mul(16);
    let offset = size.saturating_sub(window);
    let mut body = Vec::new();
    if file.seek(SeekFrom::Start(offset)).is_err()
        || file.take(window).read_to_end(&mut body).is_err()
    {
        return String::new();
    }
    if offset > 0 {
        if let Some(cut) = body.iter().position(|b| *b == b'\n') {
            body.drain(..=cut);
        }
    }
    if body.last() == Some(&b'\n') {
        body.pop();
    }
    let kept: Vec<&[u8]> = body
        .split(|b| *b == b'\n')
        .filter(|line| {
            !(find(line, b"\"target\":\"smolvm_agent\"").is_some()
                && find(line, b"\"message\":\"accepted connection\"").is_some())
        })
        .collect();
    cut_to(
        &kept.join(&b'\n'),
        usize::try_from(limit).unwrap_or(usize::MAX),
    )
}

// UNIT_BOUNDARY_DESCRIPTION: the last `limit` bytes of `tail`, from its first whole line in them when one fits, as printable text.
fn cut_to(tail: &[u8], limit: usize) -> String {
    let mut start = 0;
    while tail.len() - start > limit {
        match tail[start..].iter().position(|b| *b == b'\n') {
            Some(cut) if cut < limit => start += cut + 1,
            _ => {
                start = tail.len() - limit;
                break;
            }
        }
    }
    printable(&String::from_utf8_lossy(&tail[start..]))
}

// UNIT_BOUNDARY_DESCRIPTION: cuts each of a machine's logs that is over `cap` back to what a status reads of it: the kernel's last lines and the window at the end that tail_of reads. The VMM appends to both, so once the file is emptied it writes on at its new end; a line it writes between the emptying and the write-back lands before the kept lines, which a tail read at the end tolerates. It says whether it cut one, because a cut moves the kept lines to offsets the runner's last read of the file did not count from (kernel_since).
pub fn trim_logs(id: &str, dir: &Path, cap: u64) -> bool {
    let mut cut = false;
    for path in [dir.join(CONSOLE_LOG), dir.join(VMM_LOG)] {
        let Ok(size) = fs::metadata(&path).map(|m| m.len()) else {
            continue;
        };
        if size <= cap {
            continue;
        }
        match trim(&path, size) {
            Ok(()) => cut = true,
            Err(e) => {
                tracing::warn!(machine = %id, file = %path.display(), error = %e, "could not cut back a machine log over its cap")
            }
        }
    }
    cut
}

fn trim(path: &Path, size: u64) -> std::io::Result<()> {
    trim_with(path, size, &mut || {})
}

// UNIT_BOUNDARY_DESCRIPTION: how many times the cut reads the file again after emptying it: each pass keeps what the VMM wrote meanwhile, and the next one catches what it wrote while that was read. A writer that never pauses for one read would hold the cut open, so the loop is bounded: what a pass that ran out is left to the next cut, which comes TRIM_EVERY later.
const TRIM_READS: usize = 4;

// UNIT_BOUNDARY_DESCRIPTION: the cut, with `during` run at each point where the VMM is free to append to the file the runner is rewriting: it holds the file open for the whole life of the machine, so what it writes there then is the case the order of the kept lines has to survive (a test drives one in at each point, which a test of a lock-free rewrite cannot otherwise reach).
pub(crate) fn trim_with(path: &Path, size: u64, during: &mut dyn FnMut()) -> std::io::Result<()> {
    let window = CONSOLE_TAIL_BYTES.saturating_mul(16).min(size);
    let mut kernel: std::collections::VecDeque<Vec<u8>> = Default::default();
    let mut kept = 0;
    for line in BufReader::new(fs::File::open(path)?.take(size - window)).split(b'\n') {
        let mut line = line?;
        if find(&line, KERNEL_TARGET).is_none() {
            continue;
        }
        line.push(b'\n');
        kept += line.len();
        kernel.push_back(line);
        while kept as u64 > CONSOLE_TAIL_BYTES * 2 {
            kept -= kernel.pop_front().map_or(0, |l| l.len());
        }
    }
    let mut file = fs::File::open(path)?;
    file.seek(SeekFrom::Start(size - window))?;
    let mut tail = Vec::new();
    file.take(window).read_to_end(&mut tail)?;
    let kept: Vec<u8> = kernel.into_iter().flatten().chain(tail).collect();
    let mut out = fs::OpenOptions::new().read(true).append(true).open(path)?;
    // UNIT_BOUNDARY_DESCRIPTION: the file is emptied only after everything in it has been read, and read again after each emptying, so what the VMM wrote past the end the cut was sized for, and what it writes while the cut works, is kept and put back after the kept lines. A line written between a read and the emptying after it is lost with that emptying, which a file another process appends to cannot avoid: platform-init writes a mark that still stands again every GUEST_ROOM_REPEAT, so such a loss cannot leave the runner reading the guest's room as it was before. A line written after the last emptying is at the start of the file, ahead of the kept lines and behind them in time, which the reader sorts out by the kernel's stamp (room_full).
    let mut landed = Vec::new();
    let mut from = size;
    for _ in 0..TRIM_READS {
        out.seek(SeekFrom::Start(from))?;
        let mut batch = Vec::new();
        out.read_to_end(&mut batch)?;
        out.set_len(0)?;
        from = 0;
        during();
        if batch.is_empty() {
            break;
        }
        landed.extend_from_slice(&batch);
    }
    during();
    out.write_all(&kept)?;
    out.write_all(&landed)
}

// UNIT_BOUNDARY_DESCRIPTION: the console is on the runner's claim and outlives the runner, while the values that redact it are what this process was given: a restarted runner knows only the applied spec, and an earlier boot may have printed a value that spec no longer holds. So each start begins an empty console, and a tail then only shows the boot this runner started, with a spec it holds. It runs after the last VMM was waited out and, if it had to be, killed; it empties the console even if that VMM somehow still holds it, because a console that keeps an earlier boot is the leak this prevents, while a few lines lost from a VMM being killed are not. A console that cannot be emptied is removed, and one that cannot be removed either is reported, because its old lines would reach a status unredacted. Both of the console's sources are emptied: smolvm removes the VMM log before a start as well, but the runner does not leave to the runtime a guarantee its own status depends on.
pub fn clear_console(id: &str, vm_dir: &Path) {
    for path in [vm_dir.join(CONSOLE_LOG), vm_dir.join(VMM_LOG)] {
        let emptied = fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .and_then(|file| file.set_len(0));
        match emptied {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => match fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    tracing::warn!(machine = %id, file = %path.display(), error = %e, "could not clear the machine console before its start")
                }
            },
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the guest writes the console, so it is untrusted text on its way into a Kubernetes condition. Terminal escapes and every other control character but newline and tab are dropped, and invalid UTF-8 is replaced, so what an operator reads is text and not whatever the guest chose to print.
pub fn printable(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            let rest: String = chars.clone().skip(1).collect();
            if let Some(len) = escape_len(&rest) {
                for _ in 0..=len {
                    chars.next();
                }
                continue;
            }
        }
        if c == '\n' || c == '\t' || !c.is_control() {
            out.push(c);
        }
    }
    out.trim().to_string()
}

// UNIT_BOUNDARY_DESCRIPTION: the length of a CSI sequence's body after `ESC [`: parameters, then intermediates, then one final byte — the shape `\x1b\[[0-9;?]*[ -/]*[@-~]`.
fn escape_len(rest: &str) -> Option<usize> {
    let mut chars = rest.chars();
    let mut len = 0;
    let mut next = chars.next();
    while matches!(next, Some('0'..='9' | ';' | '?')) {
        len += 1;
        next = chars.next();
    }
    while matches!(next, Some(' '..='/')) {
        len += 1;
        next = chars.next();
    }
    match next {
        Some('@'..='~') => Some(len + 1),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testdir::TempDir;

    // TEST_SCENARIO: a full home inside a guest makes its agent exit as it starts, and platform-init marks that exit on the console. The runner names the home full only while the guest's last exit carries the mark, so a home freed since, whose entrypoint then exited for another reason, is not reported full; the hand-off line, which also names the entrypoint, is not an exit.
    #[test]
    fn a_full_home_is_read_from_the_last_exit_only() {
        let full = "[ 1.0] platform-init: handing off to the image entrypoint [/entry]\n[ 2.0] platform-init: the image entrypoint exited with status 1 after 1s; the agent's home is full\n[ 3.0] platform-init: starting the image entrypoint again in 1s\n[ 4.0] platform-init: handing off to the image entrypoint [/entry]";
        assert!(home_full(full));
        let freed = format!(
            "{full}\n[ 9.0] platform-init: the image entrypoint exited with status 2 after 30s"
        );
        assert!(!home_full(&freed));
        assert!(!home_full(
            "[ 1.0] platform-init: handing off to the image entrypoint [/entry]"
        ));
    }

    // TEST_SCENARIO: a disk with no space or inode left stops the boot before the entrypoint ever runs, and platform-init marks that refusal as a full home, so the runner reports it as one; a refusal for another reason is not.
    #[test]
    fn a_boot_refused_for_a_full_disk_is_a_full_home() {
        assert!(home_full("[ 1.0] platform-init: FATAL: creating /storage/.platform/rootfs/work: No space left on device (os error 28); the agent's home is full"));
        assert!(!home_full(
            "[ 1.0] platform-init: FATAL: reading the mount table: Permission denied (os error 13)"
        ));
    }

    // TEST_SCENARIO: a guest whose agent filled the disk keeps running, so platform-init marks it on the console instead of exiting: the last mark the guest made decides whether it has room, a guest that freed space since stops reading as full, one that may write a little more is not full either, and a text with no mark says nothing at all. Each mark carries the kernel's time, so the newest one decides even where a cut of the log left it ahead of an older one; a line with no time keeps the file's order. The kernel log is read from where the last read stopped, so a mark a minute old is found among the connections the VMM logs, and a line still being written waits for the next read.
    #[test]
    fn a_running_guests_room_is_read_from_the_last_mark() {
        let full = format!(
            "[ 9.1] platform-init: {}: this agent may write nothing more until space is freed",
            crate::guest::GUEST_FULL
        );
        let room = format!("[ 60.2] platform-init: {}", crate::guest::GUEST_ROOM);
        let nearly = format!(
            "[ 30.0] platform-init: {}: this agent may write 4096 more bytes",
            crate::guest::GUEST_NEARLY_FULL
        );
        let bare = format!("platform-init: {}", crate::guest::GUEST_ROOM);
        assert_eq!(room_full(&full), Some(true));
        assert_eq!(room_full(&format!("{full}\n{nearly}")), Some(false));
        assert_eq!(room_full(&format!("{full}\n{room}")), Some(false));
        assert_eq!(
            room_full(&format!("{room}\n{full}")),
            Some(false),
            "the later stamp decides, wherever the cut left the line"
        );
        assert_eq!(
            room_full(&format!("{bare}\n{full}")),
            Some(true),
            "a line with no stamp keeps the file's order"
        );
        assert_eq!(room_full(&format!("{full}\n{bare}")), Some(false));
        assert_eq!(
            room_full("[ 9.3] platform-init: FATAL: x; the agent's home is full"),
            None
        );
        assert!(
            !home_full(&full),
            "a running guest read as a boot that failed"
        );

        let dir = TempDir::new("kernel");
        let path = dir.path().join(VMM_LOG);
        fs::write(&path, format!("[ 1.0] init_or_kernel] boot\n{full}\n")).unwrap();
        let (at, text) = kernel_since(&path, 0);
        assert_eq!(room_full(&text), Some(true));
        fs::write(&path, format!("[ 2.0] init_or_kernel] more\n{room}\n")).unwrap();
        let (at2, text) = kernel_since(&path, at);
        assert_eq!(room_full(&text), Some(false));
        assert!(text.contains("more") && !text.contains("boot"));
        let (at3, text) = kernel_since(&path, at2);
        assert!(text.is_empty() && at3 == at2);
        assert_eq!(room_full(&kernel_since(&path, u64::MAX).1), Some(false));
    }

    // TEST_SCENARIO: the VMM logs a line for every connection it relays, so a log can grow past what one read should take. A read of it takes the newest window only, starts at a whole line in it, and reports the end it reached so the next read goes on from there; a mark at the end of a flood is still the one read.
    #[test]
    fn a_flooded_kernel_log_is_read_from_its_end() {
        let dir = TempDir::new("kernel-flood");
        let path = dir.path().join(VMM_LOG);
        let room = format!("[ 60.2] platform-init: {}", crate::guest::GUEST_ROOM);
        let full = format!(
            "[ 90.1] platform-init: {}: this agent may write nothing more until space is freed",
            crate::guest::GUEST_FULL
        );
        let mut body = String::new();
        body.push_str(&format!("[ 1.0] init_or_kernel] boot\n{room}\n"));
        while (body.len() as u64) < KERNEL_READ_MAX * 2 {
            body.push_str(
                "[ 5.0] info {\"target\":\"smolvm_agent\",\"message\":\"accepted connection\"}\n",
            );
        }
        let flooded = body.len() as u64;
        body.push_str(&format!("{full}\n"));
        fs::write(&path, &body).unwrap();

        let (read, text) = kernel_since(&path, 0);
        assert_eq!(
            room_full(&text),
            Some(true),
            "the newest mark decides, not the oldest"
        );
        assert_eq!(
            read,
            flooded + full.len() as u64 + 1,
            "the read reports the end it reached"
        );
        assert!(
            flooded - KERNEL_READ_MAX > text.len() as u64,
            "the middle of the flood was left unread"
        );
        assert!(kernel_since(&path, read).1.is_empty());
    }

    // TEST_SCENARIO: a status reads the kernel's lines out of the end of the VMM log, and the VMM's own lines can drown them. The search covers the newest window of the log, so lines a long run buried past it are not brought into the runner for it, while the newest ones are.
    #[test]
    fn a_status_searches_only_the_end_of_the_vmm_log() {
        let dir = TempDir::new("kernel-tail");
        let path = dir.path().join(VMM_LOG);
        let mut body = String::from("[ 1.0] init_or_kernel] the boot's first line\n");
        while (body.len() as u64) < 128 << 10 {
            body.push_str(
                "[ 5.0] info {\"target\":\"smolvm_agent\",\"message\":\"accepted connection\"}\n",
            );
        }
        body.push_str("[ 900.0] init_or_kernel] the last line before a panic\n");
        fs::write(&path, &body).unwrap();

        let tail = kernel_tail_within(&path, CONSOLE_TAIL_BYTES, 64 << 10);
        assert!(
            tail.contains("the last line before a panic"),
            "the newest kernel line is read"
        );
        assert!(
            !tail.contains("the boot's first line"),
            "the lines a long run buried past the window are not"
        );
    }

    // TEST_SCENARIO: a window of a fixed size lands where it lands, and a line it lands inside is cut to its end; a window whose first byte already begins a line keeps that whole line, mark or refusal included.
    #[test]
    fn a_window_on_a_line_boundary_keeps_its_first_line() {
        let dir = TempDir::new("kernel-boundary");
        let path = dir.path().join(VMM_LOG);
        let mark = format!(
            "[ 60.2] init_or_kernel] platform-init: {}",
            crate::guest::GUEST_ROOM
        );
        let mut body = String::new();
        body.push_str(&format!("{mark}\n"));
        for i in 0..10 {
            body.push_str(&format!("[ 9.{i}] init_or_kernel] busy\n"));
        }
        fs::write(&path, &body).unwrap();
        let size = body.len() as u64;

        let whole = kernel_tail_within(&path, CONSOLE_TAIL_BYTES, size);
        assert!(
            whole.contains(crate::guest::GUEST_ROOM),
            "a window that begins a line keeps it: {whole:?}"
        );

        let cut = kernel_tail_within(&path, CONSOLE_TAIL_BYTES, size - 1);
        assert!(
            !cut.contains(crate::guest::GUEST_ROOM),
            "a window that begins inside a line drops its rest: {cut:?}"
        );
    }

    // TEST_SCENARIO: a probe that must skip to the end of a flood keeps a mark whose line the window's first byte begins, and reads no more than the window it measured.
    #[test]
    fn a_read_on_a_line_boundary_keeps_its_first_line() {
        let dir = TempDir::new("kernel-read-boundary");
        let path = dir.path().join(VMM_LOG);
        let line = |text: &str| format!("{text:<64}\n");
        let mark = line(&format!(
            "[ 60.2] init_or_kernel] {}\n",
            crate::guest::GUEST_ROOM
        ));
        let noise = line("[ 5.0] chatter");
        let mut body = String::new();
        let per_window = (KERNEL_READ_MAX / 64) as usize;
        for _ in 0..per_window {
            body.push_str(&noise);
        }
        body.push_str(&mark);
        body.push_str(&noise);
        fs::write(&path, &body).unwrap();

        let (_, text) = kernel_since(&path, 0);
        assert_eq!(
            room_full(&text),
            Some(false),
            "the mark the window begins at is read: {text:.160}"
        );
        assert!(
            text.len() as u64 <= KERNEL_READ_MAX,
            "the read stays inside its window"
        );
    }

    // TEST_SCENARIO: a guest can print anything to its console, and the tail goes into a Kubernetes condition that an operator reads. Colour codes and cursor moves are dropped whole, other control characters are dropped, and the text between them is kept as it was.
    #[test]
    fn a_console_tail_is_only_printable_text() {
        assert_eq!(
            printable("\u{1b}[1;31mkernel panic\u{1b}[0m\r\n\tat boot\u{7}\u{0}"),
            "kernel panic\n\tat boot"
        );
        assert_eq!(printable("\u{1b}[?25lhidden\u{1b}[2J"), "hidden");
        assert_eq!(printable("a\u{1b}[b"), "a");
        assert_eq!(printable("a\u{1b}[\u{1b}"), "a[");
    }

    // TEST_SCENARIO: the tail starts at a whole line when the file is longer than what a status carries, so the first line an operator reads is not the end of one they cannot see; a short file is shown whole, and a machine with no console shows nothing.
    #[test]
    fn a_long_console_is_cut_at_a_line() {
        let dir = TempDir::new("console");
        let log = dir.path().join(CONSOLE_LOG);
        fs::write(&log, "first line\nsecond line\nlast line\n").unwrap();
        assert_eq!(tail_of(&log, 14), "last line");
        assert_eq!(tail_of(&log, 1000), "first line\nsecond line\nlast line");
        assert_eq!(tail_of(&dir.path().join("missing"), 1000), "");
    }

    // TEST_SCENARIO: smolvm's agent logs each accepted connection to the console, and enough of those lines are all a 4 KiB tail would hold. They say nothing about the guest, so the tail drops them and shows what the guest itself printed before them; the agent's other lines, which do say what it is doing, stay.
    #[test]
    fn accepted_connection_lines_do_not_crowd_the_guest_out_of_the_tail() {
        let dir = TempDir::new("console-accepted");
        let log = dir.path().join(CONSOLE_LOG);
        let accepted = "{\"timestamp\":\"t\",\"level\":\"INFO\",\"fields\":{\"message\":\"accepted connection\"},\"target\":\"smolvm_agent\"}\n";
        let flatten = "{\"timestamp\":\"t\",\"level\":\"INFO\",\"fields\":{\"message\":\"flattening local image archive\"},\"target\":\"smolvm_agent::storage\"}";
        let mut text = format!("kernel panic\n{flatten}\n");
        for _ in 0..200 {
            text.push_str(accepted);
        }
        fs::write(&log, &text).unwrap();
        assert_eq!(tail_of(&log, 4096), format!("kernel panic\n{flatten}"));
    }

    // TEST_SCENARIO: platform-init refused the boot, and said why as a kernel line. The guest kernel's console is not the console file, so its lines reach only the VMM's log, among the VMM's own lines. The tail finds the refusal there after hours of them, shows it first and without the VMM's own prefix, and then the guest agent's lines from the console file.
    #[test]
    fn a_refusal_the_kernel_printed_reaches_the_tail() {
        let dir = TempDir::new("console-kernel");
        let fatal = "[    0.412345] platform-init: FATAL: seeding /home/agent onto the disk: the agent's home is missing from a disk that held it before. Refusing to boot";
        let mut vmm = format!(
            "[2026-09-30T08:45:33.305142Z INFO  krun_devices::virtio::balloon::device] balloon stats\n[2026-09-30T08:45:33.412400Z ERROR init_or_kernel] {fatal}\n"
        );
        for _ in 0..20_000 {
            vmm.push_str("[2026-09-30T08:47:20.564077Z WARN  krun_devices::virtio::vsock::unix] error sending shutdown to socket: Socket is not connected (os error 57)\n[2026-09-30T08:47:20Z]: virtio-net: accepted published TCP connection peer=127.0.0.1:65192 host_port=34010 guest_destination=100.96.0.2:8080\n");
        }
        fs::write(dir.path().join(VMM_LOG), vmm).unwrap();
        let overlay = "{\"timestamp\":\"t\",\"level\":\"INFO\",\"fields\":{\"message\":\"overlay mounted\"},\"target\":\"smolvm_agent::storage\"}";
        fs::write(dir.path().join(CONSOLE_LOG), format!("{overlay}\n")).unwrap();
        assert_eq!(machine_tail(dir.path()), format!("{fatal}\n{overlay}"));

        let many: String = (0..1000)
            .map(|i| {
                format!(
                    "[t ERROR init_or_kernel] [    {i}.0] platform-init: the entrypoint exited\n"
                )
            })
            .collect();
        fs::write(dir.path().join(VMM_LOG), many).unwrap();
        fs::remove_file(dir.path().join(CONSOLE_LOG)).unwrap();
        let tail = machine_tail(dir.path());
        assert!(tail.len() <= CONSOLE_TAIL_BYTES as usize, "{}", tail.len());
        assert!(
            tail.starts_with("[    ")
                && tail.ends_with("[    999.0] platform-init: the entrypoint exited"),
            "{tail:?}"
        );
        assert_eq!(machine_tail(&dir.path().join("missing")), "");
    }

    // TEST_SCENARIO: a guest writing without end to its console, or opening connection after connection, grows two host files on the claim its siblings' disks are on. Each is cut back once it passes the cap, and what a status shows of the machine is the same after the cut as before it: the kernel's refusal from the start of the boot, and the last lines.
    #[test]
    fn a_log_over_its_cap_is_cut_back_to_what_a_status_reads() {
        let dir = TempDir::new("console-trim");
        let fatal = "[    0.4] platform-init: FATAL: refusing to boot";
        let mut vmm = format!("[t ERROR init_or_kernel] {fatal}\n");
        let mut console = String::new();
        for i in 0..20_000 {
            vmm.push_str("[t WARN  smolvm_network::stack] guest SYN to a denied address\n");
            console.push_str(&format!("guest line {i}\n"));
        }
        fs::write(dir.path().join(VMM_LOG), &vmm).unwrap();
        fs::write(dir.path().join(CONSOLE_LOG), &console).unwrap();
        let before = machine_tail(dir.path());

        assert!(
            trim_logs("m1", dir.path(), 64 * 1024),
            "a log over its cap is cut"
        );

        for name in [VMM_LOG, CONSOLE_LOG] {
            let size = fs::metadata(dir.path().join(name)).unwrap().len();
            assert!(
                size <= CONSOLE_TAIL_BYTES * 18,
                "{name} is still {size} bytes"
            );
        }
        assert_eq!(machine_tail(dir.path()), before);
        assert!(before.starts_with(fatal), "{before:?}");

        let small = fs::metadata(dir.path().join(CONSOLE_LOG)).unwrap().len();
        assert!(
            !trim_logs("m1", dir.path(), CONSOLE_TAIL_BYTES * 20),
            "logs under the cap are left alone"
        );
        assert_eq!(
            fs::metadata(dir.path().join(CONSOLE_LOG)).unwrap().len(),
            small,
            "a log under its cap is left alone"
        );
    }

    // TEST_SCENARIO: the VMM appends to a log while the runner cuts it, and what it writes while the log is emptied must not be lost by the emptying: platform-init marks the agent's room only when it changes, so a mark the cut dropped leaves the runner reading the mark before it for as long as the agent runs. What the VMM writes into the emptied file is read back and put after the lines the cut kept.
    #[test]
    fn a_line_the_vmm_writes_while_the_log_is_emptied_is_kept() {
        let dir = TempDir::new("console-cut-race");
        let (path, size, room) = a_cut_log_a_mark_can_land_in(&dir);
        let mut calls = 0;
        trim_with(&path, size, &mut || {
            calls += 1;
            if calls == 1 {
                append(&path, &room);
            }
        })
        .unwrap();
        assert_eq!(calls, 2, "the VMM writes at both windows of a cut");
        let text = fs::read_to_string(&path).unwrap();
        assert!(
            text.contains(crate::guest::GUEST_ROOM),
            "the mark written during the cut was dropped: {text:.120}"
        );
        assert_eq!(room_full(&text), Some(false));
    }

    // TEST_SCENARIO: a log that grows between the caller measuring it and the cut reading it holds lines the cut was not sized for, and what the VMM wrote past that size is what the guest is saying now: the cut reads it before it empties the file and puts it after the lines it kept, so the newest mark is not dropped by the cut that was meant to keep it.
    #[test]
    fn a_line_the_vmm_writes_past_the_size_the_cut_was_sized_for_is_kept() {
        let dir = TempDir::new("console-past-size");
        let (path, size, room) = a_cut_log_a_mark_can_land_in(&dir);
        append(&path, &room);
        trim_with(&path, size, &mut || {}).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(
            text.contains(crate::guest::GUEST_ROOM),
            "a line written past the size the cut was sized for was lost: {text:.120}"
        );
        assert_eq!(room_full(&text), Some(false));
    }

    // TEST_SCENARIO: the window between reading that back and writing the kept lines is one where a mark lands ahead of them, so the file ends with a GUEST_FULL older than the GUEST_ROOM at its start. The guest announces a mark only when its room changes, so nothing corrects it: the runner reads the marks by the kernel's time, which puts the newer one first whatever the file's order, instead of calling a guest that has room full for as long as it runs.
    #[test]
    fn a_line_the_vmm_writes_behind_a_kept_mark_is_still_the_newest() {
        let dir = TempDir::new("console-cut-window");
        let (path, size, room) = a_cut_log_a_mark_can_land_in(&dir);
        let mut calls = 0;
        trim_with(&path, size, &mut || {
            calls += 1;
            if calls == 2 {
                append(&path, &room);
            }
        })
        .unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(
            text.find(crate::guest::GUEST_ROOM) < text.find(crate::guest::GUEST_FULL),
            "the mark did not land ahead of the kept lines: {text:.120}"
        );
        assert_eq!(
            room_full(&text),
            Some(false),
            "the newest mark was read as the oldest: {text:.120}"
        );
    }

    // TEST_SCENARIO: the log both cuts above are made on: a GUEST_FULL at its start, then lines enough for the cut to keep only the start of it.
    fn a_cut_log_a_mark_can_land_in(dir: &TempDir) -> (std::path::PathBuf, u64, String) {
        let path = dir.path().join(VMM_LOG);
        let full = format!(
            "[t ERROR init_or_kernel] [    9.1] platform-init: {}: this agent may write nothing more\n",
            crate::guest::GUEST_FULL
        );
        let room = format!(
            "[t ERROR init_or_kernel] [   60.2] platform-init: {}: the agent's writes are no longer held back\n",
            crate::guest::GUEST_ROOM
        );
        let mut vmm = full;
        for i in 0..20_000 {
            vmm.push_str(&format!("[t WARN  smolvm_network::stack] guest SYN {i}\n"));
        }
        fs::write(&path, &vmm).unwrap();
        let size = fs::metadata(&path).unwrap().len();
        (path, size, room)
    }

    fn append(path: &Path, line: &str) {
        fs::OpenOptions::new()
            .append(true)
            .open(path)
            .unwrap()
            .write_all(line.as_bytes())
            .unwrap();
    }

    // TEST_SCENARIO: a line longer than the limit, with no newline in it or with a short line after it, keeps its end. The limit counts the console's bytes before any decoding, so bytes that are not UTF-8 and CRLF line ends give a tail of the stated size, cut at a character, and never a panic.
    #[test]
    fn a_long_last_line_of_bad_bytes_is_cut_at_a_character() {
        let dir = TempDir::new("console-bytes");
        let log = dir.path().join(CONSOLE_LOG);
        let mut bytes = b"guest panic: ".to_vec();
        bytes.extend(std::iter::repeat_n(0xFF, 2000));
        fs::write(&log, &bytes).unwrap();
        let tail = tail_of(&log, 4096);
        assert_eq!(
            tail.chars().count(),
            2013,
            "the limit counts the console's bytes, not the decoded text"
        );
        assert!(
            tail.starts_with("guest panic: ") && tail.ends_with('\u{FFFD}'),
            "{tail:?}"
        );
        fs::write(&log, "ab\r\n".repeat(2000)).unwrap();
        assert_eq!(
            tail_of(&log, 4096).matches("ab").count(),
            1024,
            "a CRLF console keeps its \\r inside the limit"
        );
        fs::write(&log, format!("first\n{}\nabc", "x".repeat(6000))).unwrap();
        let tail = tail_of(&log, 4096);
        assert_eq!(tail.len(), 4096, "an over-limit line keeps its end");
        assert!(
            tail.ends_with("\nabc") && tail.starts_with("xxx"),
            "{tail:?}"
        );
    }

    // TEST_SCENARIO: an earlier boot printed a Secret, the operator rotated it, and the runner restarted and so forgot the old value. The console still holds that boot. Starting the machine again empties it first, so no later tail can quote a value the runner no longer knows to redact.
    #[test]
    fn a_start_empties_the_console_an_earlier_boot_left() {
        let root = TempDir::new("clear");
        let (vm_dir, proc_root) = (root.path().join("m1"), root.path().join("proc"));
        fs::create_dir_all(&vm_dir).unwrap();
        fs::create_dir_all(&proc_root).unwrap();
        let (log, vmm) = (vm_dir.join(CONSOLE_LOG), vm_dir.join(VMM_LOG));
        fs::write(&log, "OPENAI_API_KEY=sk-live-withdrawn\n").unwrap();
        fs::write(
            &vmm,
            "[t ERROR init_or_kernel] OPENAI_API_KEY=sk-live-withdrawn\n",
        )
        .unwrap();
        crate::runtime::clear_for_start(
            "m1",
            &proc_root,
            &vm_dir,
            Vec::new(),
            crate::runtime::VMM_EXIT_WAIT,
        )
        .unwrap();
        assert_eq!(fs::read(&log).unwrap(), b"");
        assert_eq!(fs::read(&vmm).unwrap(), b"");
    }

    // TEST_SCENARIO: the console file is where smolvm points every machine's virtual console, and the size, the wait and both sentences reach the Agent's condition, which an operator reads and a runbook quotes. All of them are pinned as literals, and the sentence that joins a message to its tail is checked on the join itself.
    #[test]
    fn the_console_file_and_the_condition_wording_are_pinned() {
        assert_eq!(CONSOLE_LOG, "agent-console.log");
        assert_eq!(CONSOLE_TAIL_BYTES, 4096);
        assert_eq!(SLOW_BOOT_AFTER, Duration::from_secs(60));
        assert_eq!(
            SLOW_BOOT,
            "the guest is not answering its health check, and it was last asked to start more than 1m0s ago"
        );
        assert_eq!(
            with_console("boot failed", "last line"),
            "boot failed\nthe guest console ends:\nlast line"
        );
        assert_eq!(with_console("boot failed", ""), "boot failed");
    }
}
