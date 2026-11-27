import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCollageLayout,
  combineImagesToPngBlob,
  copyAllImagesToClipboard,
  MAX_ATTACHMENTS_PER_TICKET
} from '../src/services/imageCompressionService.js';

describe('imageCompressionService — Collage vertical de capturas (TDD)', () => {
  describe('computeCollageLayout — cálculo de layout y casos límite', () => {
    test('rechaza entradas nulas, no-array o arrays vacíos', () => {
      assert.throws(() => computeCollageLayout(null), /al menos una imagen/i);
      assert.throws(() => computeCollageLayout(undefined), /al menos una imagen/i);
      assert.throws(() => computeCollageLayout('invalid'), /al menos una imagen/i);
      assert.throws(() => computeCollageLayout([]), /al menos una imagen/i);
    });

    test('rechaza imágenes con dimensiones inválidas o no positivas', () => {
      assert.throws(
        () => computeCollageLayout([{ width: 0, height: 100, name: 'bad.png' }]),
        /dimensiones inválidas/i
      );
      assert.throws(
        () => computeCollageLayout([{ width: 200, height: -10, name: 'bad2.png' }]),
        /dimensiones inválidas/i
      );
      assert.throws(
        () => computeCollageLayout([{ width: '200', height: 100 }]),
        /dimensiones inválidas/i
      );
    });

    test('calcula dimensiones verticales apiladas y centra imágenes más angostas', () => {
      const layout = computeCollageLayout(
        [
          { width: 800, height: 400, name: 'captura_1.png' },
          { width: 400, height: 200, name: 'captura_2.png' }
        ],
        { maxWidth: 1600, padding: 20, gap: 16, headerHeight: 30 }
      );

      assert.equal(layout.canvasWidth, 840); // 800 + 20*2
      // Altura: 20 (top) + 30 (h1) + 400 (img1) + 16 (gap) + 30 (h2) + 200 (img2) + 20 (bottom) = 716
      assert.equal(layout.canvasHeight, 716);
      assert.equal(layout.items.length, 2);

      assert.equal(layout.items[0].imageX, 20);
      assert.equal(layout.items[0].headerY, 20);
      assert.equal(layout.items[0].imageY, 50);
      assert.equal(layout.items[0].drawWidth, 800);
      assert.equal(layout.items[0].drawHeight, 400);
      assert.equal(layout.items[0].label, '1/2 · captura_1.png');

      // Segunda imagen (400px) centrada en canvas de 840px => (840 - 400) / 2 = 220
      assert.equal(layout.items[1].imageX, 220);
      assert.equal(layout.items[1].headerY, 466);
      assert.equal(layout.items[1].imageY, 496);
      assert.equal(layout.items[1].label, '2/2 · captura_2.png');
    });

    test('escala proporcionalmente imágenes que superan maxWidth sin deformar relación de aspecto', () => {
      const layout = computeCollageLayout(
        [{ width: 2000, height: 1000, name: 'ancha.png' }],
        { maxWidth: 1040, padding: 20, gap: 20, headerHeight: 32 }
      );

      // maxContentWidth = 1040 - 40 = 1000 => drawWidth = 1000, drawHeight = 500
      assert.equal(layout.canvasWidth, 1040);
      assert.equal(layout.items[0].drawWidth, 1000);
      assert.equal(layout.items[0].drawHeight, 500);
    });

    test('escala uniformemente cuando la altura apilada excede maxHeight para proteger límites del lienzo', () => {
      const layout = computeCollageLayout(
        [
          { width: 800, height: 3000, name: 'larga_1.png' },
          { width: 800, height: 3000, name: 'larga_2.png' }
        ],
        { maxWidth: 1600, maxHeight: 3200, padding: 20, gap: 20, headerHeight: 30 }
      );

      assert.ok(layout.canvasHeight <= 3200, `canvasHeight (${layout.canvasHeight}) no debe superar maxHeight (3200)`);
      assert.ok(layout.items[0].drawWidth < 800);
      assert.ok(layout.items[0].drawHeight < 3000);
    });
  });

  describe('combineImagesToPngBlob — generación de PNG en canvas', () => {
    function createMockCanvasFactory(captured) {
      return () => {
        const ctx = {
          fillStyle: '',
          font: '',
          textBaseline: '',
          fillRect: (...args) => captured.rects.push(args),
          fillText: (...args) => captured.texts.push(args),
          drawImage: (...args) => captured.draws.push(args)
        };
        return {
          width: 0,
          height: 0,
          getContext: (type) => (type === '2d' ? ctx : null),
          toBlob: (cb, mime) => {
            captured.toBlobMime = mime;
            cb({ size: 2048, type: mime });
          }
        };
      };
    }

    test('rechaza entradas nulas, no-array o adjuntos sin dataUrl ni base64 válido', async () => {
      await assert.rejects(() => combineImagesToPngBlob(null), /no hay capturas válidas/i);
      await assert.rejects(() => combineImagesToPngBlob([]), /no hay capturas válidas/i);
      await assert.rejects(
        () => combineImagesToPngBlob([{ name: 'solo_meta.png', dataUrl: null }]),
        /no hay capturas válidas/i
      );
      await assert.rejects(
        () => combineImagesToPngBlob([null, 'invalido', {}]),
        /no hay capturas válidas/i
      );
    });

    test('combina múltiples adjuntos (incluyendo fallback base64) y respeta límite MAX_ATTACHMENTS_PER_TICKET', async () => {
      const captured = { rects: [], texts: [], draws: [], loadedSrcs: [], toBlobMime: null };
      const manyAttachments = Array.from({ length: MAX_ATTACHMENTS_PER_TICKET + 2 }, (_, idx) => ({
        name: `evidencia_${idx + 1}.png`,
        dataUrl: idx === 1 ? undefined : `data:image/png;base64,AAA${idx}`,
        base64: idx === 1 ? 'BBB1' : undefined,
        mimeType: idx === 1 ? 'image/jpeg' : undefined
      }));

      const blob = await combineImagesToPngBlob(manyAttachments, {
        loadImageFn: async (src) => {
          captured.loadedSrcs.push(src);
          return { width: 600, height: 300, _src: src };
        },
        createCanvasFn: createMockCanvasFactory(captured)
      });

      assert.equal(blob.type, 'image/png');
      assert.equal(captured.toBlobMime, 'image/png');
      assert.equal(captured.loadedSrcs.length, MAX_ATTACHMENTS_PER_TICKET);
      assert.equal(captured.loadedSrcs[1], 'data:image/jpeg;base64,BBB1');
      assert.equal(captured.draws.length, MAX_ATTACHMENTS_PER_TICKET);
      assert.equal(captured.texts[0][0], `1/${MAX_ATTACHMENTS_PER_TICKET} · evidencia_1.png`);
    });

    test('rechaza limpiamente si canvas.toBlob devuelve null', async () => {
      await assert.rejects(
        () =>
          combineImagesToPngBlob([{ name: 'a.png', dataUrl: 'data:image/png;base64,AA==' }], {
            loadImageFn: async () => ({ width: 100, height: 100 }),
            createCanvasFn: () => ({
              width: 0,
              height: 0,
              getContext: () => ({
                fillRect: () => {},
                fillText: () => {},
                drawImage: () => {}
              }),
              toBlob: (cb) => cb(null)
            })
          }),
        /no se pudo generar/i
      );
    });
  });

  describe('copyAllImagesToClipboard — escritura binaria en portapapeles', () => {
    test('rechaza si el navegador no soporta ClipboardItem o navigator.clipboard.write', async () => {
      await assert.rejects(
        () => copyAllImagesToClipboard([{ name: 'a.png', dataUrl: 'data:image/png;base64,AA==' }]),
        /portapapeles de imágenes no es compatible/i
      );
    });

    test('escribe un único ClipboardItem image/png en navigator.clipboard cuando hay soporte', async () => {
      const originalNavigator = globalThis.navigator;
      const originalWindow = globalThis.window;
      let writtenItems = null;

      try {
        globalThis.window = {
          ClipboardItem: class ClipboardItem {
            constructor(data) {
              this.data = data;
            }
          }
        };
        globalThis.navigator = {
          clipboard: {
            write: async (items) => {
              writtenItems = items;
            }
          }
        };

        const mockBlob = { size: 4096, type: 'image/png' };
        const result = await copyAllImagesToClipboard(
          [
            { name: 'img1.png', dataUrl: 'data:image/png;base64,AA==' },
            { name: 'img2.png', dataUrl: 'data:image/png;base64,BB==' }
          ],
          {
            combineFn: async () => mockBlob
          }
        );

        assert.equal(result, true);
        assert.equal(writtenItems.length, 1);
        assert.equal(writtenItems[0].data['image/png'], mockBlob);
      } finally {
        globalThis.navigator = originalNavigator;
        globalThis.window = originalWindow;
      }
    });
  });
});
