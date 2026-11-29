import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MARKET_GATE_TTL,
  clampGateExpiry,
  gateAllows,
  gateExpiry,
  needsAuthorize,
} from "../apps/desktop/market-gate";

const now = Date.parse("2026-01-01T00:00:00Z");

test("授权到期时间最多缓存十分钟", () => {
  assert.equal(gateExpiry("2027-12-31T00:00:00Z", now), now + MARKET_GATE_TTL);
  assert.equal(
    gateExpiry(new Date(now + 60_000).toISOString(), now),
    now + 60_000,
  );
  assert.equal(gateExpiry(undefined, now), now + MARKET_GATE_TTL);
  assert.equal(gateExpiry("not-a-date", now), now + MARKET_GATE_TTL);
});

test("历史远期快照加载时夹紧到十分钟", () => {
  assert.equal(
    clampGateExpiry(now + 365 * 24 * 60 * 60_000, now),
    now + MARKET_GATE_TTL,
  );
  assert.equal(clampGateExpiry(0, now), 0);
});

test("付费和订阅每次开工都重新校验", () => {
  const gate = {
    allowed: true,
    reason: "",
    expiresAt: now + 60_000,
    accessKind: "subscription",
  };
  assert.equal(needsAuthorize(gate, now), true);
  assert.equal(needsAuthorize({ ...gate, accessKind: "paid" }, now), true);
  assert.equal(needsAuthorize({ ...gate, accessKind: "free" }, now), false);
  assert.equal(needsAuthorize({ ...gate, accessKind: "tenant" }, now), false);
  assert.equal(needsAuthorize({ ...gate, accessKind: undefined }, now), true);
  assert.equal(needsAuthorize({ ...gate, accessKind: "unknown" }, now), true);
  assert.equal(
    needsAuthorize({ ...gate, accessKind: "free", expiresAt: now }, now),
    true,
  );
  assert.equal(needsAuthorize(undefined, now), true);
});

test("过期或未授权快照不允许开工", () => {
  assert.equal(
    gateAllows({ allowed: true, reason: "", expiresAt: now + 1 }, now),
    true,
  );
  assert.equal(
    gateAllows({ allowed: true, reason: "", expiresAt: now }, now),
    false,
  );
  assert.equal(
    gateAllows({ allowed: false, reason: "撤销", expiresAt: now + 60_000 }, now),
    false,
  );
  assert.equal(gateAllows(undefined, now), false);
});