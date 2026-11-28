#!/usr/bin/env node
// Reads stage JSON (usd_parser output) on stdin, writes USDA on stdout.
// Used by tests/test_usd_roundtrip.py to exercise the browser exporter under Node.
import { serializeStageToUsda } from "../usd_viewer/static/js/core/usda_writer.js";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => process.stdout.write(serializeStageToUsda(JSON.parse(input))));
