import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { SettledMode } from '../../core/onboarding';
import type { ThemeEffectsConfig } from '../../core/theme-effects/model';
import type { ThemeDocumentV1 } from '../../core/theming/document';
import type { ThemePalette } from '../../core/theming/types';
import { documentEffectsToConfig } from '../../core/theming/document';

/** How much of the sample feed is hidden: 0 shows everything, 3 matches Focus. */
export type QuietLevel = 0 | 1 | 2 | 3;

export const QUIET_LEVEL: Readonly<Record<SettledMode, QuietLevel>> = {
  /** Can't be known, so the feed shows what nearly everyone hides. */
  custom: 1,
  clean: 1,
  calm: 2,
  focus: 3,
};

interface SampleItem {
  readonly id: string;
  /** The quiet level that hides this item. Posts from friends have none and always stay. */
  readonly hiddenFrom?: QuietLevel;
  readonly content: ReactNode;
}

function FriendPost({ name, text }: { readonly name: string; readonly text: string }) {
  return (
    <div className="sf-post">
      <span className="sf-avatar">{name.slice(0, 1)}</span>
      <span className="sf-copy">
        <span className="sf-name">{name}</span>
        <span>{text}</span>
      </span>
    </div>
  );
}

function LoudPost({
  label,
  text,
  action,
}: {
  readonly label: string;
  readonly text: string;
  readonly action?: string;
}) {
  return (
    <div className="sf-post sf-loud">
      <span className="sf-copy">
        <span className="sf-label">{label}</span>
        <span className="sf-shout">{text}</span>
      </span>
      {action && <span className="sf-cta">{action}</span>}
    </div>
  );
}

const SAMPLE_ITEMS: readonly SampleItem[] = [
  {
    id: 'stories',
    hiddenFrom: 3,
    content: (
      <div className="sf-stories">
        <span />
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>
    ),
  },
  {
    id: 'mattress',
    hiddenFrom: 1,
    content: <LoudPost label="Sponsored" text="Your mattress misses you. 40% off!" action="Shop" />,
  },
  {
    id: 'priya',
    content: <FriendPost name="Priya" text="The tomatoes finally came in." />,
  },
  {
    id: 'raccoons',
    hiddenFrom: 1,
    content: <LoudPost label="Suggested for you" text="7 raccoon facts. Number 4 is WILD" />,
  },
  {
    id: 'reels',
    hiddenFrom: 2,
    content: (
      <div className="sf-reels">
        <span className="sf-label">Reels</span>
        <span className="sf-reels-row">
          <span />
          <span />
          <span />
          <span />
        </span>
      </div>
    ),
  },
  {
    id: 'dad',
    content: <FriendPost name="Dad" text="Made too much soup again. Come over." />,
  },
  {
    id: 'blender',
    hiddenFrom: 1,
    content: (
      <LoudPost label="Sponsored" text="The blender everyone is crying about" action="Buy" />
    ),
  },
  {
    id: 'theo',
    content: <FriendPost name="Theo" text="Does anyone have a ladder I can borrow on Saturday?" />,
  },
  {
    id: 'june',
    content: <FriendPost name="June" text="We got the keys! Boxes everywhere." />,
  },
  {
    id: 'marcus',
    content: <FriendPost name="Marcus" text="Ran 5k without stopping. First time since March." />,
  },
  {
    id: 'ana',
    content: <FriendPost name="Ana" text="Found Grandma's recipe box in the attic." />,
  },
];

function isHidden(item: SampleItem, level: QuietLevel): boolean {
  return item.hiddenFrom !== undefined && item.hiddenFrom <= level;
}

/** The moving scene behind the feed on a Live Theme. */
function SceneLayer({
  effects,
  palette,
}: {
  readonly effects: ThemeEffectsConfig;
  readonly palette: ThemePalette | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let unmount: (() => void) | undefined;
    let alive = true;
    void import('./scene-preview').then(
      ({ mountScenePreview }) => {
        if (alive && ref.current) {
          unmount = mountScenePreview(ref.current, effects, palette);
        }
      },
      // Without the scene, the pane keeps the theme's colors.
      () => undefined,
    );
    return () => {
      alive = false;
      unmount?.();
    };
  }, [effects, palette]);
  return (
    <div ref={ref} className="sf-scene" aria-hidden="true" style={{ opacity: effects.intensity }} />
  );
}

export interface SampleFeedProps {
  readonly level: QuietLevel;
  /** Left out for settings no mode matches. */
  readonly modeLabel?: string | undefined;
  /** The theme the page is dressed in, whose scene plays behind the feed if it has one. */
  readonly theme?: ThemeDocumentV1 | undefined;
}

/**
 * The brand mark acted out: a moon over a feed that loses its noise. The posts are made
 * up and belong to no real site; hiding some lets the friends' posts below move up.
 */
export function SampleFeed({ level, modeLabel, theme }: SampleFeedProps) {
  const effects = documentEffectsToConfig(theme?.effects);
  const hasScene = effects !== undefined && effects.backdrop !== 'none';
  const hiddenCount = SAMPLE_ITEMS.filter((item) => isHidden(item, level)).length;
  const settledCaption = modeLabel
    ? `The same feed on ${modeLabel}, with ${hiddenCount} things hidden`
    : `A sample feed with ${hiddenCount} things hidden`;
  const caption = level === 0 ? 'A sample feed, before' : settledCaption;

  return (
    <aside className="sf-pane" data-scene={hasScene ? 'true' : undefined}>
      {hasScene && (
        <SceneLayer key={theme?.id} effects={effects} palette={theme?.palette ?? null} />
      )}
      <span className="sf-moon" aria-hidden="true" />
      <div className="sf-window" aria-hidden="true">
        {SAMPLE_ITEMS.map((item) => (
          <div
            key={item.id}
            className="sf-item"
            data-hidden={isHidden(item, level) ? 'true' : undefined}
          >
            <div className="sf-item-clip">{item.content}</div>
          </div>
        ))}
      </div>
      <p className="sf-caption">{caption}</p>
    </aside>
  );
}
