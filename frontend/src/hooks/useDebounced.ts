import { useEffect, useState } from 'react';

/**
 * Trails a value by `delay` ms. Used for the pattern search: one query per typing
 * pause, not one per keystroke, without the input ever feeling laggy.
 */
export function useDebounced<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}
