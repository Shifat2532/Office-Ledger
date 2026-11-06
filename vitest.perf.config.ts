// Performance profiling only — no test setup, never truncates; runs against the *_perf DB.
import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: { environment: "node", include: ["scripts/perf/**/*.perf.ts"], testTimeout: 600_000 },
});
