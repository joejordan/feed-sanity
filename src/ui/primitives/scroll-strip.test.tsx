import { cleanup, render, screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScrollStrip } from './scroll-strip';

afterEach(cleanup);

function renderStrip(onLeave = vi.fn()) {
  render(
    <>
      <button type="button">Before</button>
      <ScrollStrip ariaLabel="Colors" onLeave={onLeave}>
        <button type="button">One</button>
        <button type="button" aria-pressed="true">
          Two
        </button>
        <button type="button">Three</button>
      </ScrollStrip>
      <button type="button">After</button>
    </>,
  );
  return onLeave;
}

const tabStops = (): (string | null)[] =>
  screen
    .getAllByRole('button')
    .filter((button) => button.tabIndex === 0)
    .map((button) => button.textContent);

describe('ui/primitives/scroll-strip', () => {
  it('is one tab stop, starting on the pressed button, with arrow keys moving inside it', async () => {
    renderStrip();
    expect(screen.getByRole('group', { name: 'Colors' })).toBeTruthy();
    expect(tabStops()).toEqual(['Before', 'Two', 'After']);

    await userEvent.tab();
    await userEvent.tab();
    expect(document.activeElement?.textContent?.trim()).toBe('Two');

    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement?.textContent).toBe('Three');
    // The far end stays put instead of wrapping.
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement?.textContent).toBe('Three');
    await userEvent.keyboard('{Home}');
    expect(document.activeElement?.textContent).toBe('One');
    await userEvent.keyboard('{End}');
    expect(document.activeElement?.textContent).toBe('Three');

    // The button last focused is the one Tab returns to.
    expect(tabStops()).toEqual(['Before', 'Three', 'After']);
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe('After');
  });

  it('reports leaving only when focus moves out of the row', async () => {
    const onLeave = renderStrip();
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.keyboard('{ArrowLeft}');
    expect(onLeave).not.toHaveBeenCalled();
    await userEvent.tab();
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('keeps the scroll arrows out of the tab order and hidden when everything fits', () => {
    renderStrip();
    const arrows = document.querySelectorAll<HTMLButtonElement>('.fs-strip-arrow');
    expect(arrows).toHaveLength(2);
    for (const arrow of arrows) {
      expect(arrow.tabIndex).toBe(-1);
      expect(arrow.hidden).toBe(true);
      expect(arrow.getAttribute('aria-hidden')).toBe('true');
    }
  });
});
