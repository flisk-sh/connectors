// Compares connectors/fleet-computers.json with chat's copy (capabilities/fleet.json in flisk-sh/chat).
// Chat reads capabilities/fleet.json at run time for pod action routes (service: "fleet"), while the gateway
// catalog is connectors/fleet-computers.json (service: "fleet-computers") and may have additional actions.
// Returns a list of problems; an empty list means the copies agree.
export function fleetCopyProblems(chat, gateway) {
  const out = [];
  const chatService = chat.service === 'fleet' ? 'fleet-computers' : chat.service;
  if (chatService !== gateway.service) {
    out.push(`service ${chat.service} differs from gateway service ${gateway.service}`);
  }
  const gatewayById = new Map((gateway.capabilities || []).map((c) => [c.id, c]));
  for (const c of chat.capabilities || []) {
    const gw = gatewayById.get(c.id);
    if (!gw) {
      out.push(`chat action ${c.id} is not in gateway catalog`);
    } else if (c.http !== gw.http) {
      out.push(`chat action ${c.id} http "${c.http}" differs from gateway "${gw.http}"`);
    }
  }
  return out;
}
