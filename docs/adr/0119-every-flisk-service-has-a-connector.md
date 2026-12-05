# 0119. Every Flisk service that agents or products call has a connector here

Status: Proposed

## Context

This repo exists so Flisk products and agents share one description of what each service can do (ADR 0001, `docs/plan.md`). Services keep appearing and changing in other repositories of the `flisk-sh` organization. A service that is not described here is invisible to the gateway, cannot get the approval rules for write and spend (ADR 0005), and cannot be tested by the gates. A service that changes its API without a change here breaks callers silently.

The README already lists live and planned connectors, but nothing says when a new service or an API change must reach this repo.

## Decision

1. **New service.** A new Flisk service with a network API that a product or an agent will call gets an ADR here (`add-<name>-connector`, Proposed) before or with its first release, and a `connectors/<name>.json` in the same pull request that ships its public origin. No origin yet means ADR only, no catalog file (ADR 0118 is an example).
2. **Change to a service's surface.** A pull request in another `flisk-sh` repository that adds, renames or removes an endpoint listed in a connector, changes its auth kind, or changes what an action returns, opens or links a pull request here in the same working day. The service repository's pull request template gets a checkbox: "Connector catalog updated or not needed (say why)".
3. **Out of scope.** Local apps and tools with no shared network API (for example the Flisk browser's local MCP server and its local Agent Control socket), and internal helpers that no product or agent calls.
4. **Done means gates.** A connector is not done until `worker/gates/<name>.gate.mjs` exists and its levels are reported, as the README says.
5. **Redraw.** After any catalog change run `bun docs/ecosystem.mjs` and commit the `.dot` and `.svg` it writes.

## Consequences

- The catalog stays a faithful list of what exists. A missing connector is a visible gap in review, not a surprise in production.
- Service owners carry one more step. The checkbox keeps it cheap and honest.
- Rule 2 depends on people ticking the box. A later check can compare each service's route list with its connector file in CI. That is future work and is not claimed here.
- Rule 3 may need adjusting if the browser's tools become a remote service.

Open: whether the checkbox is added by this repo's maintainers to each service repository or by each repository's owner.
