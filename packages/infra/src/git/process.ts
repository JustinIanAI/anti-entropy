import { execFileSync } from "node:child_process";

const MAX_GIT_OUTPUT = 64 * 1024 * 1024;

export function runGit(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, {
    cwd,
    maxBuffer: MAX_GIT_OUTPUT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: env ? { ...process.env, ...env } : process.env,
  }).trim();
}

export function runGitBuffer(cwd: string, args: string[]): Buffer {
  return execFileSync("git", args, {
    cwd,
    maxBuffer: MAX_GIT_OUTPUT,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });
}

export function runGitBufferWithInput(cwd: string, args: string[], input: string): Buffer {
  return execFileSync("git", args, {
    cwd,
    input,
    maxBuffer: MAX_GIT_OUTPUT,
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
  });
}
