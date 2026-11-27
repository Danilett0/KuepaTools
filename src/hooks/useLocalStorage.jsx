import { useState, useEffect, useRef } from "react";

export function useLocalStorage(key, initialValue, options = {}) {
  const serializeRef = useRef(options?.serialize);
  serializeRef.current = options?.serialize;

  const [value, setValue] = useState(() => {
    try {
      const item = window.localStorage.getItem(key);
      return item ? JSON.parse(item) : initialValue;
    } catch (error) {
      console.warn(`Error reading localStorage key "${key}":`, error);
      return initialValue;
    }
  });

  useEffect(() => {
    try {
      const toPersist = typeof serializeRef.current === 'function' ? serializeRef.current(value) : value;
      window.localStorage.setItem(key, JSON.stringify(toPersist));
    } catch (error) {
      console.warn(`Error setting localStorage key "${key}":`, error);
    }
  }, [key, value]);

  return [value, setValue];
}
