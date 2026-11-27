export const ADMIN_ONLY_ROUTES = new Set(['escalamiento-jira', 'migraciones']);

/**
 * Checks whether the current user role is allowed to access the requested route key.
 *
 * @param {string} routeKey
 * @param {string|null|undefined} userRole
 * @returns {boolean}
 */
export function isRouteAllowed(routeKey, userRole) {
  if (ADMIN_ONLY_ROUTES.has(routeKey)) {
    return userRole === 'admin';
  }
  return true;
}

/**
 * Resolves a safe route key, falling back to a default route when unauthorized.
 *
 * @param {string} routeKey
 * @param {string|null|undefined} userRole
 * @param {string} [fallback='estudiante-360']
 * @returns {string}
 */
export function resolveSafeRoute(routeKey, userRole, fallback = 'estudiante-360') {
  if (typeof routeKey !== 'string' || !routeKey.trim()) {
    return fallback;
  }
  return isRouteAllowed(routeKey, userRole) ? routeKey : fallback;
}

/**
 * Normalizes a route key used for keyed view transitions.
 *
 * @param {string|null|undefined} transitionKey
 * @param {string} [fallback='default-route']
 * @returns {string}
 */
export function normalizeTransitionKey(transitionKey, fallback = 'default-route') {
  if (typeof transitionKey !== 'string' || !transitionKey.trim()) {
    return fallback;
  }
  return transitionKey;
}

/**
 * Derives error boundary state when props change so switching to another menu option
 * immediately clears any error from the previously selected route.
 *
 * @param {{ resetKey?: string }|null|undefined} nextProps
 * @param {{ hasError?: boolean, error?: unknown, lastResetKey?: string }|null|undefined} prevState
 * @returns {{ hasError: boolean, error: unknown, lastResetKey: string|undefined }}
 */
export function deriveRouteBoundaryState(nextProps, prevState) {
  const nextResetKey = nextProps?.resetKey;
  if (!prevState || typeof prevState !== 'object') {
    return {
      hasError: false,
      error: null,
      lastResetKey: nextResetKey,
    };
  }

  if (nextResetKey !== prevState.lastResetKey) {
    return {
      hasError: false,
      error: null,
      lastResetKey: nextResetKey,
    };
  }

  return {
    hasError: Boolean(prevState.hasError),
    error: prevState.error ?? null,
    lastResetKey: prevState.lastResetKey,
  };
}

/**
 * Resolves whether a sidebar navigation item matches the active route key.
 *
 * @param {string|null|undefined} itemId
 * @param {string|null|undefined} activeComponent
 * @returns {boolean}
 */
export function isSidebarItemActive(itemId, activeComponent) {
  if (typeof itemId !== 'string' || typeof activeComponent !== 'string') {
    return false;
  }

  const isGrupos = (id) => id.startsWith('herramientas');
  const isInscripciones = (id) => id.startsWith('inscripciones');

  return (
    activeComponent === itemId ||
    (isGrupos(itemId) && isGrupos(activeComponent)) ||
    (isInscripciones(itemId) && isInscripciones(activeComponent)) ||
    activeComponent.startsWith(itemId)
  );
}
