import { useId } from 'react';
import { useCopy } from '../hooks';
import { Button } from '../ui';

/**
 * Text to copy and its Copy button, which says Copied for two seconds. A link shows in a field you can select
 * (`label` names it for screen readers); a long message shows as one line of `preview`.
 */
export function CopyField({ text, label, preview, beforeCopy }: { text: string; label?: string; preview?: string; beforeCopy?: () => boolean }) {
  const { copied, copy } = useCopy();
  const id = useId();
  return (
    <div className="copy-field">
      {label
        ? <><label htmlFor={id} className="sr">{label}</label><input id={id} className="copy-field-text mono" readOnly value={text} onFocus={(e) => e.target.select()} /></>
        : <span className="copy-field-text">{preview ?? text}</span>}
      <Button variant="primary" aria-live="polite" onClick={() => { if (!beforeCopy || beforeCopy()) void copy(text); }}>{copied ? 'Copied' : 'Copy'}</Button>
    </div>
  );
}
