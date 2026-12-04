use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Context;
use clap::Parser;
use tokio_util::sync::CancellationToken;
use vm_runner::cacheapi;
use vm_runner::imagecache::{node_fetch_ceiling, CacheConfig, ImageCache, HOLD_LEASE, REF_FRESH};
use vm_runner::preload::{self, parse_duration, parse_quantity};
use vm_runner::release::relabel;

// UNIT_BOUNDARY_DESCRIPTION: the flags the chart's DaemonSet sets: where the node's cache directory is mounted and the socket in it runners reach this service on, the budget, the harness images to preload and how often, and the directory the install's default pull Secrets are mounted in when it names any.
#[derive(Parser, Debug)]
#[command(
    name = "vm-image-cache",
    about = "The only writer of a node's VM image cache: fetches, preloads and evicts for every runner of the install on the node"
)]
struct Args {
    #[arg(long = "image-dir", default_value = "/var/lib/platform/images")]
    image_dir: PathBuf,
    #[arg(long, default_value = "/var/lib/platform/images/.cache.sock")]
    socket: PathBuf,
    #[arg(long = "image-budget", default_value = "")]
    image_budget: String,
    // UNIT_BOUNDARY_DESCRIPTION: the share of the cache directory's filesystem, in percent, that a fetch must leave free: above the kubelet's hard-eviction threshold for that filesystem, so the cache alone never takes the node into DiskPressure.
    #[arg(long = "min-free-percent", default_value_t = 20, value_parser = clap::value_parser!(u64).range(0..100))]
    min_free_percent: u64,
    #[arg(long, default_value = "")]
    images: String,
    #[arg(long, default_value = "5m")]
    interval: String,
    // UNIT_BOUNDARY_DESCRIPTION: the projected volume of the install's default agent pull Secrets, one directory per Secret in list order. Empty preloads anonymously.
    #[arg(long = "pull-secret-dir", default_value = "")]
    pull_secret_dir: String,
    // UNIT_BOUNDARY_DESCRIPTION: the SELinux context to put on the cache directory before anything is written there, on a host that confines its containers: the directory the kubelet creates for a hostPath carries the host's own label, which a confined runner may not read, and every tree unpacked below it inherits the label this sets. Empty leaves the label alone.
    #[arg(long = "selinux-label", default_value = "")]
    selinux_label: String,
    // UNIT_BOUNDARY_DESCRIPTION: the readiness probe: exits zero only when the socket accepts a connection, which a socket file an earlier container left on the hostPath does not.
    #[arg(long)]
    probe: bool,
}

fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().json().init();
    let args = Args::parse();
    if args.probe {
        std::os::unix::net::UnixStream::connect(&args.socket)
            .with_context(|| format!("connecting to {}", args.socket.display()))?;
        return Ok(());
    }
    let budget = parse_quantity(&args.image_budget)
        .ok()
        .filter(|b| *b > 0)
        .ok_or_else(|| {
            anyhow::anyhow!(
                "--image-budget must be a positive quantity, got {:?}",
                args.image_budget
            )
        })?;
    let every = parse_duration(&args.interval)?;
    anyhow::ensure!(!every.is_zero(), "--interval must be positive");
    // UNIT_BOUNDARY_DESCRIPTION: the cache directory is closed to every host uid but root. Its trees keep the setuid binaries their images carry, which a guest's own kernel honours, and a hostPath takes no nosuid mount option, so a mode is what keeps an unprivileged process on the node — a runner that a guest escaped from included — from running one of them as root on the host. Runners still read it as root through their idmapped mount.
    {
        use std::os::unix::fs::PermissionsExt;
        let dir = args.image_dir.display();
        std::fs::create_dir_all(&args.image_dir)
            .with_context(|| format!("creating the cache directory {dir}"))?;
        if !args.selinux_label.is_empty() {
            relabel(&args.image_dir, &args.selinux_label).with_context(|| {
                format!("labelling the cache directory {dir} {}", args.selinux_label)
            })?;
        }
        std::fs::set_permissions(&args.image_dir, std::fs::Permissions::from_mode(0o700))
            .with_context(|| format!("setting the mode of the cache directory {dir}"))?;
    }
    let images: Vec<String> = args
        .images
        .split(',')
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .map(str::to_string)
        .collect();
    let secrets = (!args.pull_secret_dir.is_empty()).then(|| PathBuf::from(&args.pull_secret_dir));
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(async move {
            let lifetime = CancellationToken::new();
            let cache = Arc::new(ImageCache::open(CacheConfig {
                dir: args.image_dir.clone(),
                budget,
                crane: "crane".to_string(),
                pins: images.clone(),
                lifetime: lifetime.clone(),
                ref_fresh: REF_FRESH,
                hold_lease: HOLD_LEASE,
                hold_grace: HOLD_LEASE,
                fetch_ceiling: node_fetch_ceiling(budget),
                min_free_percent: args.min_free_percent,
            }));
            tracing::info!(image_dir = %args.image_dir.display(), socket = %args.socket.display(), images = images.len(), pull_secrets = secrets.is_some(), interval = %args.interval, "VM image cache serving");
            let preloading = tokio::spawn(preload::run(
                cache.clone(),
                every,
                secrets,
                lifetime.clone(),
            ));
            let stop = lifetime.clone();
            let mut serving = tokio::spawn({
                let socket = args.socket.clone();
                let cache = cache.clone();
                async move {
                    cacheapi::serve(&socket, cache, async move { stop.cancelled().await }).await
                }
            });
            let mut term =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
            // UNIT_BOUNDARY_DESCRIPTION: a server that stops on its own leaves nothing answering the socket, so the process exits with an error and the kubelet restarts it, rather than living on as a pod that reads Ready and serves nothing.
            let ended = tokio::select! {
                _ = term.recv() => None,
                _ = tokio::signal::ctrl_c() => None,
                served = &mut serving => Some(served),
            };
            let unasked = ended.is_some();
            lifetime.cancel();
            let _ = preloading.await;
            let served = match ended {
                Some(served) => served,
                None => serving.await,
            }?;
            tokio::task::spawn_blocking(move || cache.flush()).await?;
            served?;
            anyhow::ensure!(!unasked, "the socket stopped serving before a signal asked it to");
            anyhow::Ok(())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    // TEST_SCENARIO: the chart's DaemonSet sets this binary's flags in a template, and a flag the binary does not know is a pod that exits on start on every node. Every `--flag` the template can pass is read from the template itself and must be one this binary defines, the socket it names must be the one the controller tells every runner to dial, and the label it sets on OpenShift must be a whole SELinux context, since setxattr refuses a partial one.
    #[test]
    fn every_flag_the_chart_passes_is_known() {
        use clap::CommandFactory;
        let path = "../../helm/templates/controller/vm-image-cache.yaml";
        let template = std::fs::read_to_string(path).unwrap_or_else(|e| {
            panic!("the chart renders this service's DaemonSet from {path}: {e}")
        });
        let passed: Vec<(&str, &str)> = template
            .lines()
            .filter_map(|line| line.trim().strip_prefix("- --"))
            .map(|rest| rest.split_once('=').unwrap_or((rest, "")))
            .collect();
        let names: Vec<&str> = passed.iter().map(|(name, _)| *name).collect();
        for expected in [
            "image-dir",
            "socket",
            "min-free-percent",
            "images",
            "pull-secret-dir",
            "selinux-label",
        ] {
            assert!(names.contains(&expected), "{names:?}");
        }
        let label = passed
            .iter()
            .find(|(name, _)| *name == "selinux-label")
            .map(|(_, value)| *value)
            .unwrap();
        assert_eq!(
            label.split(':').count(),
            4,
            "an SELinux context is user:role:type:level, got {label:?}"
        );
        let command = Args::command();
        for flag in &names {
            assert!(
                command.get_arguments().any(|a| a.get_long() == Some(flag)),
                "the chart passes --{flag}, which this binary does not define"
            );
        }
        assert!(
            passed.contains(&("socket", "/var/lib/platform/images/.cache.sock")),
            "{passed:?}"
        );
    }
}
