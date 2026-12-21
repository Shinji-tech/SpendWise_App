import { spawn } from "node:child_process";

const child = spawn(process.execPath, ["scripts/api-smoke-test.mjs"], {
  stdio: "inherit",
  env: {
    ...process.env,
    SMOKE_OCR_URL: process.env.SMOKE_OCR_URL ?? "http://localhost:8000",
  },
});

child.on("exit", (code, signal) => {
  if (signal) process.exit(1);
  process.exit(code ?? 1);
});
