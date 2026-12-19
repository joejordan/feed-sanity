#!/usr/bin/env node
// Local maintainer triage CLI for pasted Markdown or `.json` `fs-diag-v2` reports.
// Usage:
//   pnpm diag:inspect report.md [--fixture] [--json]
//   Get-Clipboard | pnpm diag:inspect --fixture

import { createReadStream, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  buildTriagePayload,
  formatTriageSummary,
  MAX_DIAG_INPUT_CHARS,
  parseDiagnosticsBundle,
} from '../src/diagnostics/triage.ts';

function readBoundedStream(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    };
    stream.on('data', (chunk) => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        stream.destroy();
        fail(new Error(`Input exceeds maximum size (${maxBytes} bytes).`));
        return;
      }
      chunks.push(buf);
    });
    stream.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf8'));
      }
    });
    stream.on('error', fail);
  });
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      fixture: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  if (values.help) {
    console.log(
      'Usage: pnpm diag:inspect [file.md|file.json] [--fixture] [--json]\n' +
        'Reads from stdin when no file path is provided.',
    );
    return;
  }

  if (positionals.length > 1) {
    console.error('Expected at most one diagnostics file path.');
    process.exitCode = 2;
    return;
  }

  const filePath = positionals[0];
  if (!filePath && process.stdin.isTTY) {
    console.error('Provide a diagnostics file path or pipe a report via stdin.');
    process.exitCode = 2;
    return;
  }

  let raw;
  if (filePath) {
    const stat = statSync(filePath);
    if (stat.isDirectory()) {
      console.error(`Expected a file path, got directory: ${filePath}`);
      process.exitCode = 1;
      return;
    }
    if (stat.isFile() && stat.size > MAX_DIAG_INPUT_CHARS) {
      console.error(`File exceeds maximum size (${MAX_DIAG_INPUT_CHARS} bytes).`);
      process.exitCode = 1;
      return;
    }
    raw = await readBoundedStream(createReadStream(filePath), MAX_DIAG_INPUT_CHARS);
  } else {
    raw = await readBoundedStream(process.stdin, MAX_DIAG_INPUT_CHARS);
  }

  const report = parseDiagnosticsBundle(raw);
  if (!report) {
    console.error('Could not find a valid fs-diag-v2 JSON bundle in the input.');
    process.exitCode = 1;
    return;
  }

  if (values.json) {
    console.log(
      JSON.stringify(buildTriagePayload(report, { includeFixture: values.fixture }), null, 2),
    );
    return;
  }

  process.stdout.write(formatTriageSummary(report, { includeFixture: values.fixture }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
