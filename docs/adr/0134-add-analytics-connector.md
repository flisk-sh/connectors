# 0134. Add the analytics connector

Status: Proposed. Draft for the owner's review: nothing is built until it is Accepted.

## Context

`analytics.flisk.si` is cookieless web analytics for the Flisk sites: one Worker, GitHub login, only the logins in `ALLOWED_LOGINS` may look at it. It has its own MCP server at `/mcp` with six tools: `list_sites`, `site_stats`, `click_heatmap`, `stuck_visitors`, `add_site` and `install_snippet`. Today it signs agents in by itself (its own OAuth, flisk-sh/analytics#220), which ADR 0128 names as option C: the same security code in each service, one sign-in per service, and no approval rule.

ADR 0119 says a service that agents call gets an `add-<name>-connector` ADR here first. Analytics is the first private service to go through the gateway. It is private because the numbers belong to the owner, and because two of its tools describe what visitors of other sites did.

## Decision

1. **One connector, `connectors/analytics.json`**, `kind: "service"`: the gateway calls `analytics.flisk.si` with a short-lived JWT (ADR 0129, caller `connectors`, `why: approved` for changes and `person` for reads). The person is the token's `sub`. Analytics checks that login against `ALLOWED_LOGINS` as it does now, and keeps no secret of connectors.
2. **Actions.**
   - `list_sites` (read): the sites and their ids.
   - `site_stats` (read): views, visitors, pages, referrers for a site and a period. Aggregates only.
   - `install_snippet` (read): the script tag for one site. It holds no secret.
   - `click_heatmap` (read, **visitor data**): where visitors clicked on a page.
   - `stuck_visitors` (read, **visitor data**): sessions that look stuck.
   - `add_site` (write): waits for the person's approval on `account.flisk.si` (ADR 0005, 0128). The `summary` names the domain.
3. **Visitor data.** `click_heatmap` and `stuck_visitors` carry the "other people's data" note on the consent page (ADR 0128) and are not ticked by default, even when the person ticks the connector. No visitor identifier leaves analytics: the answers stay aggregated or hashed as they are today.
4. **Sign-in.** Outside agents sign in on `connectors.flisk.si` (ADR 0128). When that works, analytics' own OAuth (`src/oauth.js`, `/tokens`) is removed in a later pull request in flisk-sh/analytics, and its own `/mcp` accepts only the gateway's JWT and API keys of the owner.
5. **Order (ADR 0119 rule 1).** This ADR first. Then the pull request in flisk-sh/analytics that verifies JWTs. The catalog file here is merged only after the analytics origin answers a signed test call.

## Options

- **A. Through the gateway (recommended).** Limits, the record, approval and the tick boxes are already there; analytics stops carrying its own sign-in.
- **B. Leave analytics as it is.** It works today, but each service then has its own consent page and no approval rule, which is what 0128 decided against.
- **C. Make analytics public read-only.** Rejected: the numbers are the owner's.

## Consequences

- An agent can answer "how did the launch page do this week" and prepare `add_site`, and the owner approves. It cannot read raw visitor rows, because none are exposed.
- Analytics gets one more caller in its JWT list, with exactly these six actions.
- Free plan: every gateway call is a Worker request out of 100,000 a day, as for the other connectors.
- Risk: heatmap and stuck-visitor answers can still reveal behaviour on a small site with few visitors. The consent note and the untick default are the protection, not a complete one.

## Questions for the owner

1. Should `stuck_visitors` be offered to agents at all, or only `click_heatmap`?
2. May any login in `ALLOWED_LOGINS` use every site, or should each site have owners?
3. Is removing analytics' own OAuth after 0128 works what you want, or should it stay as a second way in?
