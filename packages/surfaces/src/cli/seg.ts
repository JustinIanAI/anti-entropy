#!/usr/bin/env node
import { SEG_VERSION } from "@seg/core";

if (process.argv.includes("--version") || process.argv.includes("-v")) {
  process.stdout.write(`${SEG_VERSION}\n`);
} else {
  process.stdout.write(`seg ${SEG_VERSION}\n`);
}
