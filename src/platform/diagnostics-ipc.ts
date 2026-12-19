// Lightweight background IPC for Diagnostics: queries optional host permission
// state and dynamic content-script registrations so Diagnostics works even on
// unattached tabs or popped-out standalone Settings windows (zero extra permissions).

import type { DiagnosticsEnvInfo, DiagnosticsReportV2 } from '../diagnostics/schema';
import { isRecord } from '../core/storage';
import { isOptionalSite, optionalAccessApplies, SITE_MANIFEST } from '../sites/manifest';
import { BUILD_BROWSER } from './build-target';

export const GET_DIAGNOSTICS_ENV = 'feed-sanity/get-diagnostics-env';
export const GET_TAB_DIAGNOSTICS = 'feed-sanity/get-tab-diagnostics';

export interface GetDiagnosticsEnvMessage {
  readonly type: typeof GET_DIAGNOSTICS_ENV;
  readonly siteId: string;
}

export interface GetTabDiagnosticsOptions {
  readonly includeAudit?: boolean;
  readonly detailedDocks?: boolean;
  readonly includeEnvInfo?: boolean;
}

export interface GetTabDiagnosticsMessage extends GetTabDiagnosticsOptions {
  readonly type: typeof GET_TAB_DIAGNOSTICS;
}

export function getDiagnosticsEnvMessage(siteId: string): GetDiagnosticsEnvMessage {
  return { type: GET_DIAGNOSTICS_ENV, siteId };
}

export function parseGetDiagnosticsEnvMessage(message: unknown): string | null {
  if (
    isRecord(message) &&
    message.type === GET_DIAGNOSTICS_ENV &&
    typeof message.siteId === 'string' &&
    message.siteId.length > 0
  ) {
    return message.siteId;
  }
  return null;
}

export function getTabDiagnosticsMessage(
  options: boolean | GetTabDiagnosticsOptions = false,
): GetTabDiagnosticsMessage {
  const normalized: GetTabDiagnosticsOptions =
    typeof options === 'boolean' ? { includeAudit: options } : options;
  return {
    type: GET_TAB_DIAGNOSTICS,
    ...(normalized.includeAudit ? { includeAudit: true } : {}),
    ...(normalized.detailedDocks ? { detailedDocks: true } : {}),
    ...(normalized.includeEnvInfo ? { includeEnvInfo: true } : {}),
  };
}

export function parseGetTabDiagnosticsMessage(message: unknown):
  | {
      readonly matched: true;
      readonly includeAudit: boolean;
      readonly detailedDocks: boolean;
      readonly includeEnvInfo: boolean;
    }
  | { readonly matched: false } {
  if (isRecord(message) && message.type === GET_TAB_DIAGNOSTICS) {
    return {
      matched: true,
      includeAudit: message.includeAudit === true,
      detailedDocks: message.detailedDocks === true,
      includeEnvInfo: message.includeEnvInfo === true,
    };
  }
  return { matched: false };
}

export function isDiagnosticsEnvInfo(value: unknown): value is DiagnosticsEnvInfo {
  if (!isRecord(value)) {
    return false;
  }
  if (value.siteEnabled !== undefined && typeof value.siteEnabled !== 'boolean') {
    return false;
  }
  if (
    value.permissionState !== undefined &&
    value.permissionState !== 'required' &&
    value.permissionState !== 'granted' &&
    value.permissionState !== 'missing' &&
    value.permissionState !== 'unknown'
  ) {
    return false;
  }
  if (
    value.registeredScripts !== undefined &&
    (!Array.isArray(value.registeredScripts) ||
      !value.registeredScripts.every((s) => typeof s === 'string'))
  ) {
    return false;
  }
  return true;
}

export function isDiagnosticsReportV2(value: unknown): value is DiagnosticsReportV2 {
  return (
    isRecord(value) &&
    value.schemaVersion === 2 &&
    typeof value.capturedAtUtc === 'string' &&
    isRecord(value.env) &&
    isRecord(value.site) &&
    typeof value.site.id === 'string' &&
    isRecord(value.config) &&
    isRecord(value.config.modifiedOptions) &&
    isRecord(value.config.customFilters) &&
    isRecord(value.health) &&
    Array.isArray(value.health.features) &&
    isRecord(value.health.bridge) &&
    Array.isArray(value.filters) &&
    Array.isArray(value.docks) &&
    Array.isArray(value.locators) &&
    Array.isArray(value.recentEvents)
  );
}

interface DiagnosticsEnvApi {
  readonly permissions?: {
    readonly contains: (perms: { readonly origins: string[] }) => Promise<boolean>;
  };
  readonly scripting?: {
    readonly getRegisteredContentScripts?: () => Promise<readonly { readonly id: string }[]>;
  };
}

/** Resolves host permission state and registered dynamic script IDs for `siteId` in the background. */
export async function resolveDiagnosticsEnv(
  siteId: string,
  api: DiagnosticsEnvApi,
  browser: string = BUILD_BROWSER,
): Promise<DiagnosticsEnvInfo> {
  const entry = SITE_MANIFEST.find((s) => s.id === siteId);

  const permissionPromise: Promise<NonNullable<DiagnosticsEnvInfo['permissionState']>> =
    (async () => {
      if (!entry) {
        return 'unknown';
      }
      if (!(optionalAccessApplies(browser) && isOptionalSite(entry))) {
        return 'required';
      }
      if (!api.permissions) {
        return 'unknown';
      }
      try {
        const granted = await api.permissions.contains({ origins: [...entry.matches] });
        return granted ? 'granted' : 'missing';
      } catch {
        return 'unknown';
      }
    })();

  const scriptsPromise: Promise<string[] | undefined> = (async () => {
    if (!api.scripting?.getRegisteredContentScripts) {
      return;
    }
    try {
      const scripts = await api.scripting.getRegisteredContentScripts();
      return scripts
        .map((s) => s.id)
        .filter((id) => id.includes(siteId))
        .sort();
    } catch {
      // Ignore environments where dynamic script inspection is unsupported.
    }
  })();

  const [permissionState, registeredScripts] = await Promise.all([
    permissionPromise,
    scriptsPromise,
  ]);

  return {
    permissionState,
    ...(registeredScripts ? { registeredScripts } : {}),
  };
}

/** Background `browser.runtime.onMessage` handler answering `GET_DIAGNOSTICS_ENV`. */
export function diagnosticsEnvListener(api: DiagnosticsEnvApi, expectedSenderId?: string) {
  return (
    message: unknown,
    sender: { readonly id?: string },
    sendResponse: (reply: DiagnosticsEnvInfo) => void,
  ): true | undefined => {
    if (expectedSenderId && sender.id !== expectedSenderId) {
      return;
    }
    const siteId = parseGetDiagnosticsEnvMessage(message);
    if (!siteId) {
      return;
    }
    void resolveDiagnosticsEnv(siteId, api).then(
      (info) => sendResponse(info),
      () => sendResponse({ permissionState: 'unknown' }),
    );
    return true;
  };
}
