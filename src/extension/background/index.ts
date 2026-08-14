// Firefox 153: an event page doing only HTTP work dies at 30.0s, and only extension events reset
// the timer — so a repeating alarm is the connection's life support.

import {
  disconnect,
  ensureConnected,
  resetHostAttempt,
} from './connection';

const KEEPALIVE = 'keepalive';

// 0.34min (~20s), measured to hold the page open indefinitely. Chrome clamps sub-minute alarm
// periods; Firefox does not.
const KEEPALIVE_PERIOD_MINUTES = 0.34;

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE) {
    void ensureConnected();
  }
});

// Wakes the page after a browser restart so the alarm is recreated. Install needs no listener:
// the page must load for either event to dispatch, and loading runs the bottom of this file.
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
