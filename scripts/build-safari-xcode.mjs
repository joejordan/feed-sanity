// Wraps `.output/safari-mv3` in a branded Xcode Safari Web Extension app using
// Apple's `xcrun safari-web-extension-converter`, generates AppIcon assets via
// `sips`, builds with `xcodebuild` (signed with Apple Development by default on
// macOS), and optionally registers + opens the built app.
//
// Usage:
//   node scripts/build-safari-xcode.mjs [--sync] [--all-platforms] [--release] [--archive] [--upload] [--no-sign] [--open] [--skip-build] [--skip-wxt] [--ios-sim]

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT_DIR, '.output', 'safari-mv3');
const XCODE_OUT_DIR = path.join(ROOT_DIR, '.output', 'safari-xcode');
const PROJECT_DIR = path.join(XCODE_OUT_DIR, 'Feed Sanity');
const XCODEPROJ = path.join(PROJECT_DIR, 'Feed Sanity.xcodeproj');
const BUILD_DIR = path.join(XCODE_OUT_DIR, 'build');
const APP_NAME = 'Feed Sanity';
// Match `--app-name` casing so `safari-web-extension-converter` keeps the parent
// app and `.appex` bundle identifiers aligned for Xcode's ValidateEmbeddedBinary.
// Permanent once the App Store app record exists: never change it after that.
const BUNDLE_ID = 'com.feed-sanity.Feed-Sanity';

const MAC_ICON_SOURCE = path.join(ROOT_DIR, 'assets', 'safari', 'macos-app-icon-1024.png');
const IOS_ICON_SOURCE = path.join(ROOT_DIR, 'assets', 'safari', 'ios-app-icon-1024.png');
const FALLBACK_ICON_SOURCE = path.join(ROOT_DIR, 'public', 'icon', 'icon-128.png');

const MAC_ICON_SIZES = [
  ['mac-icon-16@1x.png', 16],
  ['mac-icon-16@2x.png', 32],
  ['mac-icon-32@1x.png', 32],
  ['mac-icon-32@2x.png', 64],
  ['mac-icon-128@1x.png', 128],
  ['mac-icon-128@2x.png', 256],
  ['mac-icon-256@1x.png', 256],
  ['mac-icon-256@2x.png', 512],
  ['mac-icon-512@1x.png', 512],
  ['mac-icon-512@2x.png', 1024],
];

const BRANDED_MAIN_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'">
    <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
    <title>Feed Sanity for Safari</title>
    <link rel="stylesheet" href="../Style.css">
    <script src="../Script.js" defer></script>
</head>
<body>
    <main class="shell">
        <div class="hero">
            <img class="mark" src="../Icon.png" width="96" height="96" alt="Feed Sanity Icon">
            <h1>Feed Sanity</h1>
            <p class="tagline">Your feed, minus the noise.</p>
        </div>

        <section class="status-card" aria-live="polite">
            <p class="platform-ios">Turn on Feed Sanity in Settings &rarr; Apps &rarr; Safari &rarr; Extensions, then allow access on your supported feeds.</p>
            <p class="platform-mac state-unknown">Turn on Feed Sanity in Safari Extensions settings to start filtering and theming your feeds.</p>
            <p class="platform-mac state-on">Feed Sanity is enabled in Safari. You can manage site permissions anytime in Safari Settings.</p>
            <p class="platform-mac state-off">Feed Sanity is currently off in Safari. Enable it below to activate filtering and themes.</p>
        </section>

        <ol class="steps">
            <li><span class="step-num">1</span><span>Enable <strong>Feed Sanity</strong> in Safari Extensions.</span></li>
            <li><span class="step-num">2</span><span>Allow access on supported sites and click the toolbar icon to customize.</span></li>
        </ol>

        <ul class="sites" aria-label="Supported sites">
            <li>Facebook</li>
            <li>X</li>
            <li>YouTube</li>
            <li>Hacker News</li>
            <li>Truth Social</li>
            <li class="experimental">Instagram</li>
            <li class="experimental">Reddit</li>
            <li class="experimental">Gmail</li>
        </ul>

        <button class="platform-mac open-preferences" type="button">Quit and Open Safari Extensions Preferences…</button>
    </main>
</body>
</html>
`;

const BRANDED_STYLE_CSS = `* {
    box-sizing: border-box;
    -webkit-user-select: none;
    -webkit-user-drag: none;
    cursor: default;
}

:root {
    color-scheme: light dark;
    --bg: #f8fafc;
    --surface: #eef3f9;
    --card: #ffffff;
    --border: rgba(23, 54, 102, 0.14);
    --text: #070b1f;
    --muted: #4a5a7a;
    --accent: #0b6b8f;
    --accent-soft: rgba(11, 107, 143, 0.12);
    --accent-fg: #ffffff;
    --shadow: 0 12px 32px rgba(7, 11, 31, 0.1);
}

@media (prefers-color-scheme: dark) {
    :root {
        --bg: #070b1f;
        --surface: #0e1a3d;
        --card: #101e46;
        --border: rgba(159, 179, 209, 0.2);
        --text: #fffcee;
        --muted: #9fb3d1;
        --accent: #5be9e0;
        --accent-soft: rgba(91, 233, 224, 0.14);
        --accent-fg: #070b1f;
        --shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
    }
}

html,
body {
    height: 100%;
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
    font-size: 14px;
    line-height: 1.45;
}

body {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
}

.shell {
    width: 100%;
    max-width: 420px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 18px;
    text-align: center;
}

.hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
}

.mark {
    border-radius: 22px;
    box-shadow: var(--shadow);
}

h1 {
    margin: 8px 0 0;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.02em;
}

.tagline {
    margin: 0;
    color: var(--muted);
    font-size: 13px;
}

.status-card {
    width: 100%;
    padding: 14px 16px;
    border-radius: 12px;
    background: var(--card);
    border: 1px solid var(--border);
    box-shadow: var(--shadow);
}

.status-card p {
    margin: 0;
    font-size: 13px;
}

.steps {
    width: 100%;
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    text-align: left;
}

.steps li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 12px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--border);
    font-size: 13px;
}

.step-num {
    flex: none;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    font-weight: 700;
}

.sites {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
}

.sites li {
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
}

.sites li.experimental {
    background: var(--surface);
    color: var(--muted);
    border: 1px solid var(--border);
}

button.open-preferences {
    width: 100%;
    padding: 10px 16px;
    border: 0;
    border-radius: 10px;
    background: var(--accent);
    color: var(--accent-fg);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    transition: opacity 120ms ease, transform 120ms ease;
}

button.open-preferences:hover {
    opacity: 0.92;
}

button.open-preferences:active {
    transform: scale(0.99);
}

body:not(.platform-mac, .platform-ios) :is(.platform-mac, .platform-ios) {
    display: none;
}

body.platform-ios .platform-mac {
    display: none;
}

body.platform-mac .platform-ios {
    display: none;
}

body:not(.state-on, .state-off) :is(.state-on, .state-off) {
    display: none;
}

body.state-on :is(.state-off, .state-unknown) {
    display: none;
}

body.state-off :is(.state-on, .state-unknown) {
    display: none;
}
`;

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    ...options,
  });
}

function resizePng(src, dest, size) {
  run('sips', ['-z', String(size), String(size), src, '--out', dest], { capture: true });
}

function detectAppleDevelopmentTeam() {
  const envTeam = process.env.SAFARI_TEAM_ID?.trim();
  if (envTeam) {
    return envTeam;
  }
  try {
    const pem = run('security', ['find-certificate', '-c', 'Apple Development', '-p'], {
      capture: true,
    });
    const subject = execFileSync('openssl', ['x509', '-noout', '-subject'], {
      input: pem,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const match = /OU=([A-Z0-9]{10})\b/.exec(subject);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function setPlistValue(plistPath, key, value, type = 'string') {
  if (!fs.existsSync(plistPath)) {
    return;
  }
  try {
    run('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plistPath], { capture: true });
  } catch {
    run('/usr/libexec/PlistBuddy', ['-c', `Add :${key} ${type} ${value}`, plistPath], {
      capture: true,
    });
  }
}

function generateIcons(sharedAppDir, allPlatforms) {
  const macSource = fs.existsSync(MAC_ICON_SOURCE) ? MAC_ICON_SOURCE : FALLBACK_ICON_SOURCE;
  const iosSource = fs.existsSync(IOS_ICON_SOURCE) ? IOS_ICON_SOURCE : macSource;
  const appIconDir = path.join(sharedAppDir, 'Assets.xcassets', 'AppIcon.appiconset');
  const resizedCache = new Map();

  const writeIcon = (src, dest, size) => {
    if (size === 1024 && (src === MAC_ICON_SOURCE || src === IOS_ICON_SOURCE)) {
      fs.copyFileSync(src, dest);
      return;
    }
    const cacheKey = `${src}:${size}`;
    const cached = resizedCache.get(cacheKey);
    if (cached) {
      fs.copyFileSync(cached, dest);
      return;
    }
    resizePng(src, dest, size);
    resizedCache.set(cacheKey, dest);
  };

  if (fs.existsSync(appIconDir)) {
    for (const [filename, size] of MAC_ICON_SIZES) {
      const target = path.join(appIconDir, filename);
      if (fs.existsSync(target)) {
        writeIcon(macSource, target, size);
      }
    }
    if (allPlatforms) {
      const iosTarget = path.join(appIconDir, 'universal-icon-1024@1x.png');
      if (fs.existsSync(iosTarget)) {
        writeIcon(iosSource, iosTarget, 1024);
      }
    }
  }

  const uiIcon = path.join(sharedAppDir, 'Resources', 'Icon.png');
  if (fs.existsSync(path.dirname(uiIcon))) {
    writeIcon(macSource, uiIcon, 256);
  }

  const largeIcon = path.join(
    sharedAppDir,
    'Assets.xcassets',
    'LargeIcon.imageset',
    'icon-128.png',
  );
  if (fs.existsSync(largeIcon)) {
    writeIcon(macSource, largeIcon, 128);
  }

  const sourceLabel = macSource === MAC_ICON_SOURCE ? '1024px brand icon' : '128px fallback icon';
  console.log(`Generated AppIcon assets from ${sourceLabel}.`);
}

const MACOS_MIN_VERSION = '14.0';
const IOS_MIN_VERSION = '17.0';

function syncXcodeProjectSettings(marketingVersion) {
  const xcprojPath = path.join(XCODEPROJ, 'project.xcproj');
  if (fs.existsSync(xcprojPath)) {
    const updated = fs
      .readFileSync(xcprojPath, 'utf8')
      .replaceAll(
        /"MARKETING_VERSION"\s*:\s*"[^"]*"/g,
        `"MARKETING_VERSION": "${marketingVersion}"`,
      )
      .replaceAll(
        /"MACOSX_DEPLOYMENT_TARGET"\s*:\s*"[^"]*"/g,
        `"MACOSX_DEPLOYMENT_TARGET": "${MACOS_MIN_VERSION}"`,
      )
      .replaceAll(
        /"IPHONEOS_DEPLOYMENT_TARGET"\s*:\s*"[^"]*"/g,
        `"IPHONEOS_DEPLOYMENT_TARGET": "${IOS_MIN_VERSION}"`,
      );
    fs.writeFileSync(xcprojPath, updated, 'utf8');
  }

  const pbxprojPath = path.join(XCODEPROJ, 'project.pbxproj');
  if (fs.existsSync(pbxprojPath)) {
    const updated = fs
      .readFileSync(pbxprojPath, 'utf8')
      .replaceAll(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${marketingVersion};`)
      .replaceAll(
        /MACOSX_DEPLOYMENT_TARGET = [^;]+;/g,
        `MACOSX_DEPLOYMENT_TARGET = ${MACOS_MIN_VERSION};`,
      )
      .replaceAll(
        /IPHONEOS_DEPLOYMENT_TARGET = [^;]+;/g,
        `IPHONEOS_DEPLOYMENT_TARGET = ${IOS_MIN_VERSION};`,
      );
    fs.writeFileSync(pbxprojPath, updated, 'utf8');
  }
}

function customizeContainerApp(sharedAppDir, macAppDir, iosAppDir) {
  const mainHtml = path.join(sharedAppDir, 'Resources', 'Base.lproj', 'Main.html');
  const styleCss = path.join(sharedAppDir, 'Resources', 'Style.css');
  if (!fs.existsSync(mainHtml)) {
    throw new Error(`Expected Safari container Main.html at ${mainHtml}`);
  }
  fs.writeFileSync(mainHtml, BRANDED_MAIN_HTML, 'utf8');
  fs.writeFileSync(styleCss, BRANDED_STYLE_CSS, 'utf8');

  const macInfoPlist = path.join(macAppDir, 'Info.plist');
  setPlistValue(macInfoPlist, 'LSApplicationCategoryType', 'public.app-category.productivity');
  // Export compliance: no encryption beyond what Apple's OS frameworks provide.
  setPlistValue(macInfoPlist, 'ITSAppUsesNonExemptEncryption', 'false', 'bool');

  if (iosAppDir) {
    const iosInfoPlist = path.join(iosAppDir, 'Info.plist');
    setPlistValue(iosInfoPlist, 'ITSAppUsesNonExemptEncryption', 'false', 'bool');
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const marketingVersion =
    typeof pkg.version === 'string' && pkg.version !== '0.0.0' ? pkg.version : '1.0';
  syncXcodeProjectSettings(marketingVersion);
}

function registerAppex(builtApp) {
  const appex = path.join(builtApp, 'Contents', 'PlugIns', `${APP_NAME} Extension.appex`);
  if (fs.existsSync(appex)) {
    run('pluginkit', ['-a', appex], { capture: true });
    return appex;
  }
  return null;
}

function detectCodesignIdentity(teamId) {
  try {
    const output = run('security', ['find-identity', '-v', '-p', 'codesigning'], {
      capture: true,
    });
    for (const line of output.split(/\r?\n/)) {
      if (!line.includes('Apple Development:')) {
        continue;
      }
      const hashMatch = /\b([A-F0-9]{40})\b/.exec(line);
      if (hashMatch && (!teamId || line.includes(`(${teamId})`) || line.includes(teamId))) {
        return hashMatch[1];
      }
    }
    const fallbackMatch = /\b([A-F0-9]{40})\b.*"Apple Development:/.exec(output);
    if (fallbackMatch) {
      return fallbackMatch[1];
    }
  } catch {
    // Fall back to the generic Apple Development label.
  }
  return 'Apple Development';
}

function syncBuiltAppResources(builtApp, teamId) {
  const appex = path.join(builtApp, 'Contents', 'PlugIns', `${APP_NAME} Extension.appex`);
  const resourcesDir = path.join(appex, 'Contents', 'Resources');
  if (!fs.existsSync(builtApp) || !fs.existsSync(appex) || !fs.existsSync(resourcesDir)) {
    return false;
  }

  // Mirror `.output/safari-mv3` cleanly into the `.appex` Resources folder so
  // stale hashed chunks (e.g. old `chunks/popup-*.js`) never accumulate.
  fs.rmSync(resourcesDir, { recursive: true, force: true });
  fs.cpSync(EXT_DIR, resourcesDir, { recursive: true });

  if (teamId) {
    const signIdentity = detectCodesignIdentity(teamId);
    // Re-sign the embedded extension first, then the host app, preserving each
    // binary's existing Xcode-generated entitlements.
    run('codesign', [
      '--force',
      '--sign',
      signIdentity,
      '--preserve-metadata=entitlements',
      '--timestamp=none',
      appex,
    ]);
    run('codesign', [
      '--force',
      '--sign',
      signIdentity,
      '--preserve-metadata=entitlements',
      '--timestamp=none',
      builtApp,
    ]);
    run('codesign', ['--verify', '--deep', '--strict', builtApp]);
  }
  registerAppex(builtApp);
  console.log(`Synced and re-signed Safari extension at ${appex}`);
  return true;
}

const KNOWN_FLAGS = new Set([
  '--sync',
  '--all-platforms',
  '--release',
  '--archive',
  '--upload',
  '--no-sign',
  '--open',
  '--skip-build',
  '--skip-wxt',
  '--ios-sim',
  '--help',
  '-h',
]);

function printUsage() {
  console.log(
    [
      'Usage: node scripts/build-safari-xcode.mjs [flags]',
      '',
      'Flags:',
      '  --sync           Fast incremental update of .appex resources (Debug macOS only)',
      '  --all-platforms  Generate universal macOS + iOS Xcode targets',
      '  --release        Build in Release configuration (Automatic signing by default)',
      '  --archive        Build a Release .xcarchive at .output/safari-xcode/Feed Sanity.xcarchive',
      '  --upload         Archive, then export and upload the macOS app to App Store Connect',
      '  --no-sign        Build unsigned (CODE_SIGNING_ALLOWED=NO)',
      '  --open           Open the built macOS container app after building',
      '  --skip-build     Generate the Xcode project without running xcodebuild',
      '  --skip-wxt       Reuse existing .output/safari-mv3 instead of running pnpm build:safari',
      '  --ios-sim        Also build the iOS Simulator target (with --all-platforms)',
      '  --help, -h       Show this help message',
      '',
      'Environment:',
      '  SAFARI_TEAM_ID        Override Apple Development Team ID (otherwise auto-detected)',
      '  SAFARI_SIGN_IDENTITY  Override CODE_SIGN_IDENTITY (e.g. "Developer ID Application")',
      '  SAFARI_BUILD_NUMBER   CURRENT_PROJECT_VERSION; App Store Connect needs a new one per upload',
      '  ASC_KEY_PATH, ASC_KEY_ID, ASC_ISSUER_ID',
      '                        App Store Connect API key (.p8) for cloud signing and --upload',
    ].join('\n'),
  );
}

function resolveSigningArgs({ teamId, release, signIdentity, noSign }) {
  if (signIdentity && noSign) {
    throw new Error('SAFARI_SIGN_IDENTITY cannot be combined with --no-sign.');
  }
  if (signIdentity && !teamId) {
    throw new Error(
      'SAFARI_SIGN_IDENTITY is set, but no Apple Development Team ID was found. Set SAFARI_TEAM_ID explicitly.',
    );
  }
  if (release && !noSign && !teamId) {
    throw new Error(
      'Release/archive builds require an Apple Development Team ID (set SAFARI_TEAM_ID, or pass --no-sign to build unsigned).',
    );
  }
  if (!teamId) {
    return { args: ['CODE_SIGNING_ALLOWED=NO'], label: 'unsigned (CODE_SIGNING_ALLOWED=NO)' };
  }
  if (release && !signIdentity) {
    return {
      args: [`DEVELOPMENT_TEAM=${teamId}`, 'CODE_SIGN_STYLE=Automatic'],
      label: `Team ${teamId}, Automatic signing`,
    };
  }
  const identity = signIdentity || 'Apple Development';
  return {
    args: [
      `DEVELOPMENT_TEAM=${teamId}`,
      'CODE_SIGN_STYLE=Manual',
      `CODE_SIGN_IDENTITY=${identity}`,
    ],
    label: `Team ${teamId}, Manual (${identity})`,
  };
}

/** `xcodebuild` flags that authenticate with an App Store Connect API key, or `null`. */
function resolveAppStoreKeyArgs() {
  const keyPath = process.env.ASC_KEY_PATH?.trim();
  const keyId = process.env.ASC_KEY_ID?.trim();
  const issuerId = process.env.ASC_ISSUER_ID?.trim();
  if (!keyPath && !keyId && !issuerId) {
    return null;
  }
  if (!keyPath || !keyId || !issuerId) {
    throw new Error('Set all of ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID, or none of them.');
  }
  return [
    '-allowProvisioningUpdates',
    '-authenticationKeyPath',
    keyPath,
    '-authenticationKeyID',
    keyId,
    '-authenticationKeyIssuerID',
    issuerId,
  ];
}

/** Exports the archive for App Store Connect and uploads it in the same step. */
function uploadArchive(archivePath, teamId, appStoreKeyArgs) {
  const exportOptions = path.join(XCODE_OUT_DIR, 'ExportOptions.plist');
  fs.writeFileSync(
    exportOptions,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '  <key>method</key><string>app-store-connect</string>',
      '  <key>destination</key><string>upload</string>',
      '  <key>signingStyle</key><string>automatic</string>',
      `  <key>teamID</key><string>${teamId}</string>`,
      '</dict>',
      '</plist>',
      '',
    ].join('\n'),
    'utf8',
  );
  console.log('Exporting and uploading the archive to App Store Connect...');
  run('xcodebuild', [
    '-exportArchive',
    '-archivePath',
    archivePath,
    '-exportOptionsPlist',
    exportOptions,
    '-exportPath',
    path.join(XCODE_OUT_DIR, 'export'),
    ...appStoreKeyArgs,
  ]);
  console.log(
    'Uploaded. The build appears in App Store Connect once Apple finishes processing it.',
  );
}

function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
    printUsage();
    return;
  }
  const unknownFlags = rawArgs.filter((arg) => !KNOWN_FLAGS.has(arg));
  if (unknownFlags.length > 0) {
    throw new Error(
      `Unknown flag(s): ${unknownFlags.join(', ')}. Run with --help for supported flags.`,
    );
  }

  if (process.platform !== 'darwin') {
    throw new Error('scripts/build-safari-xcode.mjs requires macOS with Xcode installed.');
  }

  const args = new Set(rawArgs);
  const syncOnly = args.has('--sync');
  const allPlatforms = args.has('--all-platforms');
  const upload = args.has('--upload');
  const archive = args.has('--archive') || upload;
  const release = args.has('--release') || archive;
  const configuration = release ? 'Release' : 'Debug';
  const noSign = args.has('--no-sign');
  const shouldOpen = args.has('--open');
  const skipBuild = args.has('--skip-build');
  const iosSim = args.has('--ios-sim');
  const skipWxt = args.has('--skip-wxt');
  const signIdentity = process.env.SAFARI_SIGN_IDENTITY?.trim() || '';

  if (syncOnly && (allPlatforms || release || skipBuild || iosSim)) {
    throw new Error(
      '--sync is only supported for incremental Debug macOS builds (cannot combine with --release, --archive, --all-platforms, --skip-build, or --ios-sim).',
    );
  }
  if (syncOnly && signIdentity) {
    throw new Error(
      '--sync re-signs with the local Apple Development certificate and cannot be combined with SAFARI_SIGN_IDENTITY.',
    );
  }
  if (archive && (skipBuild || shouldOpen || iosSim)) {
    throw new Error('--archive cannot be combined with --skip-build, --open, or --ios-sim.');
  }
  if (signIdentity && noSign) {
    throw new Error('SAFARI_SIGN_IDENTITY cannot be combined with --no-sign.');
  }
  const appStoreKeyArgs = resolveAppStoreKeyArgs();
  if (upload && (noSign || !appStoreKeyArgs)) {
    throw new Error('--upload needs signing and ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID.');
  }
  if (upload && (syncOnly || skipBuild)) {
    throw new Error('--upload cannot be combined with --sync or --skip-build.');
  }
  const buildNumber = process.env.SAFARI_BUILD_NUMBER?.trim();
  if (buildNumber && !/^\d+(\.\d+){0,2}$/.test(buildNumber)) {
    throw new Error('SAFARI_BUILD_NUMBER must be up to three dot-separated integers.');
  }

  const teamId = noSign ? null : detectAppleDevelopmentTeam();
  const signing = skipBuild ? null : resolveSigningArgs({ teamId, release, signIdentity, noSign });

  if (!skipWxt || !fs.existsSync(path.join(EXT_DIR, 'manifest.json'))) {
    run('pnpm', ['build:safari']);
  }

  const builtApp = path.join(BUILD_DIR, `${APP_NAME}.app`);

  // Fast incremental update path (~1s): update `.appex/Contents/Resources/`,
  // re-sign preserving entitlements, verify signature, and re-register via pluginkit.
  if (syncOnly && syncBuiltAppResources(builtApp, teamId)) {
    if (shouldOpen) {
      run('open', [builtApp]);
    }
    return;
  }

  fs.rmSync(XCODE_OUT_DIR, { recursive: true, force: true });
  const converterArgs = [
    'safari-web-extension-converter',
    EXT_DIR,
    '--project-location',
    XCODE_OUT_DIR,
    '--app-name',
    APP_NAME,
    '--bundle-identifier',
    BUNDLE_ID,
    '--swift',
    '--no-open',
    '--no-prompt',
    '--force',
    '--copy-resources',
    ...(allPlatforms ? [] : ['--macos-only']),
  ];
  const converterOutput = run('xcrun', converterArgs, { capture: true });
  process.stdout.write(converterOutput);
  if (/Warning:/i.test(converterOutput)) {
    throw new Error(`safari-web-extension-converter emitted warnings:\n${converterOutput}`);
  }

  const sharedAppDir = path.join(PROJECT_DIR, allPlatforms ? 'Shared (App)' : APP_NAME);
  const macAppDir = path.join(PROJECT_DIR, allPlatforms ? 'macOS (App)' : APP_NAME);
  const iosAppDir = allPlatforms ? path.join(PROJECT_DIR, 'iOS (App)') : null;
  generateIcons(sharedAppDir, allPlatforms);
  customizeContainerApp(sharedAppDir, macAppDir, iosAppDir);

  if (skipBuild || !signing) {
    console.log(`Generated Xcode project at ${XCODEPROJ}`);
    return;
  }

  const macScheme = allPlatforms ? `${APP_NAME} (macOS)` : APP_NAME;
  const macXcodeBaseArgs = [
    '-project',
    XCODEPROJ,
    '-scheme',
    macScheme,
    '-configuration',
    configuration,
    ...signing.args,
    ...(buildNumber ? [`CURRENT_PROJECT_VERSION=${buildNumber}`] : []),
    // With an App Store Connect API key, Xcode fetches cloud-managed certificates and
    // profiles itself, so CI needs no .p12 or provisioning profile.
    ...(appStoreKeyArgs ?? []),
  ];

  if (archive) {
    const archivePath = path.join(XCODE_OUT_DIR, `${APP_NAME}.xcarchive`);
    console.log(`Archiving macOS app (${macScheme}, ${configuration}, ${signing.label})...`);
    run('xcodebuild', [...macXcodeBaseArgs, '-archivePath', archivePath, 'archive']);
    console.log(`Created Safari archive at ${archivePath}`);
    if (upload) {
      uploadArchive(archivePath, teamId, appStoreKeyArgs);
    }
    return;
  }

  console.log(`Building macOS app (${macScheme}, ${configuration}, ${signing.label})...`);
  run('xcodebuild', [...macXcodeBaseArgs, `CONFIGURATION_BUILD_DIR=${BUILD_DIR}`, 'build']);

  if (teamId) {
    run('codesign', ['--verify', '--deep', '--strict', builtApp]);
    const registered = registerAppex(builtApp);
    console.log(
      registered
        ? `Verified signature and registered Safari extension at ${registered}`
        : `Verified signature on ${builtApp}`,
    );
  }

  if (allPlatforms && iosSim) {
    console.log(`Building iOS Simulator target (${APP_NAME} (iOS), ${configuration})...`);
    run('xcodebuild', [
      '-project',
      XCODEPROJ,
      '-scheme',
      `${APP_NAME} (iOS)`,
      '-configuration',
      configuration,
      '-sdk',
      'iphonesimulator',
      'CODE_SIGNING_ALLOWED=NO',
      'build',
    ]);
  }

  if (shouldOpen) {
    run('open', [builtApp]);
  }
}

main();
