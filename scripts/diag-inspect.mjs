#!/usr/bin/env node
// Local maintainer triage CLI for pasted Markdown or `.json` `fs-diag-v2` reports.
// Usage:
//   pnpm diag:inspect [file1.md ...] [--fixture] [--fixture-only] [--config] [--events] [--all] [--json] [--out path]
//   Get-Clipboard | pnpm diag:inspect --fixture

import { createReadStream, statSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  buildTriagePayload,
  formatTriageSummary,
  MAX_DIAG_INPUT_CHARS,
  parseAllDiagnosticsBundlesWithError,
  scaffoldHappyDomFixture,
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

async function readSingleFile(filePath) {
  const stat = statSync(filePath);
  if (stat.isDirectory()) {
    throw new Error(`Expected a file path, got directory: ${filePath}`);
  }
  if (stat.isFile() && stat.size > MAX_DIAG_INPUT_CHARS) {
    throw new Error(`File exceeds maximum size (${MAX_DIAG_INPUT_CHARS} bytes).`);
  }
  return readBoundedStream(createReadStream(filePath), MAX_DIAG_INPUT_CHARS);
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
        'fixture-only': { type: 'boolean', default: false },
        config: { type: 'boolean', default: false },
        events: { type: 'boolean', default: false },
        all: { type: 'boolean', short: 'a', default: false },
        json: { type: 'boolean', default: false },
        out: { type: 'string' },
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
      'Usage: pnpm diag:inspect [file.md|file.json ...] [--fixture] [--fixture-only] [--config] [--events] [--all] [--json] [--out <path>]\n' +
        'Reads from stdin when no file path is provided. Supports multiple files or multi-bundle threads.\n' +
        'Examples:\n' +
        '  Get-Clipboard | pnpm diag:inspect --fixture\n' +
        '  gh issue view 123 --json body,comments | pnpm diag:inspect --all\n' +
        '  pnpm diag:inspect report.md --fixture-only --out src/sites/facebook/repro.test.ts\n',
    );
    return 0;
  }

  if (positionals.length === 0 && io.isTTY) {
    io.stderr(
      'Provide a diagnostics file path or pipe a report via stdin (e.g. Get-Clipboard | pnpm diag:inspect --fixture).\n',
    );
    return 2;
  }

  const rawInputs = [];
  try {
    if (positionals.length > 0) {
      for (const filePath of positionals) {
        rawInputs.push({ label: filePath, text: await readSingleFile(filePath) });
      }
    } else if (typeof io.stdinText === 'string') {
      if (Buffer.byteLength(io.stdinText, 'utf8') > MAX_DIAG_INPUT_CHARS) {
        io.stderr(`Input exceeds maximum size (${MAX_DIAG_INPUT_CHARS} bytes).\n`);
        return 1;
      }
      rawInputs.push({ label: 'stdin', text: io.stdinText });
    } else {
      rawInputs.push({
        label: 'stdin',
        text: await readBoundedStream(io.stdin, MAX_DIAG_INPUT_CHARS),
      });
    }
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const reports = [];
  for (const input of rawInputs) {
    const parsed = parseAllDiagnosticsBundlesWithError(input.text);
    if (!parsed.ok) {
      const prefix = rawInputs.length > 1 ? `${input.label}: ` : '';
      io.stderr(`${prefix}${parsed.error}\n`);
      return 1;
    }
    reports.push(...parsed.reports);
  }

  const formatOpts = {
    includeFixture: values.fixture,
    includeConfig: values.config,
    includeEvents: values.events,
    includeAll: values.all,
  };

  let output;
  if (values['fixture-only']) {
    const inspected = reports.filter((r) => r.inspectedElement);
    if (inspected.length === 0) {
      io.stderr('No `inspectedElement` present in the provided bundle(s).\n');
      return 1;
    }
    const fixtures = inspected.map((r, i) =>
      scaffoldHappyDomFixture(r.inspectedElement, r.site.id, {
        includePreamble: i === 0,
        ...(inspected.length > 1 ? { titleSuffix: `(#${i + 1})` } : {}),
      }),
    );
    output = `${fixtures.join('\n\n')}\n`;
  } else if (values.json) {
    const payloads = reports.map((r) => buildTriagePayload(r, formatOpts));
    output = `${JSON.stringify(payloads.length === 1 ? payloads[0] : payloads, null, 2)}\n`;
  } else {
    output = reports
      .map((r, i) => {
        const header = reports.length > 1 ? `=== Bundle ${i + 1} of ${reports.length} ===\n` : '';
        return `${header}${formatTriageSummary(r, formatOpts)}`;
      })
      .join('\n');
  }

  if (values.out) {
    try {
      writeFileSync(values.out, output, 'utf8');
    } catch (error) {
      io.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    return 0;
  }

  io.stdout(output);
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
