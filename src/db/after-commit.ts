import { AsyncLocalStorage } from 'node:async_hooks';

const queues = new AsyncLocalStorage<(() => void)[]>();

/**
 * Runs `work` and then whatever was queued with `afterCommit` while it ran. `work` is one
 * transaction, so what was queued runs only if the transaction committed.
 */
export async function withAfterCommit<T>(work: () => Promise<T>): Promise<T> {
  const queue: (() => void)[] = [];
  const result = await queues.run(queue, work);
  for (const run of queue) {
    try {
      run();
    } catch {
      // Telling someone is best effort. The change itself is safe.
    }
  }
  return result;
}

/** Inside a transaction: after it commits. Anywhere else: now. */
export function afterCommit(run: () => void): void {
  const queue = queues.getStore();
  if (queue) queue.push(run);
  else run();
}
