use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use anyhow::Context;

// UNIT_BOUNDARY_DESCRIPTION: the image cache directory as eviction and a boot read it: how an entry is named, what counts as one, and how the cache is trimmed to its budget. Exactly one process writes a cache directory — the node's image cache service, or the one runner that owns a claim — so nothing here coordinates with another writer. Runners on a node directory only read it, through a read-only mount.

// UNIT_BOUNDARY_DESCRIPTION: an unpack in progress, named apart from a finished entry and dot-prefixed so the entry pattern cannot match it — a half-written tree must never be counted as one a machine can boot.
pub const PARTIAL_PREFIX: &str = ".unpack-";

// UNIT_BOUNDARY_DESCRIPTION: the longest a single image fetch may run.
pub const PULL_TIMEOUT: Duration = Duration::from_secs(20 * 60);

// UNIT_BOUNDARY_DESCRIPTION: where an install with no registry once staged the `docker save` archive of an image: the staged tree's name with `.tar` after it. The runner boots no archive and refuses one it finds here, so the person who staged it by hand learns to restage it as a tree; eviction never counts one.
pub fn archive_path(image_dir: &Path, image: &str) -> PathBuf {
    let mut path = staged_path(image_dir, image).into_os_string();
    path.push(".tar");
    path.into()
}

// UNIT_BOUNDARY_DESCRIPTION: where an install with no registry stages an image as a tree, `rootfs` and the launch record: the reference with the three characters a path segment must not carry replaced by an underscore. This is what `image:stage-vm` makes, so both must replace the same characters.
pub fn staged_path(image_dir: &Path, image: &str) -> PathBuf {
    image_dir.join(image.replace(['/', ':', '@'], "_"))
}

// UNIT_BOUNDARY_DESCRIPTION: whether a string is a digest this cache can name an entry by: `sha256:` and 64 lower-case hex digits. Hand-written rather than a regex, and pinned by a test.
pub fn is_digest(digest: &str) -> bool {
    digest.strip_prefix("sha256:").is_some_and(|hex| {
        hex.len() == 64 && hex.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f'))
    })
}

// UNIT_BOUNDARY_DESCRIPTION: whether a name in the image directory is an entry: a digest with its colon replaced, so it is a single path segment.
pub fn is_digest_entry(name: &str) -> bool {
    name.strip_prefix("sha256_")
        .is_some_and(|hex| is_digest(&format!("sha256:{hex}")))
}

// UNIT_BOUNDARY_DESCRIPTION: the digest a reference names itself, if it names one this cache can key an entry by. A tag beside the digest is ignored, because the digest is what the registry serves.
pub fn pinned_digest(image: &str) -> Option<&str> {
    let (_, digest) = image.split_once('@')?;
    is_digest(digest).then_some(digest)
}

// UNIT_BOUNDARY_DESCRIPTION: a reference without its tag or digest, which a fetch by digest is addressed to. A colon before the last slash is a registry port and not a tag.
pub fn repository(image: &str) -> &str {
    let name = image.split_once('@').map_or(image, |(name, _)| name);
    match (name.rfind(':'), name.rfind('/')) {
        (Some(colon), Some(slash)) if colon > slash => &name[..colon],
        (Some(colon), None) => &name[..colon],
        _ => name,
    }
}

pub fn digest_path(image_dir: &Path, digest: &str) -> PathBuf {
    image_dir.join(digest.replacen(':', "_", 1))
}

// UNIT_BOUNDARY_DESCRIPTION: what a tree costs on the disk that holds it: the blocks every inode of it takes, its own directory included, rather than the lengths its files claim. An inode with a second link is counted once, whatever names it, and nothing is followed, so a symlink costs only itself. A tree the walk cannot finish has no weight it can be charged at, and one it half counted would be charged at less than it takes, so it reports what it could not read instead of the part it could.
pub fn dir_size(path: &Path) -> std::io::Result<u64> {
    fn walk(
        path: &Path,
        meta: &fs::Metadata,
        linked: &mut HashSet<(u64, u64)>,
    ) -> std::io::Result<u64> {
        let own = meta.blocks().saturating_mul(512);
        if !meta.is_dir() {
            let again = meta.nlink() > 1 && !linked.insert((meta.dev(), meta.ino()));
            return Ok(if again { 0 } else { own });
        }
        let mut sum = own;
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            let meta = entry.metadata()?;
            sum = sum.saturating_add(walk(&entry.path(), &meta, linked)?);
        }
        Ok(sum)
    }
    let meta = fs::symlink_metadata(path)?;
    walk(path, &meta, &mut HashSet::new())
}

// UNIT_BOUNDARY_DESCRIPTION: removes every scratch tree in the directory. The one writer calls this as it opens the cache, before it starts a fetch of its own, so any scratch tree there is one an earlier process was killed while filling. Those bytes are counted against no budget and chosen for no eviction, so nothing else would ever free them.
pub fn reclaim_scratch(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with(PARTIAL_PREFIX)
            || !entry.file_type().map(|k| k.is_dir()).unwrap_or(false)
        {
            continue;
        }
        if let Err(e) = fs::remove_dir_all(entry.path()) {
            tracing::warn!(path = %name, error = %e, "image cache: reclaiming what an interrupted fetch left behind");
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: removes every tree an earlier layout put inside a subdirectory of the directory the one writer owns: `<dir>/<something>/sha256_*`. The current layout is `<dir>/sha256_*` at the top, so a tree below a subdirectory is never one this cache serves, counts or evicts — no path it builds reaches one, and no budget is charged for it. It enters no entry directory and follows no symlink, so nothing inside a tree a machine boots is touched. Nothing above `dir` is touched either: the parent holds other installs' trees, which this writer may not delete, and the install's own trees a layout before this one left beside its directory stay an operator step, since nothing in a pod tells them from another install's.
pub fn reclaim_old_layout(dir: &Path) {
    let Ok(lay) = fs::read_dir(dir) else {
        return;
    };
    for entry in lay.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.')
            || is_digest_entry(&name)
            || !entry.file_type().map(|k| k.is_dir()).unwrap_or(false)
        {
            continue;
        }
        let Ok(trees) = fs::read_dir(entry.path()) else {
            continue;
        };
        for tree in trees.flatten() {
            let old = tree.file_name().to_string_lossy().into_owned();
            if !is_digest_entry(&old) || !tree.file_type().map(|k| k.is_dir()).unwrap_or(false) {
                continue;
            }
            if let Err(e) = fs::remove_dir_all(tree.path()) {
                tracing::warn!(path = %format!("{name}/{old}"), error = %e, "image cache: reclaiming a tree an earlier layout of this directory left behind");
            }
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: one entry as eviction sees it — where it is, the blocks its tree takes, and when it was written, which is the order entries are taken in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub path: PathBuf,
    pub size: u64,
    pub modified: SystemTime,
}

// UNIT_BOUNDARY_DESCRIPTION: the cache's entries, oldest write first, which is the order eviction takes them in. Each is measured by walking its tree. Anything not named like a digest entry is not an entry at all, which is how a scratch tree, a staged archive and the service's socket are passed over rather than deleted. A tree the walk cannot finish is an error and not a weight of zero: the cache cannot say what it holds until every one of its trees is weighed, so the caller retries the scan rather than counting a tree at nothing.
pub fn entries(dir: &Path) -> std::io::Result<Vec<Entry>> {
    let mut all = Vec::new();
    let read = match fs::read_dir(dir) {
        Ok(read) => read,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(all),
        Err(e) => return Err(e),
    };
    for entry in read {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) || !is_digest_entry(&name) {
            continue;
        }
        let Ok(modified) = entry.metadata().and_then(|meta| meta.modified()) else {
            continue;
        };
        all.push(Entry {
            size: dir_size(&entry.path())?,
            modified,
            path: entry.path(),
        });
    }
    all.sort_by_key(|entry| entry.modified);
    Ok(all)
}

// UNIT_BOUNDARY_DESCRIPTION: chooses entries oldest-first until the cache would be inside its budget, sparing anything held. It only chooses: the caller deletes, outside any lock a resolve or a hold waits on. A budget of zero or less evicts nothing, because a cache is refused rather than opened without one. Going over budget is the outcome when everything left is held: an image a machine is running is never freed to make room, and the caller reports it rather than taking one.
pub fn choose(
    mut all: Vec<Entry>,
    keep: Option<&Path>,
    budget: i64,
    in_use: &BTreeSet<PathBuf>,
) -> Vec<Entry> {
    if budget <= 0 {
        return Vec::new();
    }
    all.sort_by_key(|entry| entry.modified);
    let mut used: u64 = all.iter().map(|entry| entry.size).sum();
    let mut chosen = Vec::new();
    for entry in all {
        if used <= budget as u64 {
            break;
        }
        if Some(entry.path.as_path()) == keep || in_use.contains(&entry.path) {
            continue;
        }
        used = used.saturating_sub(entry.size);
        chosen.push(entry);
    }
    chosen
}

// UNIT_BOUNDARY_DESCRIPTION: the digest an entry's directory is named for.
pub fn entry_digest(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    is_digest_entry(name).then(|| name.replacen('_', ":", 1))
}

// UNIT_BOUNDARY_DESCRIPTION: the entry directory a tree is shaped like, and the digest naming it, whatever root it is under: a `rootfs` inside a digest-named directory. A staged tree's own name is never shaped so, since a reference that would turn into a digest entry's name is refused, but its `rootfs` may link into a tree that is: the shape says which entry a tree would be, never that the cache staged it.
fn entry_shape(rootfs: &Path) -> Option<(&Path, String)> {
    if rootfs
        .file_name()
        .is_none_or(|name| name != crate::imagecache::ROOTFS_DIR)
    {
        return None;
    }
    let entry = rootfs.parent()?;
    entry_digest(entry).map(|digest| (entry, digest))
}

// UNIT_BOUNDARY_DESCRIPTION: the digest of the entry a tree is shaped like, when it is one at all. A tree of that shape the runner's own cache no longer holds is an entry of a cache whose directory moved, or the target of a staged tree's `rootfs` link: which of the two it is, is the machine's own record, not the path.
pub fn entry_shaped(rootfs: &Path) -> Option<String> {
    entry_shape(rootfs).map(|(_, digest)| digest)
}

// UNIT_BOUNDARY_DESCRIPTION: the cache entry a tree belongs to, when the tree is this cache's: the directory and the digest that names it, read from the layout alone, so the tree itself need not be there and an entry that lost its `rootfs` is still the entry it names. Never a file the entry holds: an eviction renames the whole entry away, and a tree under another root, or under a directory named like an entry elsewhere, is not this cache's. The two roots are compared as they resolve, since a record names the path a start resolved and the cache root may be configured through a symlink: a configured cache root that differs from the tree's and fails to resolve is an error, since nothing can be told about any tree then, while the tree's own root failing to resolve is no entry of this cache's rather than an error. Two root paths that read alike are taken for one root without resolving either, so a tree under a root that no longer exists is still the entry of that root's cache.
pub fn entry_of(rootfs: &Path, cache_root: &Path) -> anyhow::Result<Option<(PathBuf, String)>> {
    let Some((entry, digest)) = entry_shape(rootfs) else {
        return Ok(None);
    };
    let Some(root) = entry.parent() else {
        return Ok(None);
    };
    let same = if root == cache_root {
        true
    } else {
        let cache_canon = cache_root
            .canonicalize()
            .with_context(|| format!("resolving the image cache root {}", cache_root.display()))?;
        match root.canonicalize() {
            Ok(root_canon) if root_canon == cache_canon => true,
            Ok(_) => crate::files::same_dir(root, &cache_canon),
            Err(_) => return Ok(None),
        }
    };
    Ok(same.then(|| (entry.to_path_buf(), digest)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testdir::TempDir;

    // TEST_SCENARIO: an install with no registry stages each image under a name `image:stage-vm` makes by replacing the three characters a reference carries that a path segment cannot, and an archive staged by hand carries that name with `.tar`. The runner has to look for the same names, or it finds no tree to boot and no archive to refuse.
    #[test]
    fn a_staged_image_is_named_after_its_reference() {
        let dir = Path::new("/images");
        assert_eq!(
            archive_path(dir, "quay.io/dam-agents/agent:1.2.3"),
            dir.join("quay.io_dam-agents_agent_1.2.3.tar")
        );
        assert_eq!(
            archive_path(dir, "quay.io/x@sha256:abc"),
            dir.join("quay.io_x_sha256_abc.tar")
        );
    }

    // TEST_SCENARIO: a tree is weighed by the blocks its inodes take, not by the lengths its files claim: a filesystem allocates a whole block for a file smaller than one, so the blocks a tree takes exceed the bytes it holds and the cache's budget, ceiling and disk reserve all count the disk. The tree's own directory is counted at the blocks it reports, which is some blocks on ext4 and none on tmpfs, and a hardlinked file counts once however many names reach it while a symlink costs only itself, so the link points at a file outside the tree that the walk would otherwise add. The hardlinked file holds more than a block's worth of bytes, so a filesystem that keeps small files inside their inodes still allocates for it, and a weight that counted lengths instead of blocks could not match it.
    #[test]
    fn a_tree_weighs_its_blocks_with_its_own_directory_and_a_hardlink_once() {
        let dir = TempDir::new("weigh");
        let outside = dir.path().join("outside");
        fs::write(&outside, vec![0u8; 8192]).unwrap();
        let tree = dir.path().join("tree");
        let subdir = tree.join("sub");
        fs::create_dir_all(&subdir).unwrap();
        let file = subdir.join("file");
        fs::write(&file, vec![0u8; 8193]).unwrap();
        fs::hard_link(&file, subdir.join("link")).unwrap();
        let symlink = tree.join("symlink");
        std::os::unix::fs::symlink(&outside, &symlink).unwrap();

        let blocks = |path: &Path| fs::symlink_metadata(path).unwrap().blocks() * 512;
        let expected = blocks(&tree) + blocks(&subdir) + blocks(&file) + blocks(&symlink);
        let twice = blocks(&tree) + blocks(&subdir) + blocks(&file) * 2 + blocks(&symlink);

        assert_eq!(dir_size(&tree).unwrap(), expected);
        assert!(
            twice > expected,
            "this filesystem allocates nothing for a file's second name, so counting a hardlink once proves nothing here"
        );
        assert!(
            blocks(&outside) > 0,
            "this filesystem allocates nothing for a file outside the tree, so following a symlink would prove nothing here"
        );
    }

    // TEST_SCENARIO: a walk that cannot read part of a tree has counted only the part it could, and a weight is what a finished tree is charged: it reports what it could not read rather than letting the tree be charged at less than it takes. An image may hold a directory a person cannot read; the tree is made unreadable by its mode, so the test holds only where the mode keeps this process out.
    #[test]
    fn a_tree_the_walk_cannot_finish_reports_it() {
        use std::os::unix::fs::PermissionsExt;
        if !crate::testdir::mode_keeps_out_the_process() {
            return;
        }
        let dir = TempDir::new("weigh-refused");
        let tree = dir.path().join("tree");
        let hidden = tree.join("hidden");
        fs::create_dir_all(&hidden).unwrap();
        fs::write(hidden.join("file"), b"x").unwrap();
        fs::set_permissions(&hidden, fs::Permissions::from_mode(0o000)).unwrap();

        let refused = dir_size(&tree);

        fs::set_permissions(&hidden, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(
            refused.is_err(),
            "a tree the walk could not finish was weighed at the part it could read"
        );
    }

    // TEST_SCENARIO: eviction takes the oldest write first and stops as soon as the cache is inside its budget, and it never takes an entry something holds — which is the whole safety property, because an unpacked image is the root filesystem of every machine running it. Nothing that is not named like an entry is counted or taken, such as a staged archive.
    #[test]
    fn eviction_takes_the_oldest_unheld_entries_until_it_is_inside_the_budget() {
        let dir = TempDir::new("cache");
        let oldest = entry_of(dir.path(), &entry_name('a'), 1024, Duration::from_secs(300));
        let held = entry_of(dir.path(), &entry_name('b'), 1024, Duration::from_secs(200));
        let newest = entry_of(dir.path(), &entry_name('c'), 1024, Duration::from_secs(100));
        let archive = archive_path(dir.path(), "quay.io/x/vm:1");
        fs::write(&archive, vec![0u8; 4096]).unwrap();

        let in_use = [held.clone()].into_iter().collect::<BTreeSet<_>>();
        let found = entries(dir.path()).expect("every tree is weighed");
        assert_eq!(found.len(), 3, "a staged archive is not an entry");
        let chosen = choose(found.clone(), None, (found[0].size * 2) as i64, &in_use);

        assert_eq!(
            chosen.into_iter().map(|e| e.path).collect::<Vec<_>>(),
            vec![oldest.clone()],
            "the oldest write goes first, only until it fits, and never one a machine is running from"
        );
        assert!(
            oldest.exists() && newest.exists(),
            "choosing deletes nothing"
        );
        assert_eq!(
            entry_digest(&oldest).as_deref(),
            Some(format!("sha256:{}", "a".repeat(64)).as_str())
        );
    }

    // TEST_SCENARIO: when everything left is held there is nothing to take, and the cache stays over its budget rather than freeing a running machine's filesystem. Going over is the reported outcome; taking one is not an outcome at all.
    #[test]
    fn eviction_goes_over_budget_rather_than_take_a_held_entry() {
        let dir = TempDir::new("cache");
        let held = entry_of(dir.path(), &entry_name('a'), 4096, Duration::from_secs(300));
        let in_use = [held.clone()].into_iter().collect::<BTreeSet<_>>();

        assert!(choose(
            entries(dir.path()).expect("every tree is weighed"),
            None,
            1,
            &in_use
        )
        .is_empty());
    }

    // TEST_SCENARIO: a scratch tree is invisible to the budget and to eviction, so the one writer removes every one it finds when it opens the cache. It is the only writer, so any scratch tree there belongs to a process that is gone. Finished entries stay.
    #[test]
    fn opening_the_cache_reclaims_every_scratch_tree() {
        let dir = TempDir::new("cache");
        let abandoned = entry_of(
            dir.path(),
            ".unpack-abandoned",
            4096,
            Duration::from_secs(1),
        );
        let kept = entry_of(dir.path(), &entry_name('a'), 16, Duration::from_secs(1));

        reclaim_scratch(dir.path());

        assert!(!abandoned.exists());
        assert!(kept.exists());
    }

    // TEST_SCENARIO: a tree an earlier layout nested under a subdirectory of the directory is unreachable by every path this cache builds, so it is charged to no budget and evicted by no trim; the one writer removes it when it opens. The entries at the top of the directory are untouched, because those are the trees machines boot, and so is anything outside the directory or reached through a symlink.
    #[test]
    fn opening_the_cache_reclaims_the_trees_an_earlier_layout_nested() {
        let root = TempDir::new("cache");
        let dir = root.path().join("images");
        let nested = dir.join("old-layout");
        fs::create_dir_all(&nested).unwrap();
        let stale = entry_of(&nested, &entry_name('a'), 4096, Duration::from_secs(1));
        let kept = entry_of(&dir, &entry_name('b'), 16, Duration::from_secs(1));
        let inside = kept.join("guest").join(entry_name('c'));
        fs::create_dir_all(&inside).unwrap();
        let outside = entry_of(root.path(), &entry_name('d'), 16, Duration::from_secs(1));
        let linked = root.path().join("elsewhere");
        fs::create_dir_all(&linked).unwrap();
        let through_link = entry_of(&linked, &entry_name('e'), 16, Duration::from_secs(1));
        std::os::unix::fs::symlink(&linked, dir.join("old-link")).unwrap();

        reclaim_old_layout(&dir);

        assert!(
            !stale.exists(),
            "a nested tree an earlier layout left is not freed"
        );
        assert!(kept.exists(), "a tree a machine may be booting was removed");
        assert!(inside.exists(), "a tree inside an entry was walked into");
        assert!(nested.exists(), "the pass removes trees, not directories");
        assert!(
            outside.exists() && !dir.join(entry_name('d')).exists(),
            "the pass reached outside the directory it was given"
        );
        assert!(
            through_link.exists(),
            "the pass followed a symlink out of the directory"
        );
    }

    const DIGEST: &str = "sha256:1111111111111111111111111111111111111111111111111111111111111111";

    fn entry_name(hex: char) -> String {
        format!("sha256_{}", hex.to_string().repeat(64))
    }

    // TEST_SCENARIO: an entry is the cache's by its layout: a digest-named directory directly under the cache root, and the tree inside it named `rootfs`. A recorded `local-dir:` of another name in such a directory — a stager's `unpacked` — is not an entry's tree and is not even shaped like one, and a tree under another root is not this cache's although it is still shaped like an entry. The cache root this cannot resolve is an error, never a tree of another cache's; a tree whose own root is gone is no entry of this cache's at all.
    #[test]
    fn only_a_rootfs_under_the_cache_root_is_an_entry() {
        let root = TempDir::new("entry-of");
        let images = root.path().join("images");
        let entry = images.join(format!("sha256_{}", "a".repeat(64)));
        fs::create_dir_all(&entry).unwrap();
        let digest = format!("sha256:{}", "a".repeat(64));
        assert_eq!(
            crate::cache::entry_of(&entry.join(crate::imagecache::ROOTFS_DIR), &images).unwrap(),
            Some((entry.clone(), digest.clone()))
        );
        assert_eq!(
            crate::cache::entry_of(&entry.join("unpacked"), &images).unwrap(),
            None
        );
        assert_eq!(
            crate::cache::entry_of(&entry.join(crate::imagecache::ROOTFS_DIR), root.path())
                .unwrap(),
            None,
            "a tree under another root is not this cache's"
        );

        let dangling = root.path().join("link");
        std::os::unix::fs::symlink(root.path().join("gone"), &dangling).unwrap();
        assert!(
            crate::cache::entry_of(&entry.join(crate::imagecache::ROOTFS_DIR), &dangling).is_err(),
            "a root that cannot be resolved must not read as another cache's"
        );

        let moved = root.path().join("old").join(entry.file_name().unwrap());
        assert_eq!(
            crate::cache::entry_of(&moved.join(crate::imagecache::ROOTFS_DIR), &images).unwrap(),
            None,
            "a tree whose own root is gone is not an entry of this cache's"
        );
        let notdir = root.path().join("notdir");
        fs::write(&notdir, b"").unwrap();
        assert_eq!(
            crate::cache::entry_of(
                &notdir
                    .join(entry.file_name().unwrap())
                    .join(crate::imagecache::ROOTFS_DIR),
                &images
            )
            .unwrap(),
            None,
            "a candidate root this cannot resolve is no entry of this cache's, never an error"
        );
        assert_eq!(
            crate::cache::entry_shaped(&moved.join(crate::imagecache::ROOTFS_DIR)).as_deref(),
            Some(digest.as_str()),
            "a tree left under an old cache root is still shaped like an entry"
        );
    }

    // TEST_SCENARIO: a digest entry is the digest with its one colon replaced, so it is a single path segment. The runner builds the path from its own mount of the directory, so both sides must build the same name.
    #[test]
    fn a_digest_names_one_entry() {
        let dir = Path::new("/images");
        assert_eq!(
            digest_path(dir, DIGEST),
            dir.join(format!("sha256_{}", "1".repeat(64)))
        );
    }

    // TEST_SCENARIO: the matchers for a digest and for a digest entry decide what is booted and what is evicted. A digest with upper-case hex, another algorithm or the wrong length is not one this cache names an entry by, and nothing else in the directory is an entry.
    #[test]
    fn only_a_sha256_digest_names_an_entry() {
        assert!(is_digest(DIGEST));
        assert!(!is_digest(&DIGEST.to_uppercase()));
        assert!(!is_digest("sha512:abc"));
        assert!(!is_digest(&DIGEST[..70]));
        assert!(is_digest_entry(&entry_name('a')));
        assert!(!is_digest_entry(".cache.sock"));
        assert!(!is_digest_entry(".unpack-1"));
        assert!(!is_digest_entry("quay.io_x_vm_1.tar"));

        assert_eq!(
            pinned_digest(&format!("quay.io/x/vm@{DIGEST}")),
            Some(DIGEST)
        );
        assert_eq!(
            pinned_digest(&format!("quay.io/x/vm:1@{DIGEST}")),
            Some(DIGEST)
        );
        assert_eq!(pinned_digest("quay.io/x/vm:1"), None);
        assert_eq!(repository("quay.io/x/vm:1"), "quay.io/x/vm");
        assert_eq!(
            repository(&format!("quay.io/x/vm@{DIGEST}")),
            "quay.io/x/vm"
        );
        assert_eq!(repository("localhost:5000/vm:1"), "localhost:5000/vm");
        assert_eq!(repository("localhost:5000/vm"), "localhost:5000/vm");
        assert_eq!(repository("vm:1"), "vm");
    }

    fn entry_of(dir: &Path, name: &str, bytes: usize, age: Duration) -> PathBuf {
        let path = dir.join(name);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("rootfs"), vec![0u8; bytes]).unwrap();
        fs::File::open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - age)
            .unwrap();
        path
    }
}
