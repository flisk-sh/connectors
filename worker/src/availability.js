// Per-connector availability: a connector whose adapter is gated off is not connectable either. oauth.js asks this
// before a connect starts and before a callback exchanges a code, so a grant cannot be completed for a connector that
// is documented as off. A connector with no gate here is available.
import { enabled as slackEnabled } from './adapters/slack.js';

const GATES = { slack: slackEnabled };

export function connectorEnabled(name, env) {
  const gate = GATES[name];
  return gate ? gate(env) : true;
}
