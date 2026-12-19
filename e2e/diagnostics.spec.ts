import { OPTIONS_TITLE } from '../project';
import { OWN_ATTR } from '../src/core/surface';
import { expect, OPTIONS_KEY, ORIGIN, test } from './extension';

const FEED = `${ORIGIN}/`;

test('Diagnostics v2 Pinpoint element suspends modal inertness, supports Cancel, and captures scrubbed forensics without leaking post text', async ({
  page,
  store,
  pressToolbarButton,
}) => {
  await store({ [OPTIONS_KEY]: { hidden_keywords: 'secret-private-keyword' } });
  await page.goto(FEED);
  await pressToolbarButton();

  const dialog = page.getByRole('dialog', { name: OPTIONS_TITLE });
  await dialog.getByRole('button', { name: 'Diagnostics', exact: true }).click();

  // First, verify the picker HUD Cancel button is interactive (modal <dialog> inertness suspended).
  await expect(dialog.getByRole('button', { name: 'Pinpoint element' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Pinpoint element' }).click();
  const pickerHost = page.locator(`[${OWN_ATTR}="element-picker"]`);
  await expect(pickerHost).toBeAttached();
  await expect(dialog).toBeHidden();
  await pickerHost.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(pickerHost).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Pinpointed Element')).toHaveCount(0);

  // Now pinpoint the real feed post by Avery Quill and verify scrubbed forensics + item verdict.
  await dialog.getByRole('button', { name: 'Pinpoint element' }).click();
  await expect(pickerHost).toBeAttached();
  await expect(dialog).toBeHidden();

  const firstPost = page.locator('[aria-posinset]').first();
  const box = await firstPost.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + 24, box!.y + 24);
  await page.mouse.click(box!.x + 24, box!.y + 24);

  // Picker unmounts, options dialog restores, Pinpointed Element card appears, and scrubbed preview opens.
  await expect(pickerHost).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Pinpointed Element')).toBeVisible();
  await expect(dialog.getByText('Filter verdict')).toBeVisible();

  const preview = dialog.getByRole('textbox', { name: 'Scrubbed diagnostics preview' });
  await expect(preview).toBeVisible();
  const previewText = await preview.inputValue();

  expect(previewText).toContain('### Feed Sanity Diagnostics (`fs-diag-v2`)');
  expect(previewText).toContain('"schemaVersion": 2');
  expect(previewText).toContain('"inspectedElement"');
  expect(previewText).toContain('"pickedAtViewport"');
  expect(previewText).toContain('"trackedItemVerdict"');
  expect(previewText).toContain('"winningRules"');
  // Privacy guarantee: neither muted keywords nor real fixture author/body text leak into the report.
  expect(previewText).not.toContain('secret-private-keyword');
  expect(previewText).not.toContain('Avery Quill');
  expect(previewText).not.toContain('avery.quill');
  expect(previewText).not.toContain('pumpkins');
  expect(previewText).not.toContain('Juno Park');
  expect(previewText).not.toContain('100000000000001');

  await dialog.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(dialog.getByText('Pinpointed Element')).toHaveCount(0);
});
