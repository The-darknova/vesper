/**
 * Per-repository async mutex ensuring concurrent checker scans, worker executions,
 * and final publish operations never collide on the same git checkout.
 */
export class RepoLockManager {
  private readonly queues = new Map<string, Promise<void>>();

  async withRepoLock<T>(repoId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(repoId) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const chained = previous.then(() => current);
    this.queues.set(repoId, chained);

    await previous;
    try {
      return await fn();
    } finally {
      releaseCurrent();
      if (this.queues.get(repoId) === chained) {
        this.queues.delete(repoId);
      }
    }
  }

  isLocked(repoId: string): boolean {
    return this.queues.has(repoId);
  }
}
