'use client';
import { ChangeEvent, useRef } from 'react';

/**
 * Six single-digit boxes, as in V0.5. Supports typing, backspace, and entering the whole code at once in any box:
 * pasting, the phone's code suggestion above the keyboard (iPhone "From Mail", Android clipboard chip) and browser
 * autofill (D-09).
 *
 * The boxes have no one-character limit: with one, the browser keeps only the first digit of a pasted or suggested code
 * before this component sees it. Instead the component decides what each change means:
 *   - one digit typed           -> goes into this box, the cursor moves on;
 *   - several digits at once    -> a whole code (6 or more digits) replaces the code from the first box; a shorter
 *                                  piece fills from this box onwards. Anything that is not a digit is ignored.
 * The code itself is still checked by the server exactly as before.
 */
export function OtpInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] ?? '');
  const focus = (i: number) => refs.current[Math.max(0, Math.min(i, 5))]?.focus();

  const set = (i: number, d: string) => {
    const next = digits.slice();
    next[i] = d;
    onChange(next.join('').slice(0, 6));
  };

  /** Several digits entered at once into box `from`. */
  const fill = (from: number, text: string) => {
    const d = text.replace(/\D/g, '');
    if (!d) return;
    const start = d.length >= 6 ? 0 : from;
    const next = start === 0 ? Array<string>(6).fill('') : digits.slice();
    for (let k = 0; k < d.length && start + k < 6; k++) next[start + k] = d[k];
    const code = next.join('').slice(0, 6);
    onChange(code);
    focus(Math.min(code.length, 5));
  };

  /**
   * What was typed or inserted into the box. The browser reports inserted text (a key, a keyboard suggestion) in the
   * input event's `data`; autofill and deleting report none, and then the box's new text is what counts.
   */
  const inserted = (e: ChangeEvent<HTMLInputElement>) => {
    const data = (e.nativeEvent as InputEvent).data;
    return typeof data === 'string' && data.length > 0 ? data : e.target.value;
  };

  return (
    <div className="otp" role="group" aria-label={label}>
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          aria-label={`Digit ${i + 1}`}
          className={d ? 'filled' : ''}
          value={d}
          onFocus={(e) => e.currentTarget.select()}
          onPaste={(e) => {
            e.preventDefault();
            fill(i, e.clipboardData.getData('text'));
          }}
          onChange={(e) => {
            const v = inserted(e).replace(/\D/g, '');
            if (v.length > 1) return fill(i, v);
            if (!v && e.target.value) return; // only non-digits were added: keep the box as it was
            set(i, v);
            if (v && i < 5) focus(i + 1);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Backspace') return;
            // Handled here rather than left to the browser: Safari can put the cursor before the digit after a tap,
            // and then a native backspace deletes nothing.
            if (digits[i]) {
              e.preventDefault();
              set(i, ''); // backspace in a filled box clears it
            } else if (i > 0) {
              e.preventDefault();
              set(i - 1, ''); // in an empty box: clears the box before it and moves there
              focus(i - 1);
            }
          }}
        />
      ))}
    </div>
  );
}
