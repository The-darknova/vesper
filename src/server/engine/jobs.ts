/**
 * Tracks active asynchronous checker runs and task executions so users can cancel them cleanly.
 */
export class ExecutionJobRegistry {
  private readonly controllers = new Map<string, AbortController>();

  register(key: string): AbortController {
    const controller = new AbortController();
    this.controllers.set(key, controller);
    return controller;
  }

  getSignal(key: string): AbortSignal | undefined {
    return this.controllers.get(key)?.signal;
  }

  cancel(key: string): boolean {
    const controller = this.controllers.get(key);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  cancelAll(): void {
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
    this.controllers.clear();
  }

  isCancelled(key: string): boolean {
    return this.controllers.get(key)?.signal.aborted === true;
  }

  isActive(key: string): boolean {
    return this.controllers.has(key);
  }

  clear(key: string, controller?: AbortController): void {
    if (!controller || this.controllers.get(key) === controller) {
      this.controllers.delete(key);
    }
  }
}
