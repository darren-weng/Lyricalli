import { spawn } from "child_process";
import fs from "fs";
import path from "path";

export interface RunYtMusicScriptOptions {
  timeoutMs?: number;
  scriptPath?: string;
  pythonBin?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const KILL_GRACE_MS = 1_000;
const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;

const ALLOWED_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "USERPROFILE",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TMP",
  "TEMP",
  "TMPDIR",
  "LOCALAPPDATA",
  "APPDATA",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SSL_CERT_FILE",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
]);

export function buildSanitizedChildEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {
    PYTHONIOENCODING: "utf-8",
  };
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && ALLOWED_ENV_KEYS.has(key.toUpperCase())) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export function findYtMusicScript(): string {
  const candidates = [
    path.join(__dirname, "ytmusic.py"),
    path.resolve(process.cwd(), "backend", "src", "api", "ytmusic.py"),
    path.join(__dirname, "..", "..", "backend", "src", "api", "ytmusic.py"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.resolve(process.cwd(), "backend", "src", "api", "ytmusic.py");
}

export function runYtMusicScript(
  args: string[],
  options: RunYtMusicScriptOptions = {}
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const scriptPath = options.scriptPath ?? findYtMusicScript();
  const pythonBin = options.pythonBin ?? "python3";

  return new Promise((resolve, reject) => {
    let settled = false;
    let exited = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let forceKillTimer: NodeJS.Timeout | null = null;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const pythonChild = spawn(pythonBin, [scriptPath, ...args], {
      // Pass only minimal OS variables so API keys and hosting secrets never enter Python.
      env: buildSanitizedChildEnv(process.env),
    });

    const terminateChild = () => {
      if (exited) return;
      pythonChild.kill("SIGTERM");
      forceKillTimer = setTimeout(() => {
        if (!exited) {
          pythonChild.kill("SIGKILL");
        }
      }, KILL_GRACE_MS);
      if (typeof forceKillTimer.unref === "function") {
        forceKillTimer.unref();
      }
    };

    const clearTimers = () => {
      clearTimeout(timer);
      if (forceKillTimer !== null) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      terminateChild();
      reject(new Error(`ytmusic.py timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const settleResolve = (value: string) => {
      if (settled) return;
      settled = true;
      clearTimers();
      resolve(value);
    };

    const settleReject = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimers();
      reject(error);
    };

    pythonChild.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        terminateChild();
        settleReject(new Error("ytmusic.py stdout exceeded maximum size"));
        return;
      }
      stdoutChunks.push(chunk);
    });

    pythonChild.stderr.on("data", (chunk: Buffer) => {
      if (settled) return;
      stderrBytes += chunk.byteLength;
      if (stderrBytes > MAX_STDERR_BYTES) {
        terminateChild();
        settleReject(new Error("ytmusic.py stderr exceeded maximum size"));
        return;
      }
      stderrChunks.push(chunk);
    });

    pythonChild.on("error", (err: Error) => {
      exited = true;
      settleReject(err);
    });

    pythonChild.on("close", (code: number | null) => {
      exited = true;
      if (forceKillTimer !== null) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
      if (settled) return;
      const stdoutText = Buffer.concat(stdoutChunks).toString("utf8");
      const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
      if (code !== 0) {
        settleReject(
          new Error(
            `Python process exited with code ${code}${stderrText ? `: ${stderrText}` : ""}`
          )
        );
        return;
      }
      settleResolve(stdoutText);
    });
  });
}
