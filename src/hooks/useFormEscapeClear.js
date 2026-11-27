import { useEffect } from 'react';
import { useAppStore } from '../store/useAppStore';
import { shouldHandleFormEscape } from '../utils/keyboard';

/**
 * Clears a form on Escape only when no overlay modal/palette or dropdown handled it.
 *
 * @param {Function} onClear
 */
export function useFormEscapeClear(onClear) {
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (shouldHandleFormEscape(e, useAppStore.getState().isCommandPaletteOpen)) {
        onClear();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClear]);
}
