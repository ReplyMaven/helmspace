import { useEffect, useId, useState } from 'react';
import { copyText } from '../lib';
import { toast } from '../toast';

/**
 * Text to copy and its Copy button, which says Copied for two seconds. A link shows in a field you can select
 * (`label` names it for screen readers); a long message shows as one line of `preview`.
 */
export function CopyField({ text, label, preview, beforeCopy }: { text: string; label?: string; preview?: string; beforeCopy?: () => boolean }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () => {
    if (beforeCopy && !beforeCopy()) return;
    void copyText(text).then((ok) => (ok ? setCopied(true) : toast('Could not copy. Select the text and copy it yourself.')));
  };
  return (
    <div className="copy-field">
      {label
        ? <><label htmlFor={id} className="sr">{label}</label><input id={id} className="copy-field-text mono" readOnly value={text} onFocus={(e) => e.target.select()} /></>
        : <span className="copy-field-text">{preview ?? text}</span>}
      <button type="button" className="btn btn-primary" onClick={copy} aria-live="polite">{copied ? 'Copied' : 'Copy'}</button>
    </div>
  );
}
