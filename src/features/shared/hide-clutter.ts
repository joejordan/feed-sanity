import type { DomEnvironment } from '../../core/dom-env';
import type { Feature } from '../../core/feature';
import type { Locate, LocatorSpec } from '../../core/locator';
import type { OptionSpec } from '../../core/options';
import type { PageWatcher } from '../../core/page-watcher';
import type { Scope } from '../../core/scope';
import { defineFeature } from '../../core/feature';
import { watchOptionScope } from '../../core/options';
import { addStyleAcrossRoots, createHiddenTargetTracker, whileOnRoute } from '../../core/surface';

export interface ClutterRule {
  readonly key: string;
  readonly spec: LocatorSpec;
  readonly title: string;
  readonly description: string;
  readonly section?: string;
  readonly group?: string;
  readonly keywords?: readonly string[];
  readonly default?: boolean;
  /** Optional route gate: activates only while `matchesRoute(location)` is true. */
  readonly matchesRoute?: (url: Location) => boolean;
  /** Optional static CSS rule injected immediately alongside dynamic `target` watchers to prevent flash. */
  readonly zeroFlashCss?: string;
  /** Extra CSS emitted with the generated hide rule (no `target`), for text left around the hidden element. */
  readonly companionCss?: string;
  /**
   * When provided, watches matching elements and hides the resolved container
   * via ref-counted `hideElement` (returning `null` skips the candidate). When
   * omitted, injects a zero-overhead, zero-flash CSS rule from
   * `locator.selector()` (rebuilt automatically on locator changes).
   */
  readonly target?: (element: Element) => Element | null;
}

export interface ClutterPage {
  readonly doc?: Document;
  readonly env?: Pick<DomEnvironment, 'onShadowRoot' | 'whileOnRoute'>;
  readonly locate: Locate;
  readonly watch: PageWatcher['watch'];
}

/**
 * Factory for reversible chrome/navigation clutter hiding features across
 * sites. Uses scoped CSS rules when no container transform is needed (zero
 * per-mutation DOM probing) and ref-counted `hideElement` (optionally paired
 * with `zeroFlashCss` and `matchesRoute`) when wrapping containers must be
 * resolved dynamically.
 */
export function createHideClutterFeature<P extends ClutterPage>(config: {
  readonly id: string;
  readonly section?: string;
  readonly group?: string;
  readonly rules: readonly ClutterRule[];
}): Feature<P> {
  const optionsSpec: Record<string, OptionSpec> = {};
  for (const rule of config.rules) {
    const group = rule.group ?? config.group;
    optionsSpec[rule.key] = {
      section: rule.section ?? config.section ?? 'Navigation',
      ...(group ? { group } : {}),
      ...(rule.keywords ? { keywords: rule.keywords } : {}),
      title: rule.title,
      description: rule.description,
      default: rule.default ?? false,
    };
  }

  return defineFeature<typeof optionsSpec, P>({
    id: config.id,
    options: optionsSpec,
    setup({ page, options, scope }) {
      const doc = page.doc ?? document;
      const rootOpts = {
        doc,
        ...(page.env ? { env: { doc, onShadowRoot: page.env.onShadowRoot } } : {}),
      };

      const mountRule = (rule: ClutterRule, ruleScope: Scope): void => {
        const styleId = `feed_sanity_clutter_${rule.key}`;
        const locator = page.locate(rule.spec);
        if (rule.target) {
          if (rule.zeroFlashCss) {
            addStyleAcrossRoots(ruleScope, styleId, rule.zeroFlashCss, rootOpts);
          }
          const resolveTarget = rule.target;
          const tracker = createHiddenTargetTracker(ruleScope);
          ruleScope.add(
            page.watch(locator, {
              added: (el) => {
                const target = resolveTarget(el);
                if (target) {
                  tracker.hide(el, target);
                }
              },
              removed: (el) => tracker.releaseFor(el),
            }),
          );
          return;
        }
        // Static CSS-rule mode: zero per-mutation DOM probing, zero flash.
        // Also mirrors into discovered open Shadow Roots when `page.env` is supplied.
        let removeStyle: (() => void) | undefined;
        const applyCss = (): void => {
          removeStyle?.();
          removeStyle = undefined;
          const selector = locator.selector();
          if (!selector) {
            return;
          }
          const css = `${selector} { display: none !important; }\n${rule.companionCss ?? ''}`;
          removeStyle = addStyleAcrossRoots(ruleScope, styleId, css, rootOpts);
        };
        applyCss();
        ruleScope.add(locator.onChange(applyCss));
      };

      const activateRule = (rule: ClutterRule, ruleScope: Scope): void => {
        if (!rule.matchesRoute) {
          mountRule(rule, ruleScope);
          return;
        }
        if (page.env) {
          page.env.whileOnRoute(ruleScope, rule.matchesRoute, (routeScope) =>
            mountRule(rule, routeScope),
          );
        } else {
          whileOnRoute(ruleScope, rule.matchesRoute, (routeScope) => mountRule(rule, routeScope));
        }
      };

      for (const rule of config.rules) {
        watchOptionScope(options, scope, rule.key, (ruleScope) => activateRule(rule, ruleScope));
      }
    },
  });
}
