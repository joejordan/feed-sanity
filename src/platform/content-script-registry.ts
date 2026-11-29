/** Minimal `browser.scripting` dynamic-registration surface shared by Safari and optional sites. */
export interface ContentScriptRegistry<T extends { readonly id: string }> {
  getRegisteredContentScripts: (filter?: { ids?: string[] }) => Promise<Array<{ id: string }>>;
  registerContentScripts: (scripts: T[]) => Promise<void>;
  updateContentScripts: (scripts: T[]) => Promise<void>;
  unregisterContentScripts?: (filter?: { ids?: string[] }) => Promise<void>;
}

/**
 * Updates the `scripts` already registered (`existingIds`) and registers the rest.
 * If the browser rejects either call (stale or conflicting registration state),
 * unregisters every id in `scripts` and registers them all again.
 */
export async function upsertContentScripts<T extends { readonly id: string }>(
  registry: ContentScriptRegistry<T>,
  scripts: readonly T[],
  existingIds: ReadonlySet<string>,
): Promise<void> {
  const toUpdate = scripts.filter((script) => existingIds.has(script.id));
  const toRegister = scripts.filter((script) => !existingIds.has(script.id));
  try {
    if (toUpdate.length > 0) {
      await registry.updateContentScripts(toUpdate);
    }
    if (toRegister.length > 0) {
      await registry.registerContentScripts(toRegister);
    }
  } catch {
    if (registry.unregisterContentScripts) {
      await registry
        .unregisterContentScripts({ ids: scripts.map((script) => script.id) })
        .catch(() => undefined);
    }
    await registry.registerContentScripts([...scripts]);
  }
}
