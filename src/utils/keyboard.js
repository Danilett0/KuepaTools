/**
 * Guard to prevent global Escape key listeners in underlying forms from clearing
 * form data when a modal, command palette, or already-handled event is active.
 *
 * @param {KeyboardEvent|null|undefined} event
 * @param {boolean} isCommandPaletteOpen
 * @returns {boolean}
 */
export function shouldHandleFormEscape(event, isCommandPaletteOpen = false) {
  if (!event || event.key !== 'Escape') return false;
  if (event.defaultPrevented) return false;
  if (isCommandPaletteOpen) return false;
  return true;
}
