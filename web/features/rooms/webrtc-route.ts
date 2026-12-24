import type { PeerRouteHint } from "./protocol";

export type ConnectionRouteKind = "lan_direct" | "p2p_direct" | "relay";

export type RawCandidateReport = Record<string, unknown>;

function isPrivateIpv4(address: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (!match) {
    return false;
  }
  const a = Number(match[1]);
  const b = Number(match[2]);
  if (a === 10 || a === 127) { return true; }
  if (a === 192 && b === 168) { return true; }
  if (a === 169 && b === 254) { return true; }
  return a === 172 && b >= 16 && b <= 31;
}

export function isPrivateOrLocalAddress(address: string | null | undefined): boolean {
  const normalized = address?.trim().toLowerCase().replace(/^\[|\]$/g, "") ?? "";
  if (!normalized) {
    return false;
  }
  if (normalized.endsWith(".local")) {
    return true;
  }
  const v4 = normalized.startsWith("::ffff:") ? normalized.slice(7) : normalized;
  if (isPrivateIpv4(v4)) {
    return true;
  }
  return normalized === "::1" || /^f[cd][0-9a-f]{2}:/.test(normalized) || /^fe[89ab][0-9a-f]:/.test(normalized);
}

function isKnownPublicAddress(address: string | null | undefined): boolean {
  return Boolean(address && address.trim().length > 0 && !isPrivateOrLocalAddress(address));
}

function isPrivatePrflxPair(
  localType: string | null,
  remoteType: string | null,
  localAddress?: string | null,
  remoteAddress?: string | null,
): boolean {
  if (localType === "host" && remoteType === "prflx") {
    return isPrivateOrLocalAddress(remoteAddress);
  }
  if (localType === "prflx" && remoteType === "host") {
    return isPrivateOrLocalAddress(localAddress);
  }
  return false;
}

export function classifyConnectionRoute(
  localType: string | null,
  remoteType: string | null,
  localAddress?: string | null,
  remoteAddress?: string | null,
): ConnectionRouteKind | null {
  if (!localType && !remoteType) {
    return null;
  }
  if (localType === "relay" || remoteType === "relay") {
    return "relay";
  }
  if (localType === "srflx" || remoteType === "srflx") {
    return "p2p_direct";
  }
  if (isKnownPublicAddress(localAddress) || isKnownPublicAddress(remoteAddress)) {
    return "p2p_direct";
  }
  if (localType === "host" && remoteType === "host") {
    return "lan_direct";
  }
  return isPrivatePrflxPair(localType, remoteType, localAddress, remoteAddress) ? "lan_direct" : "p2p_direct";
}

function isHostOrPrflx(type: string | null): boolean {
  return type === "host" || type === "prflx";
}

function hasSrflxType(hint: PeerRouteHint): boolean {
  return hint.localType === "srflx" || hint.remoteType === "srflx";
}

function isLocalOnlyPair(hint: PeerRouteHint): boolean {
  return isHostOrPrflx(hint.localType) && isHostOrPrflx(hint.remoteType);
}

function isDirectP2PForced(self: PeerRouteHint, peer: PeerRouteHint, selfHasPublicAddress: boolean): boolean {
  return selfHasPublicAddress || hasSrflxType(self) || hasSrflxType(peer);
}

/**
 * Reconciles both peers' ICE perspectives so LAN Trickle-ICE races
 * (`host ↔ prflx` on one end, `host ↔ host` on the other) and asymmetric
 * single-sided TURN relays render identically on Host and Guest.
 */
export function reconcileConnectionRoute(
  self: PeerRouteHint | null,
  peer: PeerRouteHint | null,
  selfHasPublicAddress = false,
): ConnectionRouteKind | null {
  if (!self?.route) { return peer?.route ?? null; }
  if (!peer?.route) { return self.route; }
  if (self.route === "relay" || peer.route === "relay") { return "relay"; }
  if (isDirectP2PForced(self, peer, selfHasPublicAddress)) { return "p2p_direct"; }
  if (self.route === "lan_direct") { return "lan_direct"; }
  return peer.route === "lan_direct" && isLocalOnlyPair(self) ? "lan_direct" : self.route;
}

export function resolveCandidateRoute(
  byId: Map<string, RawCandidateReport>,
  pair: RawCandidateReport | null,
  peerRouteHint: PeerRouteHint | null,
): {
  connectionRoute: ConnectionRouteKind | null;
  candidatePair: string | null;
  localRouteHint: PeerRouteHint | null;
} {
  if (!pair) {
    return { connectionRoute: null, candidatePair: null, localRouteHint: null };
  }
  const local = lookupReport(byId, stringField(pair, "localCandidateId"));
  const remote = lookupReport(byId, stringField(pair, "remoteCandidateId"));
  const localType = stringField(local, "candidateType");
  const remoteType = stringField(remote, "candidateType");
  const localAddress = stringField(local, "address") ?? stringField(local, "ip");
  const remoteAddress = stringField(remote, "address") ?? stringField(remote, "ip");
  const localRoute = classifyConnectionRoute(localType, remoteType, localAddress, remoteAddress);
  if (!localRoute) {
    return { connectionRoute: null, candidatePair: null, localRouteHint: null };
  }
  const localRouteHint: PeerRouteHint = { localType, remoteType, route: localRoute };
  const hasPublic = isKnownPublicAddress(localAddress) || isKnownPublicAddress(remoteAddress);
  const connectionRoute = reconcileConnectionRoute(localRouteHint, peerRouteHint, hasPublic);
  const protocol = stringField(local, "protocol")?.toUpperCase() ?? null;
  const relayProtocol = stringField(local, "relayProtocol")?.toUpperCase() ?? null;
  const localLabel = localType === "relay" && relayProtocol ? `relay/${relayProtocol}` : (localType ?? "?");
  const base = `${localLabel} ↔ ${remoteType ?? "?"}`;
  return {
    connectionRoute,
    candidatePair: protocol ? `${base} (${protocol})` : base,
    localRouteHint,
  };
}

function lookupReport(byId: Map<string, RawCandidateReport>, id: string | null): RawCandidateReport | null {
  return id ? (byId.get(id) ?? null) : null;
}

function stringField(report: RawCandidateReport | null, key: string): string | null {
  const value = report?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}
