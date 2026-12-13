// Shared test environment. Import this FIRST in every test file, before any module that reads
// the environment (src/lib/env.ts caches it on first use).
//
// Tests write to the database, so they never use DATABASE_URL from your shell or .env: they use
// MOONREEL_TEST_DATABASE_URL, a throwaway database whose schema comes from `pnpm db:push`.
// See CONTRIBUTING.md ("Running the tests").
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const STUDIO_ROOT = path.resolve(import.meta.dirname, "..", "..");

export const TEST_DATABASE_URL =
  process.env.MOONREEL_TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:55432/moonreel_test";

process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.MUSE2API_KEY ??= "test-muse2api-key-0123456789abcdef0123456789";
process.env.STORAGE_DIR = mkdtempSync(path.join(os.tmpdir(), "moonreel-test-storage-"));
process.env.NICHES_DIR = mkdtempSync(path.join(os.tmpdir(), "moonreel-test-niches-"));
// Never let a developer's real login settings leak into tests.
delete process.env.MOONREEL_OWNER_TOKEN;
delete process.env.MOONREEL_SESSION_SECRET;

function commandExists(cmd: string, args: string[] = ["--version"]): boolean {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Linux Bubblewrap, needed by the custom code sandbox. Absent on macOS. */
export const HAS_BWRAP = existsSync("/usr/bin/bwrap");

/** The Python interpreter with services/video-analyzer/requirements.txt installed. */
export const HAS_ANALYZER_PYTHON = commandExists(process.env.PYTHON_BIN || "python3", [
  "-c",
  "import cv2, numpy, videomd",
]);

/** `skip` option for tests that run the analyzer: false when it is installed, otherwise the reason. */
export const analyzerSkip = HAS_ANALYZER_PYTHON
  ? false
  : "set PYTHON_BIN to a Python with services/video-analyzer/requirements.txt installed";

/**
 * Real reference videos (MIT licensed, not committed to this repository). Point
 * MOONREEL_REFERENCE_CORPUS at a directory holding clones of kaomei/stickman-video-director and
 * kaomei/hand-drawn-video-prompts to run the tests that classify real footage.
 */
export const REFERENCE_CORPUS = process.env.MOONREEL_REFERENCE_CORPUS ?? "";

export function referenceVideo(relativePath: string): string | null {
  if (!REFERENCE_CORPUS) return null;
  const abs = path.join(REFERENCE_CORPUS, relativePath);
  return existsSync(abs) ? abs : null;
}
