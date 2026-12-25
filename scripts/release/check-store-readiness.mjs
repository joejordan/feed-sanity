// Verifies that every built browser package, manifest, AMO sources archive,
// Safari App Store policy omission, store guide, and store graphic asset meets
// the submission requirements of Chrome Web Store, Firefox Add-ons (AMO),
// Microsoft Edge Add-ons, Apple App Store (Safari), and Opera Add-ons.
//
// Usage:
//   node scripts/release/check-store-readiness.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATED_STORE_ASSETS, readPngHeader } from './store-assets-meta.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUTPUT_DIR = path.join(REPO_ROOT, '.output');

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const DISALLOWED_PERMISSIONS = new Set([
  'tabs',
  'cookies',
  'webRequest',
  'webRequestBlocking',
  'downloads',
  '<all_urls>',
  'activeTab',
]);

const FORBIDDEN_SOURCES_PREFIXES = [
  'docs/bugs/',
  'docs/assets/',
  'store/assets/',
  'test-results/',
  'playwright-report/',
  'coverage/',
  'web-ext-artifacts/',
  '.git/',
  'node_modules/',
];

const FORBIDDEN_SOURCES_EXTENSIONS = ['.crx', '.p12', '.p8', '.pem', '.xpi', '.zip'];

const REQUIRED_SOURCES_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'wxt.config.ts',
  'vite.userscript.config.ts',
  'BUILD.md',
  'LICENSE',
  'PRIVACY.md',
  'public/THIRD_PARTY_NOTICES.txt',
];

const REQUIRED_STORE_DOCS = [
  'PRIVACY.md',
  'SECURITY.md',
  'BUILD.md',
  'store/listing.md',
  'store/reviewer-notes.md',
  'store/chrome-web-store.md',
  'store/firefox.md',
  'store/firefox/amo-metadata.json',
  'store/edge.md',
  'store/app-store.md',
  'store/opera.md',
];

const REQUIRED_PNG_ASSETS = [
  { rel: 'public/icon/icon-128.png', width: 128, height: 128, requireNoAlpha: false },
  {
    rel: 'assets/safari/macos-app-icon-1024.png',
    width: 1024,
    height: 1024,
    requireNoAlpha: false,
  },
  { rel: 'assets/safari/ios-app-icon-1024.png', width: 1024, height: 1024, requireNoAlpha: false },
  ...GENERATED_STORE_ASSETS.map((asset) => ({ ...asset, requireNoAlpha: true })),
];

function readJson(filePath) {
  assert.ok(fs.existsSync(filePath), `Missing expected file: ${filePath}`);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readFilePrefixUtf8(filePath, maxBytes) {
  assert.ok(fs.existsSync(filePath), `Missing expected file: ${filePath}`);
  const buf = Buffer.alloc(maxBytes);
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

const isDevHost = (pattern) => pattern.includes('localhost') || pattern.includes('127.0.0.1');

/** Lists all normalized entry paths from a ZIP archive's Central Directory (zero deps). */
function listZipEntries(zipPath, fileSize) {
  const fd = fs.openSync(zipPath, 'r');
  try {
    const tailLen = Math.min(fileSize, 65_557);
    const tailStart = fileSize - tailLen;
    const tail = Buffer.alloc(tailLen);
    assert.equal(
      fs.readSync(fd, tail, 0, tailLen, tailStart),
      tailLen,
      `Short read on ZIP tail in ${zipPath}`,
    );

    let eocdOffset = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (
        tail.readUInt32LE(i) === 0x06_05_4b_50 &&
        tail.readUInt16LE(i + 20) === tailLen - i - 22
      ) {
        eocdOffset = i;
        break;
      }
    }
    assert.ok(eocdOffset >= 0, `Could not locate ZIP End of Central Directory in ${zipPath}`);

    const totalEntries = tail.readUInt16LE(eocdOffset + 10);
    const cdSize = tail.readUInt32LE(eocdOffset + 12);
    const cdOffset = tail.readUInt32LE(eocdOffset + 16);
    assert.ok(cdOffset + cdSize <= fileSize, `ZIP Central Directory out of bounds in ${zipPath}`);
    const cdBuf = Buffer.alloc(cdSize);
    assert.equal(
      fs.readSync(fd, cdBuf, 0, cdSize, cdOffset),
      cdSize,
      `Short read on ZIP Central Directory in ${zipPath}`,
    );

    let offset = 0;
    const entries = [];
    for (let i = 0; i < totalEntries; i++) {
      assert.ok(offset + 46 <= cdBuf.length, `Truncated ZIP central directory entry in ${zipPath}`);
      assert.equal(
        cdBuf.readUInt32LE(offset),
        0x02_01_4b_50,
        `Invalid ZIP central header in ${zipPath}`,
      );
      const nameLen = cdBuf.readUInt16LE(offset + 28);
      const extraLen = cdBuf.readUInt16LE(offset + 30);
      const commentLen = cdBuf.readUInt16LE(offset + 32);
      const nextOffset = offset + 46 + nameLen + extraLen + commentLen;
      assert.ok(nextOffset <= cdBuf.length, `Truncated ZIP entry metadata in ${zipPath}`);
      const name = cdBuf
        .subarray(offset + 46, offset + 46 + nameLen)
        .toString('utf8')
        .replaceAll('\\', '/');
      entries.push(name);
      offset = nextOffset;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

function walkJsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkJsFiles(full));
    } else if (entry.name.endsWith('.js')) {
      results.push(full);
    }
  }
  return results;
}

function checkCommonManifest(manifest, label, version) {
  assert.equal(manifest.version, version, `${label} manifest version must match package.json`);
  assert.ok(
    typeof manifest.name === 'string' && manifest.name.length > 0 && manifest.name.length <= 30,
    `${label} name must be 1..30 characters (App Store limit)`,
  );
  assert.ok(
    typeof manifest.description === 'string' &&
      manifest.description.length > 0 &&
      manifest.description.length <= 132,
    `${label} description must be 1..132 characters (Chrome/Edge limit)`,
  );
  assert.equal('web_accessible_resources' in manifest, false, `${label} must not expose WAR`);
  assert.equal(
    'externally_connectable' in manifest,
    false,
    `${label} must not expose externally_connectable`,
  );

  const allPermEntries = [
    ...(manifest.permissions ?? []),
    ...(manifest.host_permissions ?? []),
    ...(manifest.optional_permissions ?? []),
    ...(manifest.optional_host_permissions ?? []),
  ];
  for (const perm of allPermEntries) {
    assert.equal(
      DISALLOWED_PERMISSIONS.has(perm),
      false,
      `${label} must not request disallowed permission "${perm}"`,
    );
    assert.equal(
      isDevHost(perm),
      false,
      `${label} production manifest must not include dev host "${perm}"`,
    );
  }
  for (const script of manifest.content_scripts ?? []) {
    for (const match of script.matches ?? []) {
      assert.equal(
        isDevHost(match),
        false,
        `${label} content_scripts must not match dev host "${match}"`,
      );
    }
  }
}

function checkManifestsAndArtifacts(version) {
  const chrome = readJson(path.join(OUTPUT_DIR, 'chrome-mv3', 'manifest.json'));
  const firefox = readJson(path.join(OUTPUT_DIR, 'firefox-mv2', 'manifest.json'));
  const safari = readJson(path.join(OUTPUT_DIR, 'safari-mv3', 'manifest.json'));

  checkCommonManifest(chrome, 'Chrome MV3', version);
  checkCommonManifest(firefox, 'Firefox MV2', version);
  checkCommonManifest(safari, 'Safari MV3', version);

  // Firefox AMO metadata requirements.
  assert.equal(firefox.browser_specific_settings?.gecko?.id, 'feed-sanity@feed-sanity.com');
  assert.deepEqual(firefox.browser_specific_settings?.gecko?.data_collection_permissions, {
    required: ['none'],
  });
  assert.ok(firefox.browser_specific_settings?.gecko?.strict_min_version);
  assert.ok(firefox.browser_specific_settings?.gecko_android?.strict_min_version);

  // Safari App Store policy enforcement: verify video downloads and support links
  // are present in Chrome MV3 (positive control so checks cannot go vacuous) and
  // completely tree-shaken out of the Safari MV3 production bundles.
  const safariForbiddenPatterns = [
    { label: 'support CTA label (Keep ... Alive)', test: (s) => /Keep [^`"']+ Alive/.test(s) },
    { label: 'support page URL (/support)', test: (s) => /\/support\b/.test(s) },
    {
      label: 'setup guide donation ask',
      test: (s) => s.includes('please consider a one-time or a monthly donation'),
    },
    { label: 'Facebook video_download feature', test: (s) => s.includes('video_download') },
    { label: 'Instagram ig_video_download feature', test: (s) => s.includes('ig_video_download') },
    {
      label: 'Truth Social ts_video_download feature',
      test: (s) => s.includes('ts_video_download'),
    },
    {
      label: 'video save helper (FetchRefused)',
      test: (s) => s.includes('the file could not be fetched from this page'),
    },
  ];
  const chromeBundles = walkJsFiles(path.join(OUTPUT_DIR, 'chrome-mv3')).map((f) =>
    fs.readFileSync(f, 'utf8'),
  );
  for (const pattern of safariForbiddenPatterns) {
    assert.ok(
      chromeBundles.some((code) => pattern.test(code)),
      `Positive control failed: expected ${pattern.label} in Chrome MV3 build`,
    );
  }
  for (const jsFile of walkJsFiles(path.join(OUTPUT_DIR, 'safari-mv3'))) {
    const code = fs.readFileSync(jsFile, 'utf8');
    for (const pattern of safariForbiddenPatterns) {
      assert.equal(
        pattern.test(code),
        false,
        `Safari App Store build must omit ${pattern.label} (found in ${path.relative(REPO_ROOT, jsFile)})`,
      );
    }
  }

  // Userscript header version check (read header prefix only).
  const userscriptPath = path.join(OUTPUT_DIR, 'userscript', 'feed-sanity.user.js');
  const header = readFilePrefixUtf8(userscriptPath, 4096);
  assert.match(
    header,
    new RegExp(`^// @version\\s+${version.replaceAll('.', '\\.')}$`, 'm'),
    'Userscript @version must match package.json version',
  );

  // Packaged zip archives must exist.
  for (const suffix of ['chrome', 'firefox', 'safari']) {
    const zipPath = path.join(OUTPUT_DIR, `feed-sanity-${version}-${suffix}.zip`);
    assert.ok(fs.existsSync(zipPath), `Missing packaged archive: ${zipPath}`);
  }
}

function checkSourcesArchive(version) {
  const sourcesZip = path.join(OUTPUT_DIR, `feed-sanity-${version}-sources.zip`);
  assert.ok(fs.existsSync(sourcesZip), `Missing packaged archive: ${sourcesZip}`);
  const sizeBytes = fs.statSync(sourcesZip).size;
  assert.ok(
    sizeBytes <= 5 * 1024 * 1024,
    `AMO sources.zip is unexpectedly large (${(sizeBytes / 1024 / 1024).toFixed(2)} MB > 5 MB)`,
  );

  const entries = listZipEntries(sourcesZip, sizeBytes);
  const entrySet = new Set(entries);
  for (const required of REQUIRED_SOURCES_FILES) {
    assert.ok(entrySet.has(required), `AMO sources.zip is missing required file: ${required}`);
  }
  for (const entry of entries) {
    for (const prefix of FORBIDDEN_SOURCES_PREFIXES) {
      assert.equal(
        entry.startsWith(prefix),
        false,
        `AMO sources.zip must not include "${entry}" (matched forbidden prefix "${prefix}")`,
      );
    }
    const lower = entry.toLowerCase();
    for (const ext of FORBIDDEN_SOURCES_EXTENSIONS) {
      assert.equal(
        lower.endsWith(ext),
        false,
        `AMO sources.zip must not include archive/key file "${entry}"`,
      );
    }
    assert.equal(
      lower.startsWith('.env') || lower.includes('/.env'),
      false,
      `AMO sources.zip must not include env file "${entry}"`,
    );
  }
  return { entries: entries.length, sizeKb: Math.round(sizeBytes / 1024) };
}

function checkStoreDocsAndMetadata() {
  for (const rel of REQUIRED_STORE_DOCS) {
    const full = path.join(REPO_ROOT, rel);
    assert.ok(fs.existsSync(full), `Missing store documentation file: ${rel}`);
  }

  const amoMeta = readJson(path.join(REPO_ROOT, 'store', 'firefox', 'amo-metadata.json'));
  const notes = amoMeta?.version?.approval_notes;
  assert.ok(
    typeof notes === 'string' && notes.length > 200,
    'AMO approval_notes must be populated',
  );
  for (const term of ['feed-sanity.com', 'Reddit', 'UNSAFE_VAR_ASSIGNMENT', 'BUILD.md']) {
    assert.ok(notes.includes(term), `AMO approval_notes should mention "${term}"`);
  }
}

function checkGraphicAssets() {
  for (const spec of REQUIRED_PNG_ASSETS) {
    const header = readPngHeader(path.join(REPO_ROOT, spec.rel));
    assert.equal(header.width, spec.width, `${spec.rel} width must be ${spec.width}`);
    assert.equal(header.height, spec.height, `${spec.rel} height must be ${spec.height}`);
    assert.equal(header.bitDepth, 8, `${spec.rel} must be 8-bit per channel`);
    if (spec.requireNoAlpha) {
      assert.equal(
        header.colorType,
        2,
        `${spec.rel} must be 24-bit RGB without alpha (colorType 2, got ${header.colorType})`,
      );
    }
  }
}

function main() {
  const pkg = readJson(path.join(REPO_ROOT, 'package.json'));
  assert.match(
    pkg.version,
    SEMVER_RE,
    `package.json version "${pkg.version}" must be store-safe numeric x.y.z`,
  );

  checkManifestsAndArtifacts(pkg.version);
  const sourcesStats = checkSourcesArchive(pkg.version);
  checkStoreDocsAndMetadata();
  checkGraphicAssets();

  console.log(
    `Store readiness checks passed for v${pkg.version} ` +
      `(sources.zip: ${sourcesStats.entries} files, ${sourcesStats.sizeKb} KB; ` +
      `${REQUIRED_PNG_ASSETS.length} store assets verified).`,
  );
}

main();
