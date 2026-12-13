// How the app launches the reference video analyzer (services/video-analyzer).

/** PYTHON_BIN when set (for example a virtualenv's python), else python3 on PATH. */
export function pythonBin(): string {
  return process.env.PYTHON_BIN?.trim() || "python3";
}

// The analyzer only needs to find its interpreter, libraries and temp space. API keys and
// database credentials in the app's environment are deliberately not passed on.
const PASSTHROUGH = [
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SYSTEMROOT",
  "VIRTUAL_ENV",
  "PYTHONPATH",
  "TESSDATA_PREFIX",
];

export function pythonEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const key of PASSTHROUGH) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...extra };
}
