import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as routeGuard from '../src/utils/routeGuard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

describe('routeGuard — Navegación no bloqueante y recuperación de errores de ruta', () => {
  test('normalizeTransitionKey retorna clave válida o fallback seguro ante entradas límite', () => {
    assert.equal(typeof routeGuard.normalizeTransitionKey, 'function');
    assert.equal(routeGuard.normalizeTransitionKey('migraciones'), 'migraciones');
    assert.equal(routeGuard.normalizeTransitionKey(null), 'default-route');
    assert.equal(routeGuard.normalizeTransitionKey(undefined), 'default-route');
    assert.equal(routeGuard.normalizeTransitionKey('   '), 'default-route');
    assert.equal(routeGuard.normalizeTransitionKey(123), 'default-route');
  });

  test('deriveRouteBoundaryState conserva error en la misma ruta y lo limpia al cambiar a otra opción del menú', () => {
    assert.equal(typeof routeGuard.deriveRouteBoundaryState, 'function');

    const error = new Error('ChunkLoadError');
    const erroredState = {
      hasError: true,
      error,
      lastResetKey: 'migraciones',
    };

    // Misma ruta: conserva estado de error
    const sameRoute = routeGuard.deriveRouteBoundaryState(
      { resetKey: 'migraciones' },
      erroredState
    );
    assert.equal(sameRoute.hasError, true);
    assert.equal(sameRoute.error, error);
    assert.equal(sameRoute.lastResetKey, 'migraciones');

    // Cambio a otra opción antes de que cargue o tras fallo: resetea error de inmediato
    const switchedRoute = routeGuard.deriveRouteBoundaryState(
      { resetKey: 'inscripciones-estudiante' },
      erroredState
    );
    assert.equal(switchedRoute.hasError, false);
    assert.equal(switchedRoute.error, null);
    assert.equal(switchedRoute.lastResetKey, 'inscripciones-estudiante');

    // Entradas nulas o inesperadas no lanzan excepciones
    const safeNull = routeGuard.deriveRouteBoundaryState(null, null);
    assert.equal(safeNull.hasError, false);
    assert.equal(safeNull.error, null);
  });

  test('isSidebarItemActive resuelve grupos, subrutas y valores nulos sin lanzar errores', () => {
    assert.equal(typeof routeGuard.isSidebarItemActive, 'function');
    assert.equal(routeGuard.isSidebarItemActive('inscripciones-estudiante', 'inscripciones-grupo'), true);
    assert.equal(routeGuard.isSidebarItemActive('herramientas-undo', 'herramientas-final'), true);
    assert.equal(routeGuard.isSidebarItemActive('migraciones', 'migraciones'), true);
    assert.equal(routeGuard.isSidebarItemActive('migraciones', 'informacion'), false);
    assert.equal(routeGuard.isSidebarItemActive(null, 'informacion'), false);
    assert.equal(routeGuard.isSidebarItemActive('informacion', undefined), false);
  });
});

describe('Router & Menu — Prevención de bloqueo de navegación durante carga parcial (Suspense + Framer Motion)', () => {
  test('PageTransition no importa ni usa AnimatePresence mode="wait" que bloquea cambios de ruta pendientes', () => {
    const src = fs.readFileSync(path.join(rootDir, 'src/Components/ui/PageTransition.jsx'), 'utf8');
    assert.equal(/AnimatePresence\s+mode=["']wait["']/.test(src), false);
    assert.equal(/\bimport\b[^;]*AnimatePresence/.test(src), false);
    assert.equal(/<AnimatePresence\b/.test(src), false);
    assert.equal(src.includes('normalizeTransitionKey'), true);
  });

  test('AppRouter coloca PageTransition y ErrorBoundary por fuera de Suspense con key={safeRoute}', () => {
    const src = fs.readFileSync(path.join(rootDir, 'src/Components/AppRouter.jsx'), 'utf8');
    const pageTransitionIdx = src.indexOf('<PageTransition');
    const suspenseIdx = src.indexOf('<Suspense');
    const boundaryIdx = src.indexOf('<RouteErrorBoundary');

    assert.notEqual(pageTransitionIdx, -1);
    assert.notEqual(suspenseIdx, -1);
    assert.notEqual(boundaryIdx, -1);
    assert.ok(pageTransitionIdx < suspenseIdx, 'PageTransition debe envolver a Suspense y no quedar dentro');
    assert.ok(boundaryIdx < suspenseIdx, 'RouteErrorBoundary debe envolver a Suspense');
    assert.ok(/<Suspense[^>]*key=\{safeRoute\}/.test(src), 'Suspense debe llevar key={safeRoute}');
  });

  test('Sidebar define ActivePill, NavItem y FooterItem fuera del render principal de Sidebar', () => {
    const src = fs.readFileSync(path.join(rootDir, 'src/Components/Sidebar.jsx'), 'utf8');
    const sidebarFnIdx = src.indexOf('export default function Sidebar');
    const activePillIdx = src.indexOf('function ActivePill');
    const navItemIdx = src.indexOf('function NavItem');
    const footerItemIdx = src.indexOf('function FooterItem');

    assert.notEqual(sidebarFnIdx, -1);
    assert.notEqual(activePillIdx, -1);
    assert.notEqual(navItemIdx, -1);
    assert.notEqual(footerItemIdx, -1);
    assert.ok(activePillIdx < sidebarFnIdx);
    assert.ok(navItemIdx < sidebarFnIdx);
    assert.ok(footerItemIdx < sidebarFnIdx);
  });
});
