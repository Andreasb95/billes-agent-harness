use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use crate::bridge::{BridgeConfig, BridgeError, HarnessBridge};

const MAX_BACKOFF: Duration = Duration::from_secs(30);

/// Restart policy for [`SupervisedBridge`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SupervisorConfig {
    /// Maximum number of automatic respawns permitted within `restart_window`.
    pub max_restarts_in_window: usize,
    /// Sliding time window used to count recent restarts.
    pub restart_window: Duration,
    /// Base delay for bounded exponential backoff between respawns.
    pub base_backoff: Duration,
}

impl Default for SupervisorConfig {
    fn default() -> Self {
        Self {
            max_restarts_in_window: 3,
            restart_window: Duration::from_secs(300),
            base_backoff: Duration::from_millis(500),
        }
    }
}

/// Supervises a [`HarnessBridge`] child process with bounded exponential backoff
/// restarts and automatic workspace re-synchronization.
pub struct SupervisedBridge {
    bridge_config: BridgeConfig,
    supervisor_config: SupervisorConfig,
    workspace_root: PathBuf,
    bridge: Arc<HarnessBridge>,
    restart_timestamps: Vec<Instant>,
    total_restarts: usize,
}

impl SupervisedBridge {
    /// Spawns an initial [`HarnessBridge`] wrapped in a supervisor with `supervisor_config`.
    pub fn spawn(
        bridge_config: BridgeConfig,
        supervisor_config: SupervisorConfig,
    ) -> Result<Self, BridgeError> {
        let workspace_root = bridge_config.workspace_root.clone();
        let bridge = Arc::new(HarnessBridge::spawn(bridge_config.clone())?);
        Ok(Self {
            bridge_config,
            supervisor_config,
            workspace_root,
            bridge,
            restart_timestamps: Vec::new(),
            total_restarts: 0,
        })
    }

    /// Spawns an initial [`HarnessBridge`] with [`SupervisorConfig::default()`].
    pub fn spawn_default(bridge_config: BridgeConfig) -> Result<Self, BridgeError> {
        Self::spawn(bridge_config, SupervisorConfig::default())
    }

    /// Returns a shared handle to the currently active [`HarnessBridge`].
    #[must_use]
    pub fn bridge(&self) -> Arc<HarnessBridge> {
        Arc::clone(&self.bridge)
    }

    /// Returns the active workspace root tracked by the supervisor.
    #[must_use]
    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    /// Returns the cumulative number of respawns performed by this supervisor.
    #[must_use]
    pub fn restart_count(&self) -> usize {
        self.total_restarts
    }

    /// Updates the tracked workspace root and forwards `set_workspace` to the active bridge.
    pub fn set_workspace(&mut self, workspace_root: impl Into<PathBuf>) -> Result<(), BridgeError> {
        let new_root = workspace_root.into();
        let root_str = new_root.to_string_lossy().into_owned();
        self.bridge.set_workspace(root_str)?;
        self.workspace_root = new_root.clone();
        self.bridge_config.workspace_root = new_root;
        Ok(())
    }

    /// Ensures the underlying bridge process is alive, respawning with bounded exponential
    /// backoff and re-syncing `workspace_root` if the previous process exited.
    pub fn ensure_alive(&mut self) -> Result<Arc<HarnessBridge>, BridgeError> {
        if self.bridge.is_alive() {
            return Ok(Arc::clone(&self.bridge));
        }

        let now = Instant::now();
        prune_restart_window(
            &mut self.restart_timestamps,
            now,
            self.supervisor_config.restart_window,
        );

        if self.restart_timestamps.len() >= self.supervisor_config.max_restarts_in_window {
            return Err(BridgeError::Remote(format!(
                "bridge exceeded max restarts ({}) within {:?}",
                self.supervisor_config.max_restarts_in_window,
                self.supervisor_config.restart_window
            )));
        }

        let backoff = compute_backoff(
            self.supervisor_config.base_backoff,
            self.restart_timestamps.len(),
        );
        if !backoff.is_zero() {
            thread::sleep(backoff);
        }

        self.bridge_config.workspace_root = self.workspace_root.clone();
        let new_bridge = Arc::new(HarnessBridge::spawn(self.bridge_config.clone())?);
        new_bridge.set_workspace(self.workspace_root.to_string_lossy().into_owned())?;

        self.restart_timestamps.push(Instant::now());
        self.total_restarts += 1;
        self.bridge = Arc::clone(&new_bridge);
        Ok(new_bridge)
    }
}

fn prune_restart_window(timestamps: &mut Vec<Instant>, now: Instant, window: Duration) {
    timestamps.retain(|ts| now.saturating_duration_since(*ts) <= window);
}

fn compute_backoff(base_backoff: Duration, attempt: usize) -> Duration {
    let shift = u32::try_from(attempt).unwrap_or(u32::MAX).min(4);
    let multiplier = 1u32.checked_shl(shift).unwrap_or(16);
    base_backoff.saturating_mul(multiplier).min(MAX_BACKOFF)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_supervisor_config_matches_expected_defaults() {
        let cfg = SupervisorConfig::default();
        assert_eq!(cfg.max_restarts_in_window, 3);
        assert_eq!(cfg.restart_window, Duration::from_secs(300));
        assert_eq!(cfg.base_backoff, Duration::from_millis(500));
    }

    #[test]
    fn compute_backoff_is_exponential_and_bounded() {
        let base = Duration::from_millis(500);
        assert_eq!(compute_backoff(base, 0), Duration::from_millis(500));
        assert_eq!(compute_backoff(base, 1), Duration::from_millis(1000));
        assert_eq!(compute_backoff(base, 2), Duration::from_millis(2000));
        assert_eq!(compute_backoff(base, 3), Duration::from_millis(4000));
        assert_eq!(compute_backoff(base, 4), Duration::from_millis(8000));
        assert_eq!(compute_backoff(base, 10), Duration::from_millis(8000));
        assert_eq!(compute_backoff(Duration::from_secs(10), 4), MAX_BACKOFF);
    }

    #[test]
    fn respawns_dead_bridge_and_enforces_restart_limit() {
        // Node script that stays alive briefly so set_workspace writes succeed, then exits.
        let bridge_cfg = BridgeConfig {
            program: "node".to_string(),
            base_args: vec![
                "-e".to_string(),
                "setTimeout(() => process.exit(0), 60);".to_string(),
            ],
            workspace_root: PathBuf::from("."),
            provider: None,
            model: None,
        };
        let sup_cfg = SupervisorConfig {
            max_restarts_in_window: 2,
            restart_window: Duration::from_secs(60),
            base_backoff: Duration::from_millis(10),
        };

        let mut supervisor =
            SupervisedBridge::spawn(bridge_cfg, sup_cfg).expect("initial supervised spawn");
        assert_eq!(supervisor.restart_count(), 0);

        let wait_until_dead = |bridge: &HarnessBridge| {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline && bridge.is_alive() {
                thread::sleep(Duration::from_millis(15));
            }
            assert!(!bridge.is_alive(), "test child should have exited");
        };

        // Wait for initial child to exit, then respawn #1
        wait_until_dead(&supervisor.bridge());
        let b1 = supervisor
            .ensure_alive()
            .expect("first respawn should succeed");
        assert_eq!(supervisor.restart_count(), 1);

        // Wait for child #1 to exit, then respawn #2
        wait_until_dead(&b1);
        let b2 = supervisor
            .ensure_alive()
            .expect("second respawn should succeed");
        assert_eq!(supervisor.restart_count(), 2);

        // Wait for child #2 to exit; third respawn exceeds max_restarts_in_window (2)
        wait_until_dead(&b2);
        let err = match supervisor.ensure_alive() {
            Err(err) => err,
            Ok(_) => panic!("third respawn should exceed max_restarts_in_window"),
        };
        assert!(
            matches!(err, BridgeError::Remote(ref msg) if msg.contains("exceeded max restarts")),
            "unexpected error: {err:?}"
        );
    }
}
