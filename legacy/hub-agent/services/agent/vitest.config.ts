import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 20_000,
    // Setup hooks create temp trees, junctions and start a hub; on Windows these can stall for seconds
    // when file-system filters (AV/indexers) are busy right after a rebuild.
    hookTimeout: 90_000,
    // Integration tests start real hubs/agents on random ports; run files one after another for stable timing.
    fileParallelism: false,
  },
});
