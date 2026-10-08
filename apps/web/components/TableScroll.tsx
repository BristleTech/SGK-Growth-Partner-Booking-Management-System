import { ReactNode } from 'react';

/**
 * Phase 12 (D-14): the horizontally scrollable wrapper around a wide table. It is a named, keyboard-focusable region so
 * keyboard users can Tab to it and scroll it with the arrow keys (WCAG 2.1.1; axe "scrollable-region-focusable").
 * `label` is the existing heading of the table's page or section — no new wording.
 */
export function TableScroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="table-wrap" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}
