import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSanitizedChildEnv, runYtMusicScript } from "../ytmusic-runner";

test("buildSanitizedChildEnv strips API keys and arbitrary secrets while keeping OS defaults", () => {
  const env = buildSanitizedChildEnv({
    PATH: "/usr/bin",
    LRCLIB_API_KEY: "secret-key",
    LRCLIB_APP_ID: "secret-app",
    DATABASE_URL: "postgres://user:pass@host/db",
    SystemRoot: "C:\\Windows",
  });
  assert.equal(env.PYTHONIOENCODING, "utf-8");
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.equal("LRCLIB_API_KEY" in env, false);
  assert.equal("LRCLIB_APP_ID" in env, false);
  assert.equal("DATABASE_URL" in env, false);
});

test("runYtMusicScript isolates child process env and caps oversized stdout", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lyricalli-yt-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const envCheckScript = path.join(tmpDir, "env_check.py");
  fs.writeFileSync(
    envCheckScript,
    'import os; print("LEAKED" if "LRCLIB_API_KEY" in os.environ else "CLEAN")\n',
    "utf8"
  );

  const prev = process.env.LRCLIB_API_KEY;
  process.env.LRCLIB_API_KEY = "unit-test-secret";
  t.after(() => {
    if (prev === undefined) {
      delete process.env.LRCLIB_API_KEY;
    } else {
      process.env.LRCLIB_API_KEY = prev;
    }
  });

  const envOut = await runYtMusicScript([], {
    scriptPath: envCheckScript,
    timeoutMs: 5_000,
  });
  assert.equal(envOut.trim(), "CLEAN");

  const bigOutScript = path.join(tmpDir, "big_out.py");
  fs.writeFileSync(
    bigOutScript,
    'import sys; sys.stdout.write("x" * (70 * 1024))\n',
    "utf8"
  );
  await assert.rejects(
    runYtMusicScript([], { scriptPath: bigOutScript, timeoutMs: 5_000 }),
    /stdout exceeded maximum size/
  );
});
