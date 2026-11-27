import React from 'react';
import { motion } from 'framer-motion';
import { normalizeTransitionKey } from '../../utils/routeGuard.js';

/**
 * PageTransition wrapper
 * Animates route entry by key without blocking unmounts via AnimatePresence wait mode,
 * preventing navigation lockups while lazy routes are still loading.
 */
export default function PageTransition({ children, transitionKey }) {
  const safeKey = normalizeTransitionKey(transitionKey);

  return (
    <motion.div
      key={safeKey}
      initial={{ opacity: 0, y: 12, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{
        duration: 0.25,
        ease: [0.25, 0.1, 0.25, 1.0],
      }}
      style={{ width: '100%', height: '100%', flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}
    >
      {children}
    </motion.div>
  );
}
