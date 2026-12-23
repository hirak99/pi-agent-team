#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// Node won't run TypeScript under node_modules, so load the CLI through jiti.
import { createJiti } from "jiti";

// No file cache: it can fall back to a directory in /tmp that other users could write.
const { main } = await createJiti(import.meta.url, { fsCache: false }).import("../src/cli.ts");
main();
