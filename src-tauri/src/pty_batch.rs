//! Output batching for ConPTY reads: small delay for smooth typing, byte cap for large output.

use std::sync::mpsc;
use std::time::{Duration, Instant};

/// Low latency flush window for small chunks; large bursts flush earlier at the byte cap.
pub const BATCH_DELAY: Duration = Duration::from_millis(4);
pub const BATCH_MAX_BYTES: usize = 48 * 1024;

/// Collect a burst of output into batches capped at `max_bytes` with at most `delay` wait.
///
/// The first chunk is already available when this is called. More ready chunks are pulled
/// until the byte cap is reached or the short deadline expires. Remaining bytes that do
/// not fit are returned in later batches, in order.
pub fn take_batch(
    rx: &mpsc::Receiver<Vec<u8>>,
    first: Vec<u8>,
    delay: Duration,
    max_bytes: usize,
) -> Vec<Vec<u8>> {
    let max_bytes = max_bytes.max(1);
    let mut batches: Vec<Vec<u8>> = Vec::new();
    let mut pending: Vec<u8> = first;
    let deadline = Instant::now() + delay;

    loop {
        // Emit full batches immediately; an overflow chunk is split without waiting.
        if pending.len() >= max_bytes {
            batches.push(pending.drain(..max_bytes).collect());
            continue;
        }
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        match rx.recv_timeout(deadline - now) {
            Ok(chunk) => {
                pending.extend_from_slice(&chunk);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => break,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                // Drain everything that is left in pending, then stop.
                while pending.len() >= max_bytes {
                    batches.push(pending.drain(..max_bytes).collect());
                }
                if !pending.is_empty() {
                    batches.push(pending);
                }
                return batches;
            }
        }
    }

    if !pending.is_empty() {
        batches.push(pending);
    }
    batches
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_keeps_order_and_respects_byte_cap() {
        let (tx, rx) = mpsc::channel();
        for byte in 1u8..=10 {
            tx.send(vec![byte; 4]).unwrap();
        }
        drop(tx);
        let batches = take_batch(&rx, vec![0u8; 4], Duration::from_millis(50), 16);
        let flat: Vec<u8> = batches.iter().flatten().copied().collect();
        assert_eq!(flat.len(), 44);
        assert!(batches.iter().all(|batch| batch.len() <= 16));
        assert!(batches.len() >= 3);
        let mut expected = vec![0u8; 4];
        for byte in 1u8..=10 {
            expected.extend(vec![byte; 4]);
        }
        assert_eq!(flat, expected);
    }

    #[test]
    fn batch_returns_single_small_chunk_without_waiting_for_more() {
        let (_tx, rx) = mpsc::channel();
        let batches = take_batch(
            &rx,
            b"hello".to_vec(),
            Duration::from_millis(2),
            BATCH_MAX_BYTES,
        );
        assert_eq!(batches, vec![b"hello".to_vec()]);
    }

    #[test]
    fn batch_splits_oversized_first_chunk() {
        let (_tx, rx) = mpsc::channel();
        let first = vec![7u8; 100];
        let batches = take_batch(&rx, first.clone(), Duration::from_millis(2), 30);
        let flat: Vec<u8> = batches.iter().flatten().copied().collect();
        assert_eq!(flat, first);
        assert_eq!(
            batches.iter().map(|b| b.len()).collect::<Vec<_>>(),
            vec![30, 30, 30, 10]
        );
    }
}
