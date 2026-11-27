/**
 * imageCompressionService.js
 * Utilidad liviana y robusta para procesar, comprimir y manipular capturas de pantalla
 * para el módulo de Escalamiento Jira y la API Multimodal de Gemini.
 */

const MAX_IMAGE_DIMENSION = 1600; // Ancho o alto máximo para legibilidad óptima de texto sin sobrepeso
const COMPRESSION_QUALITY = 0.84; // Calidad de compresión para WebP / JPEG
const MAX_ATTACHMENTS_PER_TICKET = 4;

/**
 * Procesa un archivo o Blob de imagen, redimensionándolo si es necesario y extrayendo
 * su representación en Base64 tanto completa (dataUrl) como pura (para Gemini inlineData).
 * 
 * @param {File|Blob} file 
 * @param {string} [customName]
 * @returns {Promise<{ id: string, name: string, mimeType: string, base64: string, dataUrl: string, sizeKb: number, width: number, height: number }>}
 */
export async function processImageFile(file, customName = null) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      return reject(new Error("El archivo proporcionado no es una imagen válida."));
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Error al leer el archivo de imagen."));
    reader.onload = (e) => {
      const rawDataUrl = e.target.result;
      const img = new Image();
      img.onerror = () => reject(new Error("No se pudo cargar la imagen para procesamiento."));
      img.onload = () => {
        try {
          let { width, height } = img;
          
          // Calcular escala si excede las dimensiones máximas
          if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
            if (width > height) {
              height = Math.round((height * MAX_IMAGE_DIMENSION) / width);
              width = MAX_IMAGE_DIMENSION;
            } else {
              width = Math.round((width * MAX_IMAGE_DIMENSION) / height);
              height = MAX_IMAGE_DIMENSION;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          
          // Fondo neutro si la imagen tiene transparencia
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);

          // Usar image/jpeg o image/png según formato
          let outputMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
          let optimizedDataUrl = canvas.toDataURL(outputMime, COMPRESSION_QUALITY);
          let base64Pure = optimizedDataUrl.split(',')[1] || '';
          let sizeKb = Math.round((base64Pure.length * 3) / 4 / 1024);

          // Si el tamaño supera los 400KB, aplicar compresión optimizada para proteger localStorage y API
          if (sizeKb > 400) {
            outputMime = 'image/jpeg';
            optimizedDataUrl = canvas.toDataURL(outputMime, 0.74);
            base64Pure = optimizedDataUrl.split(',')[1] || '';
            sizeKb = Math.round((base64Pure.length * 3) / 4 / 1024);
          }

          const timestamp = Date.now();
          const randomSuffix = Math.random().toString(36).substr(2, 4);
          let cleanName = customName;
          if (!cleanName) {
            if (file.name && file.name !== 'image.png' && file.name !== 'blob') {
              cleanName = file.name;
            } else {
              cleanName = `captura_${timestamp.toString().slice(-4)}_${randomSuffix}.${outputMime === 'image/png' ? 'png' : 'jpg'}`;
            }
          }

          resolve({
            id: `att_${timestamp}_${randomSuffix}`,
            name: cleanName,
            mimeType: outputMime,
            base64: base64Pure,
            dataUrl: optimizedDataUrl,
            sizeKb,
            width,
            height,
            createdAt: new Date().toISOString()
          });
        } catch (err) {
          reject(err);
        }
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Copia una imagen directamente al portapapeles del sistema operativo
 * en formato binario para poder pegarla con Ctrl+V directamente en Jira, Slack o Paint.
 * 
 * @param {string} dataUrl 
 * @returns {Promise<boolean>}
 */
export async function copyImageToClipboard(dataUrl) {
  try {
    if (!navigator.clipboard || !window.ClipboardItem) {
      throw new Error("Portapapeles de imágenes no soportado en este navegador.");
    }

    const res = await fetch(dataUrl);
    const blob = await res.blob();
    
    // El portapapeles en la mayoría de navegadores solo acepta image/png
    let clipboardBlob = blob;
    if (blob.type !== 'image/png') {
      clipboardBlob = await convertBlobToPng(blob);
    }

    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': clipboardBlob })
    ]);
    return true;
  } catch (err) {
    console.warn("Fallo al copiar imagen en portapapeles binario:", err);
    return false;
  }
}

/**
 * Convierte un Blob de cualquier formato de imagen a PNG para portapapeles
 */
async function convertBlobToPng(blob) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      canvas.toBlob((pngBlob) => {
        if (pngBlob) resolve(pngBlob);
        else reject(new Error("No se pudo convertir a PNG."));
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Error al convertir imagen a PNG."));
    };
    img.src = url;
  });
}

/**
 * Descarga una imagen al disco local del usuario con un nombre limpio
 * 
 * @param {string} dataUrl 
 * @param {string} filename 
 */
export function downloadImage(dataUrl, filename = 'captura_evidencia.png') {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Extrae el dataUrl válido de un objeto adjunto, soportando fallback desde base64 + mimeType.
 *
 * @param {Object} att
 * @returns {string|null}
 */
function resolveAttachmentSrc(att) {
  if (!att || typeof att !== 'object') return null;
  if (typeof att.dataUrl === 'string' && att.dataUrl.trim().length > 0) {
    return att.dataUrl;
  }
  if (typeof att.base64 === 'string' && att.base64.trim().length > 0 && typeof att.mimeType === 'string' && att.mimeType.trim().length > 0) {
    return `data:${att.mimeType};base64,${att.base64}`;
  }
  return null;
}

/**
 * Carga una imagen desde una URL o DataURL en un entorno de navegador.
 *
 * @param {string} src
 * @returns {Promise<HTMLImageElement>}
 */
function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("No se pudo cargar una de las capturas para generar el collage."));
    img.src = src;
  });
}

/**
 * Calcula el layout vertical para apilar múltiples imágenes en un único lienzo sin deformar proporciones.
 *
 * @param {Array<{ width: number, height: number, name?: string }>} images
 * @param {{ maxWidth?: number, padding?: number, gap?: number, headerHeight?: number }} [options={}]
 * @returns {{ canvasWidth: number, canvasHeight: number, items: Array<{ index: number, name: string, label: string, headerY: number, imageX: number, imageY: number, drawWidth: number, drawHeight: number }> }}
 */
export function computeCollageLayout(images, options = {}) {
  if (!Array.isArray(images) || images.length === 0) {
    throw new Error("Se requiere al menos una imagen para calcular el collage.");
  }

  const maxWidth = typeof options.maxWidth === 'number' && options.maxWidth > 0 ? options.maxWidth : MAX_IMAGE_DIMENSION;
  const maxHeight = typeof options.maxHeight === 'number' && options.maxHeight > 0 ? options.maxHeight : 12000;
  const padding = typeof options.padding === 'number' && options.padding >= 0 ? options.padding : 20;
  const gap = typeof options.gap === 'number' && options.gap >= 0 ? options.gap : 20;
  const headerHeight = typeof options.headerHeight === 'number' && options.headerHeight >= 0 ? options.headerHeight : 32;
  const maxContentWidth = Math.max(100, maxWidth - padding * 2);

  let scaled = images.map((img, idx) => {
    if (
      !img ||
      typeof img.width !== 'number' ||
      typeof img.height !== 'number' ||
      !Number.isFinite(img.width) ||
      !Number.isFinite(img.height) ||
      img.width <= 0 ||
      img.height <= 0
    ) {
      throw new Error(`La imagen en la posición ${idx} tiene dimensiones inválidas.`);
    }

    let drawWidth = Math.round(img.width);
    let drawHeight = Math.round(img.height);
    if (drawWidth > maxContentWidth) {
      drawHeight = Math.round((img.height * maxContentWidth) / img.width);
      drawWidth = maxContentWidth;
    }

    const name = typeof img.name === 'string' && img.name.trim() ? img.name.trim() : `captura_${idx + 1}.png`;
    return {
      index: idx,
      name,
      label: `${idx + 1}/${images.length} · ${name}`,
      drawWidth,
      drawHeight
    };
  });

  const fixedVertical = padding * 2 + scaled.length * headerHeight + Math.max(0, scaled.length - 1) * gap;
  const totalImagesHeight = scaled.reduce((acc, item) => acc + item.drawHeight, 0);
  if (fixedVertical + totalImagesHeight > maxHeight && totalImagesHeight > 0) {
    const availableHeight = Math.max(100, maxHeight - fixedVertical);
    const scaleFactor = availableHeight / totalImagesHeight;
    scaled = scaled.map((item) => ({
      ...item,
      drawWidth: Math.max(1, Math.floor(item.drawWidth * scaleFactor)),
      drawHeight: Math.max(1, Math.floor(item.drawHeight * scaleFactor))
    }));
  }

  const widestContent = Math.max(...scaled.map((item) => item.drawWidth));
  const canvasWidth = widestContent + padding * 2;

  let currentY = padding;
  const items = scaled.map((item, idx) => {
    const headerY = currentY;
    const imageY = headerY + headerHeight;
    const imageX = Math.round((canvasWidth - item.drawWidth) / 2);
    currentY = imageY + item.drawHeight + (idx < scaled.length - 1 ? gap : padding);

    return {
      ...item,
      headerY,
      imageX,
      imageY
    };
  });

  return {
    canvasWidth,
    canvasHeight: currentY,
    items
  };
}

/**
 * Combina múltiples adjuntos de imagen en una sola imagen PNG vertical.
 *
 * @param {Array<{ dataUrl?: string, base64?: string, mimeType?: string, name?: string }>} attachments
 * @param {{ maxImages?: number, maxWidth?: number, padding?: number, gap?: number, headerHeight?: number, backgroundColor?: string, loadImageFn?: Function, createCanvasFn?: Function }} [options={}]
 * @returns {Promise<Blob>}
 */
export async function combineImagesToPngBlob(attachments, options = {}) {
  if (!Array.isArray(attachments)) {
    throw new Error("No hay capturas válidas disponibles para combinar.");
  }

  const maxImages = typeof options.maxImages === 'number' && options.maxImages > 0
    ? options.maxImages
    : MAX_ATTACHMENTS_PER_TICKET;

  const validItems = attachments
    .map((att, idx) => ({
      src: resolveAttachmentSrc(att),
      name: att?.name || `captura_${idx + 1}.png`
    }))
    .filter((item) => Boolean(item.src))
    .slice(0, maxImages);

  if (validItems.length === 0) {
    throw new Error("No hay capturas válidas disponibles para combinar.");
  }

  const loadImageFn = typeof options.loadImageFn === 'function' ? options.loadImageFn : loadImageElement;
  const createCanvasFn = typeof options.createCanvasFn === 'function'
    ? options.createCanvasFn
    : () => document.createElement('canvas');

  const loadedImages = await Promise.all(
    validItems.map(async (item) => {
      const img = await loadImageFn(item.src);
      return {
        img,
        width: img.width,
        height: img.height,
        name: item.name
      };
    })
  );

  const padding = typeof options.padding === 'number' && options.padding >= 0 ? options.padding : 20;
  const headerHeight = typeof options.headerHeight === 'number' && options.headerHeight >= 0 ? options.headerHeight : 32;
  const layout = computeCollageLayout(loadedImages, options);

  const canvas = createCanvasFn();
  canvas.width = layout.canvasWidth;
  canvas.height = layout.canvasHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error("No se pudo inicializar el contexto gráfico del lienzo.");
  }

  ctx.fillStyle = options.backgroundColor || '#0f172a';
  ctx.fillRect(0, 0, layout.canvasWidth, layout.canvasHeight);

  layout.items.forEach((item, idx) => {
    if (headerHeight > 0) {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(padding, item.headerY, layout.canvasWidth - padding * 2, headerHeight - 4);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '600 13px sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.label, padding + 10, item.headerY + Math.floor((headerHeight - 4) / 2));
    }

    ctx.drawImage(loadedImages[idx].img, item.imageX, item.imageY, item.drawWidth, item.drawHeight);
  });

  return new Promise((resolve, reject) => {
    canvas.toBlob((pngBlob) => {
      canvas.width = 0;
      canvas.height = 0;
      if (pngBlob) {
        resolve(pngBlob);
      } else {
        reject(new Error("No se pudo generar la imagen PNG combinada."));
      }
    }, 'image/png');
  });
}

/**
 * Combina todas las capturas adjuntas en una única imagen PNG vertical y la copia al portapapeles.
 *
 * @param {Array<{ dataUrl?: string, base64?: string, mimeType?: string, name?: string }>} attachments
 * @param {Object} [options={}]
 * @returns {Promise<boolean>}
 */
export async function copyAllImagesToClipboard(attachments, options = {}) {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard?.write ||
    typeof window === 'undefined' ||
    !window.ClipboardItem
  ) {
    throw new Error("El portapapeles de imágenes no es compatible con este navegador.");
  }

  const combineFn = typeof options.combineFn === 'function' ? options.combineFn : combineImagesToPngBlob;
  const pngBlob = await combineFn(attachments, options);

  await navigator.clipboard.write([
    new window.ClipboardItem({ 'image/png': pngBlob })
  ]);

  return true;
}

export { MAX_ATTACHMENTS_PER_TICKET };
