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

  cancel(key: string): boolean {
    const controller = this.controllers.get(key);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  isCancelled(key: string): boolean {
    return this.controllers.get(key)?.signal.aborted === true;
  }

  isActive(key: string): boolean {
    return this.controllers.has(key);
  }

  clear(key: string): void {
    this.controllers.delete(key);
  }
}
