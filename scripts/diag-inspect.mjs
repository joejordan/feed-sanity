#!/usr/bin/env node
// Local maintainer triage CLI for pasted Markdown or `.json` `fs-diag-v2` reports.
// Usage:
//   pnpm diag:inspect report.md [--fixture] [--json]
//   Get-Clipboard | pnpm diag:inspect --fixture

import { createReadStream, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  buildTriagePayload,
  formatTriageSummary,
  MAX_DIAG_INPUT_CHARS,
  parseDiagnosticsBundleWithError,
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

/**
 * In-process CLI entry point (exported for fast unit testing alongside a
 * single real Node subprocess smoke test).
 */
export async function runCli(
  argv = process.argv.slice(2),
  io = {
    stdin: process.stdin,
    isTTY: Boolean(process.stdin.isTTY),
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  },
) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: {
        fixture: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  if (values.help) {
    io.stdout(
      'Usage: pnpm diag:inspect [file.md|file.json] [--fixture] [--json]\n' +
        'Reads from stdin when no file path is provided.\n' +
        'Examples:\n' +
        '  Get-Clipboard | pnpm diag:inspect --fixture\n' +
        '  gh issue view 123 --json body -q .body | pnpm diag:inspect --fixture\n',
    );
    return 0;
  }

  if (positionals.length > 1) {
    io.stderr('Expected at most one diagnostics file path.\n');
    return 2;
  }

  const filePath = positionals[0];
  if (!filePath && io.isTTY) {
    io.stderr(
      'Provide a diagnostics file path or pipe a report via stdin (e.g. Get-Clipboard | pnpm diag:inspect --fixture).\n',
    );
    return 2;
  }

  let raw;
  try {
    if (filePath) {
      const stat = statSync(filePath);
      if (stat.isDirectory()) {
        io.stderr(`Expected a file path, got directory: ${filePath}\n`);
        return 1;
      }
      if (stat.isFile() && stat.size > MAX_DIAG_INPUT_CHARS) {
        io.stderr(`File exceeds maximum size (${MAX_DIAG_INPUT_CHARS} bytes).\n`);
        return 1;
      }
      raw = await readBoundedStream(createReadStream(filePath), MAX_DIAG_INPUT_CHARS);
    } else if (typeof io.stdinText === 'string') {
      if (Buffer.byteLength(io.stdinText, 'utf8') > MAX_DIAG_INPUT_CHARS) {
        io.stderr(`Input exceeds maximum size (${MAX_DIAG_INPUT_CHARS} bytes).\n`);
        return 1;
      }
      raw = io.stdinText;
    } else {
      raw = await readBoundedStream(io.stdin, MAX_DIAG_INPUT_CHARS);
    }
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const parsed = parseDiagnosticsBundleWithError(raw);
  if (!parsed.ok) {
    io.stderr(`${parsed.error}\n`);
    return 1;
  }
  const report = parsed.report;

  if (values.json) {
    io.stdout(
      `${JSON.stringify(buildTriagePayload(report, { includeFixture: values.fixture }), null, 2)}\n`,
    );
    return 0;
  }

  io.stdout(formatTriageSummary(report, { includeFixture: values.fixture }));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
