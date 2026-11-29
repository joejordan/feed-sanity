// Uploads a signed CRX (or zip) to the Chrome Web Store with API v2 and submits it for review.
//
//   node scripts/release/chrome-webstore.mjs <package.crx> [--staged] [--dry-run]
//
// --staged   Publish only when you press Publish in the dashboard after review passes
//            (the approval stays valid for 30 days).
// --dry-run  Authenticate and print the item's status; upload nothing.
//
// Environment:
//   CWS_PUBLISHER_ID, CWS_EXTENSION_ID   the item to update
//   CWS_ACCESS_TOKEN                     a short-lived Google access token with the
//                                        chromewebstore scope. The release workflow gets
//                                        one through Workload Identity Federation, so no
//                                        long-lived Google key exists to steal.
//
// The bundled `wxt submit` uploads the file without the X-Goog-Upload-File-Name
// header, which the store documents for CRX uploads, so Chrome goes through here.

import fs from 'node:fs';
import path from 'node:path';

const API = 'https://chromewebstore.googleapis.com';
const UPLOAD_POLL_MS = 5000;
const UPLOAD_POLL_LIMIT = 36;

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith('--')));
const packagePath = args.find((arg) => !arg.startsWith('--'));
const dryRun = flags.has('--dry-run');

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is not set.`);
  }
  return value;
}

async function call(token, method, url, { body, headers } = {}) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...headers },
    ...(body === undefined ? {} : { body }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${new URL(url).pathname} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function main() {
  if (!packagePath && !dryRun) {
    throw new Error(
      'Usage: node scripts/release/chrome-webstore.mjs <package.crx> [--staged] [--dry-run]',
    );
  }
  const item = `publishers/${required('CWS_PUBLISHER_ID')}/items/${required('CWS_EXTENSION_ID')}`;
  const token = required('CWS_ACCESS_TOKEN');
  const fetchStatus = () => call(token, 'GET', `${API}/v2/${item}:fetchStatus`);

  const status = await fetchStatus();
  console.log(
    `Chrome Web Store item status: published=${status.publishedItemRevisionStatus?.state ?? 'none'}` +
      ` submitted=${status.submittedItemRevisionStatus?.state ?? 'none'}`,
  );
  if (dryRun) {
    console.log('Dry run: credentials work; nothing uploaded.');
    return;
  }

  console.log(`Uploading ${packagePath}`);
  const upload = await call(token, 'POST', `${API}/upload/v2/${item}:upload`, {
    // A Buffer, not a stream, so the request carries a Content-Length.
    body: fs.readFileSync(packagePath),
    headers: {
      'X-Goog-Upload-Protocol': 'raw',
      'X-Goog-Upload-File-Name': path.basename(packagePath),
    },
  });
  let uploadState = upload.uploadState;
  for (let i = 0; uploadState === 'IN_PROGRESS' && i < UPLOAD_POLL_LIMIT; i++) {
    await new Promise((resolve) => setTimeout(resolve, UPLOAD_POLL_MS));
    uploadState = (await fetchStatus()).lastAsyncUploadState;
  }
  if (uploadState !== 'SUCCEEDED') {
    throw new Error(`Upload did not succeed (state: ${uploadState}): ${JSON.stringify(upload)}`);
  }
  console.log(`Uploaded version ${upload.crxVersion ?? '(unknown)'}.`);

  const published = await call(token, 'POST', `${API}/v2/${item}:publish`, {
    body: JSON.stringify({
      publishType: flags.has('--staged') ? 'STAGED_PUBLISH' : 'DEFAULT_PUBLISH',
    }),
    headers: { 'Content-Type': 'application/json' },
  });
  for (const warning of published.warningInfo?.warnings ?? []) {
    console.warn(`Warning: ${warning.reason}: ${warning.description}`);
  }
  console.log(`Submitted for review (state: ${published.state ?? 'unknown'}).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
