export const MARKET_GATE_TTL = 10 * 60_000;

export interface MarketGate {
  allowed: boolean;
  reason: string;
  expiresAt: number;
  accessKind?: string;
}

export function clampGateExpiry(value: number, now = Date.now()) {
  const saved = Number.isFinite(value) && value > 0 ? value : 0;
  return Math.min(saved, now + MARKET_GATE_TTL);
}

export function gateExpiry(expiresAt: string | undefined, now = Date.now()) {
  const parsed = expiresAt ? Date.parse(expiresAt) : NaN;
  const server = Number.isFinite(parsed) && parsed > now ? parsed : now + MARKET_GATE_TTL;
  return Math.min(server, now + MARKET_GATE_TTL);
}

export function isRevocableAccess(kind?: string) {
  return kind !== "free" && kind !== "tenant";
}

export function needsAuthorize(gate: MarketGate | undefined, now = Date.now()) {
  return !gate || gate.expiresAt <= now || isRevocableAccess(gate.accessKind);
}

export function gateAllows(gate: MarketGate | undefined, now = Date.now()) {
  return Boolean(gate && gate.allowed && gate.expiresAt > now);
}