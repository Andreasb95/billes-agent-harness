use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use crate::bridge::{BridgeError, HarnessBridge};
use crate::host_api::HostApiHandler;
use crate::protocol::BridgeEvent;

const EVENT_LOOP_POLL_INTERVAL: Duration = Duration::from_millis(50);

type Subscribers = Arc<Mutex<Vec<mpsc::Sender<BridgeEvent>>>>;

/// Background event dispatcher for [`HarnessBridge`].
///
/// Owns the bridge's single `mpsc::Receiver<BridgeEvent>`, automatically routes
/// incoming `BridgeEvent::HostRequest` frames to an optional [`HostApiHandler`],
/// and fans out every event to any number of registered subscribers.
pub struct BridgeEventLoop {
    subscribers: Subscribers,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl BridgeEventLoop {
    /// Starts the background dispatcher thread for `bridge`.
    ///
    /// Fails if `bridge.take_event_receiver()` was already called elsewhere.
    pub fn start(
        bridge: Arc<HarnessBridge>,
        host_handler: Option<Arc<dyn HostApiHandler + Send + Sync>>,
    ) -> Result<Self, BridgeError> {
        let rx = bridge.take_event_receiver().ok_or_else(|| {
            BridgeError::Remote("bridge event receiver was already taken".to_string())
        })?;

        Ok(Self::start_with_receiver(rx, move |event| {
            if let (
                Some(handler),
                BridgeEvent::HostRequest {
                    request_id,
                    method,
                    params,
                },
            ) = (host_handler.as_ref(), event)
            {
                let _ = bridge.dispatch_host_request(
                    handler.as_ref(),
                    request_id,
                    method,
                    params.clone(),
                );
            }
        }))
    }

    fn start_with_receiver<F>(rx: mpsc::Receiver<BridgeEvent>, on_event: F) -> Self
    where
        F: Fn(&BridgeEvent) + Send + 'static,
    {
        let subscribers: Subscribers = Arc::new(Mutex::new(Vec::new()));
        let subscribers_clone = Arc::clone(&subscribers);
        let stop = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&stop);

        let worker = thread::spawn(move || loop {
            if stop_clone.load(Ordering::Acquire) {
                break;
            }
            match rx.recv_timeout(EVENT_LOOP_POLL_INTERVAL) {
                Ok(event) => {
                    on_event(&event);
                    fan_out_event(&subscribers_clone, &event);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        });

        Self {
            subscribers,
            stop,
            worker: Some(worker),
        }
    }

    /// Registers a new subscriber channel that receives clones of all subsequent bridge events.
    ///
    /// Dropping the returned receiver causes the channel to be pruned automatically on the next
    /// dispatched event.
    #[must_use]
    pub fn subscribe(&self) -> mpsc::Receiver<BridgeEvent> {
        let (tx, rx) = mpsc::channel();
        if let Ok(mut subs) = self.subscribers.lock() {
            subs.push(tx);
        }
        rx
    }

    /// Returns the number of currently registered subscriber channels.
    #[must_use]
    pub fn subscriber_count(&self) -> usize {
        self.subscribers.lock().map(|subs| subs.len()).unwrap_or(0)
    }
}

impl Drop for BridgeEventLoop {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

fn fan_out_event(subscribers: &Subscribers, event: &BridgeEvent) {
    if let Ok(mut subs) = subscribers.lock() {
        subs.retain(|tx| tx.send(event.clone()).is_ok());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_api::{dispatch_host_api_call, FsReadParams, FsReadResult};
    use serde_json::json;

    struct MockHostHandler;
    impl HostApiHandler for MockHostHandler {
        fn fs_read(&self, params: FsReadParams) -> Result<FsReadResult, String> {
            Ok(FsReadResult {
                content: format!("read:{}", params.path),
                dirty: false,
                ..Default::default()
            })
        }
    }

    #[test]
    fn fans_out_events_and_prunes_closed_subscribers() {
        let (tx, rx) = mpsc::channel();
        let event_loop = BridgeEventLoop::start_with_receiver(rx, |_| {});

        let sub1 = event_loop.subscribe();
        let sub2 = event_loop.subscribe();
        assert_eq!(event_loop.subscriber_count(), 2);

        tx.send(BridgeEvent::Status {
            message: "Planning".to_string(),
            stage_index: 1,
        })
        .expect("send first event");

        let ev1 = sub1
            .recv_timeout(Duration::from_secs(2))
            .expect("sub1 should receive first event");
        let ev2 = sub2
            .recv_timeout(Duration::from_secs(2))
            .expect("sub2 should receive first event");
        assert!(matches!(ev1, BridgeEvent::Status { stage_index: 1, .. }));
        assert!(matches!(ev2, BridgeEvent::Status { stage_index: 1, .. }));

        // Drop sub2 and send another event; sub2 should be pruned cleanly.
        drop(sub2);
        tx.send(BridgeEvent::Markdown {
            chunk: "hello".to_string(),
        })
        .expect("send second event");

        let ev_next = sub1
            .recv_timeout(Duration::from_secs(2))
            .expect("sub1 should receive second event");
        assert!(matches!(ev_next, BridgeEvent::Markdown { ref chunk } if chunk == "hello"));
        assert_eq!(event_loop.subscriber_count(), 1);

        drop(tx);
        drop(event_loop);
    }

    #[test]
    fn dispatches_host_requests_to_handler() {
        let (tx, rx) = mpsc::channel();
        let (host_out_tx, host_out_rx) = mpsc::channel();
        let handler: Arc<dyn HostApiHandler + Send + Sync> = Arc::new(MockHostHandler);

        let event_loop = BridgeEventLoop::start_with_receiver(rx, move |event| {
            if let BridgeEvent::HostRequest {
                request_id,
                method,
                params,
            } = event
            {
                let res = dispatch_host_api_call(handler.as_ref(), method, params.clone());
                let _ = host_out_tx.send((request_id.clone(), res));
            }
        });

        let sub = event_loop.subscribe();

        tx.send(BridgeEvent::HostRequest {
            request_id: "host-1".to_string(),
            method: "fs/read".to_string(),
            params: json!({ "path": "AccountService.cls" }),
        })
        .expect("send host request");

        let (req_id, outcome) = host_out_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("handler should be invoked");
        assert_eq!(req_id, "host-1");
        let val = outcome.expect("fs/read should succeed");
        assert_eq!(val["content"], "read:AccountService.cls");

        // Subscribers also receive the HostRequest event for observability.
        let observed = sub
            .recv_timeout(Duration::from_secs(2))
            .expect("subscriber should observe host request");
        assert!(matches!(
            observed,
            BridgeEvent::HostRequest { ref request_id, .. } if request_id == "host-1"
        ));
    }
}
