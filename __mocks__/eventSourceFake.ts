/**
 * An in-memory stand-in for `EventSource`, which happy-dom does not implement.
 *
 * Only what the connection layer relies on: the URL it was opened with, `readyState` flipping to
 * CLOSED on `close()`, and listeners that a test can fire by hand. Real reconnection is the
 * browser's job and is not modelled — that is the whole reason the transport is SSE.
 */
interface FakeEvent {
  data: string;
  type: string;
}

export class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  readyState = FakeEventSource.CONNECTING;
  readonly url: string;

  // What `emit` below actually hands a listener, which is the pair of fields the code under test reads off an
  // EventSource event. Naming it means a listener reaching for a third field is a type error here.
  private readonly listeners = new Map<string, ((event: FakeEvent) => void)[]>();

  constructor(url: string) {
    this.url = url;
    opened.push(this);
  }

  addEventListener(type: string, listener: (event: FakeEvent) => void): void {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]);
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }

  // Fire a listener the way the browser would. `data` is only meaningful for `message`.
  emit(type: string, data = ''): void {
    if (type === 'open') {
      this.readyState = FakeEventSource.OPEN;
    }
    for (const listener of this.listeners.get(type) ?? []) {
      listener({
        data,
        type,
      });
    }
  }
}

const opened: FakeEventSource[] = [];

export const installEventSourceFake = (): FakeEventSource[] => {
  opened.length = 0;
  Reflect.set(globalThis, 'EventSource', FakeEventSource);
  return opened;
};

export const uninstallEventSourceFake = (): void => {
  opened.length = 0;
  Reflect.deleteProperty(globalThis, 'EventSource');
};
