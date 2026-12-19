// Runtime validators for `DiagnosticsReportV2` and `DiagnosticsEnvInfo`.
// Kept separate from `schema.ts` so content scripts never bundle ~300 lines of
// top-level schema combinators (only IPC receivers and the Node CLI import this).

import type { DiagnosticsEnvInfo, DiagnosticsReportV2 } from './schema.ts';
import type { Checker, ValidationResult } from './schema-codec.ts';
import { DIAG_SCHEMA_VERSION } from './schema.ts';
import {
  runChecker,
  vArray,
  vBoolean,
  vFiniteNumber,
  vLiteral,
  vNullable,
  vObject,
  vOneOf,
  vOptional,
  vRecord,
  vString,
  vUnknownRecord,
} from './schema-codec.ts';

function buildDiagnosticsEnvInfoChecker(): Checker {
  const vPermissionState = vOneOf(['required', 'granted', 'missing', 'unknown'] as const);
  return vObject({
    siteEnabled: vOptional(vBoolean),
    permissionState: vOptional(vPermissionState),
    registeredScripts: vOptional(vArray(vString)),
  });
}

function buildDiagnosticsReportV2Checker(): Checker {
  const vPermissionState = vOneOf(['required', 'granted', 'missing', 'unknown'] as const);
  const vCompactRect = vObject({
    x: vFiniteNumber,
    y: vFiniteNumber,
    w: vFiniteNumber,
    h: vFiniteNumber,
  });
  const vCornerOffset = vObject({ right: vFiniteNumber, bottom: vFiniteNumber });

  const vSanitizedNode = vObject({
    tag: vString,
    shadowBoundary: vOptional(vOneOf(['open', 'iframe'] as const)),
    parentIdx: vOptional(vFiniteNumber),
    role: vOptional(vString),
    testId: vOptional(vString),
    pagelet: vOptional(vString),
    dataIndex: vOptional(vString),
    dataType: vOptional(vString),
    fsAttrs: vOptional(vRecord(vString)),
    ariaStates: vOptional(vRecord(vString)),
    safeAriaLabel: vOptional(vString),
    safeTitle: vOptional(vString),
    adAttrNames: vOptional(vArray(vString)),
    inlineCssVarNames: vOptional(vArray(vString)),
    safeClasses: vOptional(vArray(vString)),
    textSummary: vOptional(vString),
    rect: vOptional(vCompactRect),
  });

  return vObject({
    schemaVersion: vLiteral(DIAG_SCHEMA_VERSION),
    capturedAtUtc: vString,
    env: vObject({
      version: vString,
      build: vString,
      browserFamily: vString,
      osFamily: vString,
      viewport: vObject({ width: vFiniteNumber, height: vFiniteNumber, dpr: vFiniteNumber }),
      prefersColorScheme: vString,
      prefersReducedMotion: vBoolean,
      trustedTypesRequired: vBoolean,
      documentReadyState: vString,
      conflictingExtensions: vArray(vString),
    }),
    site: vObject({
      id: vString,
      displayName: vString,
      enabled: vBoolean,
      attached: vBoolean,
      pageType: vString,
      permissionState: vOptional(vPermissionState),
      registeredScripts: vOptional(vArray(vString)),
    }),
    config: vObject({
      modifiedOptions: vUnknownRecord,
      customFilters: vObject({
        total: vFiniteNumber,
        runnable: vFiniteNumber,
        invalid: vFiniteNumber,
        conditionKinds: vArray(vString),
        actionKinds: vArray(vString),
        usesContentSignals: vBoolean,
      }),
    }),
    health: vObject({
      badge: vObject({
        count: vFiniteNumber,
        failed: vBoolean,
        paused: vOptional(vBoolean),
      }),
      features: vArray(
        vObject({
          id: vString,
          state: vOneOf(['off', 'running', 'failed'] as const),
          errors: vFiniteNumber,
          lastError: vNullable(vString),
        }),
      ),
      bridge: vObject({
        state: vOneOf([
          'not-used',
          'not started',
          'connecting',
          'connected',
          'unavailable',
        ] as const),
        problem: vNullable(vString),
        readers: vArray(vString),
        toggles: vArray(vString),
        actions: vArray(vString),
        mounts: vArray(vString),
        failures: vObject({
          timeout: vFiniteNumber,
          detached: vFiniteNumber,
          failed: vFiniteNumber,
        }),
      }),
      domEnv: vObject({
        pierceShadow: vBoolean,
        includeIframes: vBoolean,
        shadowRootCount: vFiniteNumber,
        iframeCount: vFiniteNumber,
        directShadowHookActive: vBoolean,
        mutationsPerSec10s: vFiniteNumber,
        topMutatedTag: vNullable(vString),
      }),
      mountedStyles: vArray(vString),
      htmlFlags: vArray(vString),
      boot: vOptional(
        vObject({
          initialReadyState: vString,
          featuresStartedMs: vNullable(vFiniteNumber),
          earlyThemeCacheHit: vBoolean,
        }),
      ),
    }),
    filters: vArray(
      vObject({
        scope: vString,
        active: vBoolean,
        paused: vBoolean,
        guardTripped: vBoolean,
        guardBurst: vOptional(
          vObject({ hidden: vFiniteNumber, visible: vFiniteNumber, windowMs: vFiniteNumber }),
        ),
        itemStats: vOptional(
          vObject({
            started: vBoolean,
            tracked: vFiniteNumber,
            withId: vFiniteNumber,
            withoutId: vFiniteNumber,
            identifying: vFiniteNumber,
            unrecognised: vFiniteNumber,
          }),
        ),
        ledger: vObject({
          total: vFiniteNumber,
          items: vFiniteNumber,
          aux: vFiniteNumber,
          shields: vFiniteNumber,
          buckets: vRecord(vFiniteNumber),
        }),
      }),
    ),
    theming: vOptional(
      vObject({
        mode: vString,
        themeId: vNullable(vString),
        palette: vNullable(
          vObject({
            colorScheme: vOneOf(['dark', 'light'] as const),
            background: vString,
            surface: vString,
            surfaceAlt: vString,
            text: vString,
            accent: vString,
          }),
        ),
        hostScheme: vObject({
          detected: vOneOf(['dark', 'light', 'unknown'] as const),
          confirmed: vBoolean,
          source: vString,
        }),
        effectsMode: vString,
        backdrop: vObject({
          key: vNullable(vString),
          surfaceFinish: vNullable(vString),
          connected: vBoolean,
          renderer: vOneOf(['webgl2', 'canvas2d', 'css', 'none'] as const),
          glslErrorCount: vFiniteNumber,
          lastGlslError: vNullable(vString),
        }),
        cssom: vObject({
          readableSheets: vFiniteNumber,
          crossOriginSkippedSheets: vFiniteNumber,
          adaptiveRulesGenerated: vFiniteNumber,
          ruleCapHit: vBoolean,
        }),
        healer: vObject({
          active: vBoolean,
          deferred: vBoolean,
          healedElements: vFiniteNumber,
          pendingQueue: vFiniteNumber,
          dynamicRings: vFiniteNumber,
        }),
        customCssBytes: vFiniteNumber,
        hasExternalCssUrl: vBoolean,
        audit: vOptional(
          vObject({
            score: vFiniteNumber,
            totalChecked: vFiniteNumber,
            summary: vObject({
              contrast: vFiniteNumber,
              polarityLeak: vFiniteNumber,
              layoutShift: vFiniteNumber,
              headerOcclusion: vFiniteNumber,
            }),
            topViolations: vArray(vUnknownRecord),
          }),
        ),
      }),
    ),
    docks: vArray(
      vObject({
        tagPrefix: vString,
        visible: vBoolean,
        mounted: vOptional(vBoolean),
        placement: vObject({
          right: vFiniteNumber,
          bottom: vFiniteNumber,
          dockHeight: vFiniteNumber,
        }),
        initialPlacement: vOptional(vCornerOffset),
        appliedPlacement: vOptional(vNullable(vCornerOffset)),
        repositionCount: vOptional(vFiniteNumber),
        resolveSteps: vFiniteNumber,
        hitMaxSteps: vBoolean,
        matchedObstacles: vArray(vObject({ desc: vString, rect: vCompactRect })),
        cornerStackHits: vArray(
          vObject({
            desc: vString,
            rect: vCompactRect,
            verdict: vString,
            position: vString,
            zIndex: vString,
            overflowY: vString,
          }),
        ),
      }),
    ),
    networkTap: vOptional(
      vObject({
        active: vBoolean,
        totalMatched: vFiniteNumber,
        totalTransformed: vFiniteNumber,
        totalObserved: vOptional(vFiniteNumber),
        totalErrors: vFiniteNumber,
        rules: vArray(
          vObject({
            id: vString,
            kind: vOptional(vOneOf(['transform', 'observe'] as const)),
            matched: vFiniteNumber,
            transformed: vFiniteNumber,
            observed: vOptional(vFiniteNumber),
            errors: vFiniteNumber,
          }),
        ),
        lastError: vOptional(vObject({ ruleId: vString, phase: vString, message: vString })),
      }),
    ),
    locators: vArray(
      vObject({
        name: vString,
        mode: vOneOf(['any', 'first'] as const),
        optional: vBoolean,
        overridden: vBoolean,
        neverFound: vBoolean,
        lookups: vFiniteNumber,
        found: vFiniteNumber,
        strategies: vArray(
          vObject({
            selector: vString,
            seen: vNullable(vString),
            state: vOneOf(['ready', 'waiting', 'invalid'] as const),
            lookups: vFiniteNumber,
            found: vFiniteNumber,
            errors: vFiniteNumber,
            lastFoundAgoSec: vNullable(vFiniteNumber),
          }),
        ),
      }),
    ),
    extraSections: vOptional(vArray(vObject({ title: vString, lines: vArray(vString) }))),
    recentEvents: vArray(
      vObject({
        offsetSec: vFiniteNumber,
        kind: vString,
        scope: vString,
        message: vString,
      }),
    ),
    inspectedElement: vOptional(
      vObject({
        pickedAtViewport: vObject({ x: vFiniteNumber, y: vFiniteNumber }),
        target: vSanitizedNode,
        ancestors: vArray(vSanitizedNode),
        localSubtree: vArray(vSanitizedNode),
        styles: vObject({
          rect: vCompactRect,
          display: vString,
          visibility: vString,
          opacity: vString,
          position: vString,
          zIndex: vString,
          overflow: vString,
          backdropFilter: vString,
          transform: vString,
          isolation: vString,
          pointerEvents: vString,
          color: vString,
          backgroundColor: vString,
          borderColor: vOptional(vString),
          backgroundImage: vOptional(vString),
          parentBackgroundColor: vNullable(vString),
          bgDeltaL: vNullable(vFiniteNumber),
          textContrastRatio: vNullable(vFiniteNumber),
          boxShadow: vString,
          cssVars: vRecord(vString),
        }),
        winningRules: vArray(
          vObject({
            property: vString,
            source: vString,
            layer: vNullable(vString),
            selector: vString,
            value: vString,
            important: vBoolean,
          }),
        ),
        matchingLocators: vArray(vString),
        matchedSurfaceSlots: vOptional(vArray(vString)),
        ancestorSurfaceSlots: vOptional(vArray(vString)),
        trackedItemVerdict: vOptional(
          vObject({
            scope: vString,
            flags: vRecord(vBoolean),
            hideReason: vNullable(vString),
            matchedCustomRuleCount: vFiniteNumber,
            hasHiddenAttr: vNullable(vString),
          }),
        ),
        pageWorldTrace: vOptional(
          vObject({
            componentChain: vArray(vObject({ depth: vFiniteNumber, name: vString })),
            adSchemaKeysPresent: vArray(vString),
          }),
        ),
      }),
    ),
  });
}

let cachedReportChecker: Checker | undefined;
let cachedEnvInfoChecker: Checker | undefined;

/** Single source of truth runtime validator for `fs-diag-v2` bundles (IPC + CLI). */
export function validateDiagnosticsReportV2(value: unknown): ValidationResult<DiagnosticsReportV2> {
  cachedReportChecker ??= buildDiagnosticsReportV2Checker();
  return runChecker<DiagnosticsReportV2>(cachedReportChecker, value);
}

/** Single source of truth runtime validator for `DiagnosticsEnvInfo` IPC replies. */
export function validateDiagnosticsEnvInfo(value: unknown): ValidationResult<DiagnosticsEnvInfo> {
  cachedEnvInfoChecker ??= buildDiagnosticsEnvInfoChecker();
  return runChecker<DiagnosticsEnvInfo>(cachedEnvInfoChecker, value);
}
