import {useState} from 'react';

export const PAGE_SIZE_OPTIONS = [20, 30, 50, 100] as const;
const storagePrefix = 'smartcourse:list-page-size:';

function readPageSize(key: string, defaultSize: number, allowedSizes: readonly number[]) {
  try {
    const stored = globalThis.localStorage.getItem(key);
    const match = allowedSizes.find(size => String(size) === stored);
    return match ?? defaultSize;
  } catch {
    return defaultSize;
  }
}

/** Start with the saved limit, so the initial API request uses the right size. */
export function usePersistentPageSize(name: string, defaultSize: number, allowedSizes: readonly number[] = PAGE_SIZE_OPTIONS) {
  const key = storagePrefix + name;
  const [values, setValues] = useState<Record<string, number>>(() => ({
    [key]: readPageSize(key, defaultSize, allowedSizes),
  }));
  const current = values[key];
  const pageSize = current !== undefined && allowedSizes.includes(current)
    ? current : readPageSize(key, defaultSize, allowedSizes);
  function setPageSize(size: number) {
    if (!allowedSizes.includes(size)) return;
    setValues(previous => ({...previous, [key]: size}));
    try {
      globalThis.localStorage.setItem(key, String(size));
    } catch {
      // A restricted browser still lets this page change its size.
    }
  }
  return [pageSize, setPageSize] as const;
}
