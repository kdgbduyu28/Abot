/** Tiny observable for engine state, read in React with useSyncExternalStore. */
export class Store<T> {
  private listeners = new Set<() => void>();

  constructor(protected state: T) {}

  getSnapshot = (): T => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  protected set(patch: Partial<T>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }
}
