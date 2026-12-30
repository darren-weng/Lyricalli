import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_RESPONSE_BODY_BYTES,
  exceedsByteLimit,
  isAllowedUpstreamRedirect,
} from "../http-client";

test("isAllowedUpstreamRedirect allows only HTTPS allowlisted upstream hosts", () => {
  assert.equal(
    isAllowedUpstreamRedirect(new URL("https://music.apple.com/us/artist/1")),
    true
  );
  assert.equal(
    isAllowedUpstreamRedirect(new URL("https://itunes.apple.com/lookup?id=1")),
    true
  );
  assert.equal(
    isAllowedUpstreamRedirect(
      new URL("https://rss.marketingtools.apple.com/api/v2/us/music/songs.json")
    ),
    true
  );
  assert.equal(
    isAllowedUpstreamRedirect(new URL("https://lrclib.net/api/get")),
    true
  );
  assert.equal(
    isAllowedUpstreamRedirect(new URL("http://lrclib.net/api/get")),
    false
  );
  assert.equal(
    isAllowedUpstreamRedirect(new URL("https://evil.example/api/get")),
    false
  );
  assert.equal(
    isAllowedUpstreamRedirect(
      new URL("http://169.254.169.254/latest/meta-data/")
    ),
    false
  );
});

test("exceedsByteLimit enforces the upstream response byte ceiling", () => {
  assert.equal(exceedsByteLimit(0, MAX_RESPONSE_BODY_BYTES), false);
  assert.equal(exceedsByteLimit(MAX_RESPONSE_BODY_BYTES, 1), true);
});
