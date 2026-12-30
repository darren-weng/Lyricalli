import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createConcurrencyGate,
  createRateLimiter,
  getClientIp,
  isAllowedSameOriginPost,
  parseTrustProxyMode,
} from "../limits";

test("parseTrustProxyMode defaults to off and recognizes cloudflare and forwarded", () => {
  assert.equal(parseTrustProxyMode(undefined), "off");
  assert.equal(parseTrustProxyMode("0"), "off");
  assert.equal(parseTrustProxyMode("cloudflare"), "cloudflare");
  assert.equal(parseTrustProxyMode("cf"), "cloudflare");
  assert.equal(parseTrustProxyMode("1"), "forwarded");
  assert.equal(parseTrustProxyMode("true"), "forwarded");
});

test("getClientIp ignores spoofed forwarding headers when trustProxy is off", () => {
  const req = {
    headers: {
      "cf-connecting-ip": "203.0.113.5",
      "x-forwarded-for": "198.51.100.1, 203.0.113.9",
    },
    socket: { remoteAddress: "127.0.0.1" },
  };
  assert.equal(getClientIp(req, "off"), "127.0.0.1");
  assert.equal(getClientIp(req, "cloudflare"), "203.0.113.5");
  assert.equal(getClientIp(req, "forwarded"), "203.0.113.9");
});

test("createRateLimiter enforces max per window, resets after expiry, and caps tracked keys", () => {
  let time = 1_000;
  const limiter = createRateLimiter({
    windowMs: 60_000,
    max: 2,
    maxKeys: 2,
    now: () => time,
  });

  assert.deepEqual(limiter.check("a"), { allowed: true });
  assert.deepEqual(limiter.check("a"), { allowed: true });
  const blocked = limiter.check("a");
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.equal(blocked.retryAfterSec, 60);
  }

  assert.deepEqual(limiter.check("b"), { allowed: true });
  assert.deepEqual(limiter.check("c"), { allowed: true });
  assert.equal(limiter.size(), 2);

  time += 60_001;
  assert.deepEqual(limiter.check("a"), { allowed: true });
});

test("createConcurrencyGate caps active slots and makes release idempotent", () => {
  const gate = createConcurrencyGate(2);
  const r1 = gate.tryAcquire();
  const r2 = gate.tryAcquire();
  assert.ok(r1);
  assert.ok(r2);
  assert.equal(gate.tryAcquire(), null);
  assert.equal(gate.active(), 2);

  r1();
  r1();
  assert.equal(gate.active(), 1);
  const r3 = gate.tryAcquire();
  assert.ok(r3);
  r2();
  r3();
  assert.equal(gate.active(), 0);
});

test("isAllowedSameOriginPost accepts same-origin and blocks cross-site requests", () => {
  assert.equal(
    isAllowedSameOriginPost({
      origin: "http://127.0.0.1:3000",
      host: "127.0.0.1:3000",
    }),
    true
  );
  assert.equal(
    isAllowedSameOriginPost({
      origin: "https://evil.example",
      host: "127.0.0.1:3000",
    }),
    false
  );
  assert.equal(
    isAllowedSameOriginPost({
      "sec-fetch-site": "cross-site",
      host: "127.0.0.1:3000",
    }),
    false
  );
  assert.equal(
    isAllowedSameOriginPost({
      "sec-fetch-site": "same-origin",
      host: "127.0.0.1:3000",
    }),
    true
  );
  assert.equal(isAllowedSameOriginPost({ host: "127.0.0.1:3000" }), true);
});
