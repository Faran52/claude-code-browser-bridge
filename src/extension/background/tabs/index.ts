// Which tab, and may we touch it. Group membership and origin approval are independent gates.

export type { GroupContext } from './group';
export {
  assertInGroup,
  context,
  createTab,
  forget,
  members,
} from './group';
export {
  assertAllowed,
  assertAllowedInteractive,
  assertCanCapture,
  decide,
} from './permissions';
export type {
  IdentifiedTab,
} from './tabs';
export {
  resolveAllowedTab,
  resolveTab,
  sendToContent,
} from './tabs';
