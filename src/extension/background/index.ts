// An event page doing only HTTP work dies at 30s, so a repeating alarm is the connection's life support.

import {
  disconnect,
  ensureConnected,
  resetHostAttempt,
} from './transport';

const KEEPALIVE = 'keepalive';

// ~20s, measured. Chrome clamps sub-minute alarm periods; Firefox does not.
const KEEPALIVE_PERIOD_MINUTES = 0.34;

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE) {
    void ensureConnected();
  }
});

// Recreates the alarm after a restart. Install needs no listener: loading the page runs start().
browser.runtime.onStartup.addListener(() => {
  void start();
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ('token' in changes || 'port' in changes)) {
    resetHostAttempt();
    disconnect();
    void ensureConnected();
  }
});

const start = async (): Promise<void> => {
  await browser.alarms.create(KEEPALIVE, { periodInMinutes: KEEPALIVE_PERIOD_MINUTES });
  await ensureConnected();
};

// Runs on every event-page revival, not just install.
void start();
