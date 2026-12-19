import { useId, useState } from 'react';
import type { LocatorStats } from '../../core/locator';
import type { PanelProps } from '../../ui/options-dialog/panel';
import type { Diagnostics } from '../collect';
import type { CheckedOverrides } from '../overrides';
import { NAME } from '../../../project';
import { OVERRIDES_EXAMPLE, overridesText } from '../overrides';
import {
  ago,
  formatLocatorNames,
  NEVER_FOUND_AFTER,
  neverFound,
  plural,
  STRATEGY_STATES,
} from '../report';

/** True for a locator the user should look at. */
const needsLook = (locator: LocatorStats): boolean =>
  neverFound(locator) ||
  locator.overridden ||
  locator.strategies.some((strategy) => strategy.state !== 'ready');

function LocatorRows({
  locator,
  now,
  scrubMessage,
}: {
  locator: LocatorStats;
  now: number;
  scrubMessage: (msg: string) => string;
}) {
  const never = neverFound(locator);
  const rowClass = never ? 'diag-never' : undefined;
  return (
    <>
      {locator.strategies.map((strategy, index) => (
        // Strategies have no identity of their own, and the list only changes as a whole.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <tr key={index} className={rowClass}>
          {index === 0 && (
            <th scope="rowgroup" rowSpan={locator.strategies.length}>
              <span className="diag-name">{locator.name}</span>{' '}
              <span className="diag-small">
                {locator.mode}, {plural(locator.lookups, 'lookup', 'lookups')}, {locator.found}{' '}
                found
              </span>{' '}
              {locator.overridden && <span className="diag-tag diag-yours">your selectors</span>}{' '}
              {never && <span className="diag-tag diag-bad">never found</span>}
            </th>
          )}
          <td className="diag-selector" title={strategy.note}>
            {strategy.seen === null ? scrubMessage(strategy.selector) : strategy.selector}
          </td>
          <td>{strategy.seen ?? 'yours'}</td>
          <td className={strategy.state === 'ready' ? undefined : 'diag-warn'}>
            {STRATEGY_STATES[strategy.state]}
            {strategy.errors > 0 && (
              <span className="diag-small diag-warn">
                {plural(strategy.errors, 'error', 'errors')}
              </span>
            )}
          </td>
          <td className="diag-num">{strategy.lookups}</td>
          <td className="diag-num">{strategy.found}</td>
          <td>{ago(strategy.lastFound, now)}</td>
        </tr>
      ))}
    </>
  );
}

export function Locators({
  diagnostics,
  scrubMessage,
}: {
  diagnostics: Diagnostics;
  scrubMessage: (msg: string) => string;
}) {
  const [onlyToLook, setOnlyToLook] = useState(false);
  const { locators, at } = diagnostics;
  const never = locators.filter(neverFound);
  const overridden = locators.filter((locator) => locator.overridden);
  const shown = onlyToLook ? locators.filter(needsLook) : locators;
  return (
    <>
      <p className="diag-help">
        Locators are the CSS selectors {NAME} uses to find posts, menus, and videos on this site. If
        a site redesign breaks a feature, check which locator stopped matching and override it
        below.
      </p>
      {never.length > 0 && (
        <p className="diag-warn">
          Looked up {NEVER_FOUND_AFTER} times or more and never found anything:{' '}
          {formatLocatorNames(never)}.
        </p>
      )}
      {overridden.length > 0 && (
        <p>Your selectors stand in for: {formatLocatorNames(overridden)}.</p>
      )}
      <label className="diag-check">
        <input
          type="checkbox"
          checked={onlyToLook}
          onChange={(event) => setOnlyToLook(event.target.checked)}
        />
        Only show locators that are overridden, never found anything, or have a strategy that is not
        ready
      </label>
      <div className="diag-scroll">
        <table className="diag-table diag-locators">
          <thead>
            <tr>
              <th scope="col">Locator</th>
              <th scope="col">Selector</th>
              <th scope="col">Seen</th>
              <th scope="col">State</th>
              <th scope="col">Lookups</th>
              <th scope="col">Found</th>
              <th scope="col">Last found</th>
            </tr>
          </thead>
          {shown.map((locator) => (
            <tbody key={locator.name}>
              <LocatorRows locator={locator} now={at} scrubMessage={scrubMessage} />
            </tbody>
          ))}
        </table>
      </div>
      {onlyToLook && shown.length === 0 && <p className="empty">No locator needs a look.</p>}
    </>
  );
}

/** Checks the overrides the user typed. */
export type CheckOverrides = (text: string) => CheckedOverrides;

interface OverridesEditorProps extends PanelProps<string> {
  check: CheckOverrides;
}

export function OverridesEditor({ value, onChange, check }: OverridesEditorProps) {
  const id = useId();
  const { problems } = check(value);
  return (
    <>
      <p className="description" id={`${id}-description`}>
        Selectors typed here stand in for a locator's own, by locator name, as in{' '}
        <code>{OVERRIDES_EXAMPLE}</code>. They take effect when you save, with no reload.
      </p>
      <textarea
        className="field diag-code"
        rows={6}
        aria-label="Your selectors"
        aria-describedby={`${id}-description`}
        aria-invalid={problems.length > 0 || undefined}
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {problems.length > 0 && (
        <ul className="diag-problems">
          {problems.map((problem) => (
            <li key={problem} className="error">
              {problem}
            </li>
          ))}
        </ul>
      )}
      <button
        className="button"
        type="button"
        disabled={value.trim() === '' || value.trim() === '{}'}
        onClick={() => onChange(overridesText({}))}
      >
        Use the built-in selectors
      </button>
    </>
  );
}
