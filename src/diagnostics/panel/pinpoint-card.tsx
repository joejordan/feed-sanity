import type { ElementForensicCard } from '../schema';
import { MIN_INSET_SURFACE_DELTA_L, WCAG_AA_TEXT_CONTRAST } from '../../core/theming/color';
import { SettingCard } from '../../ui/primitives';
import { plural } from '../report';
import { formatSanitizedNodeLabel } from '../schema';

export function PinpointedElementCard({
  card,
  onClear,
}: {
  readonly card: ElementForensicCard;
  readonly onClear: () => void;
}) {
  const targetLabel = formatSanitizedNodeLabel(card.target);
  const lowSeparation =
    card.styles.bgDeltaL !== null && card.styles.bgDeltaL < MIN_INSET_SURFACE_DELTA_L;
  const lowContrast =
    card.styles.textContrastRatio !== null && card.styles.textContrastRatio < WCAG_AA_TEXT_CONTRAST;
  return (
    <SettingCard
      title="Pinpointed Element"
      action={
        <button className="button" type="button" onClick={onClear}>
          Clear
        </button>
      }
    >
      <dl className="diag-facts">
        <div className="diag-fact-row">
          <dt>Privacy</dt>
          <dd>
            Structure &amp; colors only — message/post text, names, images, and links were stripped.
          </dd>
        </div>
        <div className="diag-fact-row">
          <dt>Target</dt>
          <dd>
            <code>{targetLabel}</code> ({card.styles.rect.w}×{card.styles.rect.h}px ·{' '}
            {card.ancestors.length} ancestors · {card.localSubtree.length} subtree nodes)
          </dd>
        </div>
        <div className="diag-fact-row">
          <dt>Visual &amp; Contrast</dt>
          <dd className={lowSeparation || lowContrast ? 'diag-warn' : undefined}>
            bg: <code>{card.styles.backgroundColor || 'transparent'}</code>
            {card.styles.bgDeltaL !== null && (
              <>
                {' '}
                · ΔL {card.styles.bgDeltaL.toFixed(3)}
                {lowSeparation ? ' (blends into parent)' : ''}
              </>
            )}
            {card.styles.textContrastRatio !== null && (
              <>
                {' '}
                · contrast {card.styles.textContrastRatio}:1{lowContrast ? ' (low)' : ''}
              </>
            )}
          </dd>
        </div>
        <div className="diag-fact-row">
          <dt>CSS &amp; Locators</dt>
          <dd>
            {plural(card.winningRules.length, 'matching rule', 'matching rules')}
            {card.matchingLocators.length > 0
              ? ` · locators: ${card.matchingLocators.join(', ')}`
              : ' · no matching locators'}
            {card.matchedSurfaceSlots && card.matchedSurfaceSlots.length > 0
              ? ` · slots: ${card.matchedSurfaceSlots.join(', ')}`
              : ''}
          </dd>
        </div>
        {card.trackedItemVerdict && (
          <div className="diag-fact-row">
            <dt>Filter verdict</dt>
            <dd>
              scope <code>{card.trackedItemVerdict.scope}</code> · hide:{' '}
              {card.trackedItemVerdict.hideReason ?? 'none'} · custom matches:{' '}
              {card.trackedItemVerdict.matchedCustomRuleCount}
            </dd>
          </div>
        )}
        {card.pageWorldTrace && (
          <div className="diag-fact-row">
            <dt>Page-world trace</dt>
            <dd>
              {card.pageWorldTrace.componentChain.length} components
              {card.pageWorldTrace.adSchemaKeysPresent.length > 0
                ? ` · ad keys: ${card.pageWorldTrace.adSchemaKeysPresent.join(', ')}`
                : ' · no ad schema keys'}
            </dd>
          </div>
        )}
      </dl>
    </SettingCard>
  );
}
