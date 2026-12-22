import type { Options } from '../../core/options';
import type { SiteIdentity } from './options-dialog';
import type { OptionsPanel } from './panel';
import { mount } from '../mount';
import { primitivesCss } from '../primitives';
import { OptionsDialog } from './options-dialog';
import css from './options-dialog.css?inline';

const HOST_ID = 'feed_sanity_options';

/** Closes the open dialog, or undefined when none is open. */
let closeOpen: (() => void) | undefined;
/** Switches sections on the already-open dialog when deep-linked from the popup. */
let jumpOpenSection: ((section: string) => void) | undefined;

/** Closes the currently mounted Options dialog, if any. */
export function closeOptionsDialog(): void {
  closeOpen?.();
}

/**
 * Temporarily hides or restores the in-page Options dialog host (e.g. during
 * element picking). Closes/re-opens the inner modal `<dialog>` so the rest of
 * the page and sibling Shadow-DOM overlays (like the picker HUD Cancel button)
 * do not remain modal-inert while the dialog is hidden.
 */
export function setOptionsDialogHidden(hidden: boolean): void {
  const host = document.querySelector<HTMLElement>(`#${HOST_ID}`);
  if (!host) {
    return;
  }
  const dialogEl = host.shadowRoot?.querySelector<HTMLDialogElement>('dialog');
  if (hidden) {
    if (dialogEl?.open && typeof dialogEl.close === 'function') {
      dialogEl.close();
    }
    host.style.setProperty('display', 'none', 'important');
  } else {
    host.style.removeProperty('display');
    if (
      dialogEl &&
      host.isConnected &&
      !dialogEl.open &&
      typeof dialogEl.showModal === 'function'
    ) {
      try {
        dialogEl.showModal();
      } catch {
        // Ignore if another modal took the top layer or dialog is detached.
      }
    }
  }
}

export interface OpenOptionsDialogConfig {
  readonly site?: SiteIdentity;
  readonly siteEnabled?: boolean;
  readonly onToggleSite?: (enabled: boolean) => void | Promise<void>;
  readonly onSiteEnabledChange?: (listener: (enabled: boolean) => void) => () => void;
  readonly initialSection?: string;
  /** Opens these settings in their own window; resolves true once it shows, closing the dialog. */
  readonly onPopOut?: (section?: string) => Promise<boolean>;
  /** Shows the setup guide in its own window; resolves true once it is showing. */
  readonly onOpenSetupGuide?: () => Promise<boolean>;
}

/**
 * Shows the options dialog, or jumps to `config.initialSection` if it is already
 * open. Waits for saved values first so the dialog shows live persisted state cleanly.
 */
export async function openOptionsDialog(
  options: Options,
  panels: readonly OptionsPanel[] = [],
  config: OpenOptionsDialogConfig = {},
): Promise<void> {
  await Promise.all([options.loaded, ...panels.map((panel) => panel.ready)]);
  if (closeOpen) {
    if (document.querySelector(`#${HOST_ID}`)) {
      setOptionsDialogHidden(false);
      if (config.initialSection) {
        jumpOpenSection?.(config.initialSection);
      }
      return;
    }
    // Host page detached our dialog container: clean up the stale root and remount.
    closeOpen();
  }
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const close = () => {
    if (closeOpen === close) {
      closeOpen = undefined;
      jumpOpenSection = undefined;
      unmount();
      if (previousFocus?.isConnected) {
        previousFocus.focus();
      }
    }
  };
  const { onPopOut } = config;
  // Ignores further clicks while a pop-out is opening, so a double click opens one window.
  let popOutPending = false;
  const unmount = mount(
    <OptionsDialog
      options={options}
      panels={panels}
      {...(config.site ? { site: config.site } : {})}
      {...(config.siteEnabled === undefined ? {} : { siteEnabled: config.siteEnabled })}
      {...(config.onToggleSite ? { onToggleSite: config.onToggleSite } : {})}
      {...(config.onSiteEnabledChange ? { onSiteEnabledChange: config.onSiteEnabledChange } : {})}
      {...(config.initialSection ? { initialSection: config.initialSection } : {})}
      {...(config.onOpenSetupGuide ? { onOpenSetupGuide: config.onOpenSetupGuide } : {})}
      registerSectionJump={(jump) => {
        if (closeOpen === close || jump !== undefined) {
          jumpOpenSection = jump;
        }
      }}
      onClose={close}
      {...(onPopOut
        ? {
            onPopOut: (section?: string) => {
              if (popOutPending) {
                return;
              }
              popOutPending = true;
              void onPopOut(section)
                .catch(() => false)
                .then((shown) => {
                  popOutPending = false;
                  if (shown) {
                    close();
                  }
                });
            },
          }
        : {})}
    />,
    {
      id: HOST_ID,
      css: [primitivesCss, css, ...panels.map((panel) => panel.css ?? '')].join('\n'),
    },
  );
  closeOpen = close;
}
