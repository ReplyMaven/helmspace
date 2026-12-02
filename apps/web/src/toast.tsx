import { useEffect, useState } from 'react';

/** App-wide toasts that survive route changes (a toast after "Delete task" shows on the next page). */
const listeners = new Set<(m: string) => void>();
export function toast(message: string) {
  for (const l of listeners) l(message);
}

export function ToastHost() {
  const [message, setMessage] = useState('');
  useEffect(() => {
    let timer = 0;
    const show = (m: string) => {
      setMessage(m);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setMessage(''), 2800);
    };
    listeners.add(show);
    return () => {
      listeners.delete(show);
      window.clearTimeout(timer);
    };
  }, []);
  return message ? <div className="toast" role="status" aria-live="polite">{message}</div> : null;
}
