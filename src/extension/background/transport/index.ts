// One EventSource in, one POST out, plus the replay ledger and the token the broker hands over.

export {
  disconnect,
  ensureConnected,
  resetHostAttempt,
} from './connection';
