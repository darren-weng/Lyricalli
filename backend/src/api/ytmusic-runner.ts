import { spawn } from "child_process";
import fs from "fs";
import path from "path";

export interface RunYtMusicScriptOptions {
  timeoutMs?: number;
  scriptPath?: string;
  pythonBin?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;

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
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const pythonChild = spawn(pythonBin, [scriptPath, ...args], {
      // Force UTF-8 so non-ASCII queries and titles do not fail on Windows cp1252.
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      pythonChild.kill();
      reject(new Error(`ytmusic.py timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const settleResolve = (value: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const settleReject = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    pythonChild.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    pythonChild.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    pythonChild.on("error", (err: Error) => {
      settleReject(err);
    });

    pythonChild.on("close", (code: number | null) => {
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
