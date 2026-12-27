// happy-dom has no EventSource. Reconnection is the browser's job, so it is not modelled here.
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

  // Only the two fields the code reads, so a listener reaching for a third is a type error.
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
