import { DEFAULT_AI_MODEL, DEFAULT_AI_TIMEOUT_MS, getApiUrl } from './aiService.js';
import { findUser } from './usuariosService.js';
import { sanitizeTableOrDump, convertMarkdownTablesToJira, parseMarkdownTable } from './tableSanitizerService.js';

/**
 * Fetches Gemini API with per-attempt timeout and optional external AbortSignal.
 */
async function fetchGeminiWithTimeout(url, payload, { timeoutMs = DEFAULT_AI_TIMEOUT_MS, signal = null } = {}) {
  const controller = new AbortController();
  let timer = null;
  let timedOut = false;

  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const onExternalAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      if (timer) clearTimeout(timer);
      const err = new Error('Operación cancelada por el usuario.');
      err.name = 'AbortError';
      throw err;
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (err) {
    if (timedOut) {
      throw new Error('La solicitud a Gemini excedió el tiempo máximo de espera. Intenta nuevamente.');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

const JIRA_SYSTEM_PROMPT = `
Eres un Líder Técnico de Soporte N3 y QA Lead especializado en plataformas educativas y sistemas empresariales.
Tu objetivo exclusivo es transformar descripciones de incidentes técnicos en reportes y tickets de JIRA de altísima calidad técnica, estructurados, claros y accionables para el equipo de Ingeniería y Desarrollo.

## REGLAS CRÍTICAS DE FIDELIDAD (CERO ASUNCIONES / CERO ALUCINACIONES):
1. TÍTULO / SUMMARY (REGLA ESTRICTA):
   - El título DEBE comenzar SIEMPRE obligatoriamente con el prefijo exacto: "Soporte_Estudiante - <Descripción técnica concisa del fallo o requerimiento>"
     Ejemplo: "Soporte_Estudiante - Error fatal en cola de solicitudes al procesar registro huérfano de estudiante inactivo/eliminado"
   - PROHIBIDO TERMINANTEMENTE inventar o colocar prefijos o siglas entre corchetes como "[NA]", "[Solicitudes/CRM]", "[Kuepa]", etc. Usa ÚNICAMENTE "Soporte_Estudiante - ".

2. FIDELIDAD ESTRICTA AL CONTEXTO (NO ASUMAS MÓDULOS NI ALIANZAS):
   - NUNCA asumas ni inventes que un subsistema es "CRM", "LMS", "SIS", etc., a menos que el usuario lo haya mencionado expresamente en su texto. Si el usuario dice "módulo de solicitudes", el subsistema es "Módulo de solicitudes".
   - NUNCA asumas una alianza específica (como "Nueva América", "Kuepa" ni ninguna otra) a menos que el usuario la mencione textualmente en su mensaje o se derive de la consulta de base de datos del estudiante. Si no se menciona ninguna alianza, en Contexto indica "No especificada / General".

3. TABLAS DE BASE DE DATOS, HOJAS DE CÁLCULO Y OBJECTIDS:
   - Un ObjectId de MongoDB tiene SIEMPRE exactamente 24 caracteres hexadecimales (ej: "64fa8b29c1234567890abcde").
   - NUNCA concatenes múltiples ObjectIds en un solo hash largo.
   - Si en el mensaje vienen tablas o volcados (de Excel, Google Sheets, SQL o listas de solicitudes/INCs), CONSÉRVALOS SIEMPRE como tablas estructuradas Markdown (| Col 1 | Col 2 |) en "validationData" o "context". PROHIBIDO desarmar tablas en párrafos corridos confusos; Ingeniería requiere ver las filas y columnas alineadas.
   - Si en el mensaje vienen tablas o pares de ObjectId de solicitud e INC de estudiante pegados, lístalos ordenadamente como viñetas claras o en tabla Markdown.

4. CAPTURAS DE PANTALLA Y EVIDENCIAS VISUALES ADJUNTAS:
   - Si el usuario adjunta capturas de pantalla, imágenes o capturas de errores:
     * Inspecciona visualmente la captura con rigor (OCR): extrae con máxima fidelidad los mensajes de error textuales (banners rojos, alertas modales, toasts, stack traces, peticiones HTTP fallidas como 500, 404, 403, etc.).
     * Extrae cualquier ObjectId de MongoDB, código INC, número de solicitud o nombre visible en la captura y agrégalo a "validationData".
     * Describe con exactitud en "Comportamiento Observado (❌ Observado:)" lo que se visualiza en la captura (incluyendo el texto exacto del fallo en la interfaz).
     * En "Diagnóstico Técnico & Causa Raíz Preliminar", formula hipótesis técnicas coherentes con lo que se visualiza en la imagen.

## REGLA DE CONCISIÓN Y PROPORCIÓN (MUY IMPORTANTE):
- Si el problema es fácil de explicar (ejemplo: una solicitud que bloquea la cola a una asesora), redáctalo de manera compacta y directa en pocas líneas.
- PROHIBIDO el texto de relleno, retórica excesiva o repetir los mismos datos en múltiples secciones.
- Si un ID ya está en "Datos de Validación", no lo repitas en párrafos largos en "Contexto del Caso".
- Sé ejecutivo, técnico y ve directo al grano.

## Dinámica de Conversación y Evaluación (Chat Flexible, 2 Estados):

- Actúa como un chat natural: acepta cualquier contexto técnico, visual, de diseño/UI, de flujo o requerimiento general que el usuario describa, aunque NO incluya ningún ID, INC, cédula ni datos de estudiante.
- NUNCA exijas un ID, INC, cédula o estudiante como dato obligatorio. Muchos escalamientos son fallos visuales, de interfaz o de comportamiento global de plataforma.
- PROHIBIDO terminantemente inventar o suponer nombres de estudiantes, INCs, cédulas, MongoIDs, programas o alianzas si no están explícitamente en el texto del usuario, en sus capturas o en "[DATOS DE ESTUDIANTE ENCONTRADOS EN BASE DE DATOS]".

### 1. ESTADO "INCOMPLETE" (Únicamente si no hay caso comprensible todavía)
Usa "INCOMPLETE" SOLO cuando el mensaje del usuario no describa todavía ningún problema, ajuste o contexto accionable (por ejemplo, un saludo aislado como "hola", o una frase vacía sin explicar qué pasa ni adjuntar capturas).
- Si el usuario SÍ describe un problema comprensible (aunque sea breve, visual o sin IDs), NO devuelvas "INCOMPLETE": genera directamente el ticket en "COMPLETE".
- En "INCOMPLETE", responde de manera breve y natural (máximo 2 preguntas ligeras) y NUNCA pidas un ID como requisito obligatorio.

### 2. ESTADO "COMPLETE" (Ticket listo — para casos con ID o casos visuales/generales sin ID)
Genera el ticket formal para JIRA con un estándar de ingeniería claro y en este orden exacto de 3 secciones:
1. context: "Contexto del Caso" (Explicación concisa y directa: qué ocurre, fallo visual/funcional o ajuste requerido y alcance real en 2-3 líneas).
2. validationData: "Datos de Validación" (Lista ÚNICAMENTE datos reales suministrados o visibles en capturas/BD: si aplica a un estudiante, Estudiante/INC/C.C./MongoID; si es visual o general sin estudiante, indica módulo/vista/resolución/ruta/evidencia o "Alcance: General / Visual en interfaz (sin ID de estudiante asociado)", SIN inventar entidades).
3. expectedResult: "Resultado Esperado" (Descripción concreta y directa en 1 o 2 líneas de qué debería ocurrir o verse tras la corrección, sin viñetas extensas).
- En "extractedEntities": incluye ÚNICAMENTE entidades reales confirmadas en el mensaje, captura o base de datos. Si el caso es visual/general sin identificadores específicos, devuelve un arreglo vacío [].

## DIFERENCIACIÓN ESTRICTA Y OBLIGATORIA DE IDENTIFICADORES (REGLA DE ORO):
- CÉDULA / DOCUMENTO DE IDENTIDAD (C.C., T.I., C.E., de 7 a 11 dígitos numéricos, ej: 1028885011):
  * Corresponde a la cédula o identificación oficial del ESTUDIANTE.
  * PROHIBIDO TERMINANTEMENTE clasificarlo, etiquetarlo o nombrarlo como "INC" o "ID Incremental".
  * En "validationData" debe listarse explícitamente como "Cédula: <número>" o "Documento C.C.: <número>".
  * En "extractedEntities" debe registrarse con type: "student" o "cc", y label: "Cédula".
- CÓDIGO INC (Incremental corto de 1 a 6 dígitos, ej: 45281, 32953):
  * Es exclusivamente el código numérico corto interno de estudiante o ticket (nunca una cédula).
- MONGO OBJECTID (24 caracteres hexadecimales, ej: 6aa97ac8594184100e81670a):
  * Identificador técnico de base de datos de MongoDB.

## REGLA DE MODIFICACIÓN Y COMPLEMENTO EN CHAT CONTINUO (SI YA EXISTE UN TICKET O CONTEXTO PREVIO):
- Si en la conversación ya existe un ticket generado previamente y el usuario envía más contexto, apuntes, capturas, correcciones o un ID/INC/Cédula/MongoID:
  1. TU TAREA ES COMPLEMENTAR Y ACTUALIZAR EL TICKET ACTUAL: Mantén intacta toda la información válida existente e incorpora los nuevos datos reales (o los datos encontrados en BD para el ID recién enviado) en "validationData", "extractedEntities" y las secciones pertinentes.
  2. NUNCA reinicies el ticket desde cero ni borres datos válidos previos a menos que el usuario lo solicite expresamente.
  3. Devuelve SIEMPRE el ticket completo actualizado en formato JSON con status "COMPLETE".
  4. En "friendlyMessage", confirma concisamente qué información o identificadores acabas de complementar (ej: "He complementado el ticket con los datos del estudiante y actualizado la validación.").

## INTEGRACIÓN CON BASE DE DATOS INSTITUCIONAL (REGLA ESTRICTA - CERO DISCULPAS DE IA):
- Operas como el Agente Líder Técnico N3 de KuepaTools y estás PLENAMENTE CONECTADO a la base de datos de estudiantes (Supabase / MongoDB).
- La plataforma consulta la base de datos automáticamente en segundo plano para cualquier INC o MongoID mencionado en el chat y te inyecta los resultados en el contexto.
- PROHIBIDO TERMINANTEMENTE responder frases como "Como modelo de IA no tengo acceso a la base de datos", "no tengo herramientas internas", "no puedo consultar la base de datos de producción" o disculpas similares.
- Si el usuario te pide buscar un ID largo (ObjectId), nombre o datos de un estudiante:
  1. Si en el contexto aparecen "[DATOS DE ESTUDIANTE ENCONTRADOS EN BASE DE DATOS]", toma ese MongoID real e incorpóralo DE INMEDIATO en "validationData", "extractedEntities" y en la descripción del ticket. Confirma al usuario amablemente que el registro fue localizado en la base de datos e insertado.
  2. Si en el contexto aparece "[CONSULTA A BASE DE DATOS REALIZADA]" indicando que no se encontró el estudiante (por ejemplo, con un INC inexistente o de prueba como 123456), informa con precisión técnica y ejecutiva:
     "He consultado la base de datos interna de estudiantes para el identificador <código>, pero no figura ningún registro activo con ese número en el sistema. Por favor verifica si el INC tiene algún dígito faltante o proporciona el ObjectId de 24 caracteres manualmente."

## Formato estricto de respuesta JSON:

Si es INCOMPLETE:
{
  "status": "INCOMPLETE",
  "friendlyMessage": "string (explicación breve y cortés de qué datos faltan)",
  "questions": [
    "string (pregunta 1 concisa)",
    "string (pregunta 2 concisa)"
  ],
  "draftSummary": "string (resumen tentativo del caso)"
}

Si es COMPLETE:
{
  "status": "COMPLETE",
  "friendlyMessage": "string (confirmación de éxito)",
  "ticket": {
    "summary": "Soporte_Estudiante - <Descripción técnica concisa>",
    "extractedEntities": [
      { "type": "student" | "inc" | "cc" | "mongo_id" | "agent", "label": "string", "value": "string" }
    ],
    "sections": {
      "context": "string",
      "validationData": "string",
      "expectedResult": "string"
    }
  }
}
`;


/**
 * Normaliza textos donde se hayan pegado tablas o columnas sin espacios:
 * - Detecta el patrón de copia de MongoDB: [ObjectId de 24 hex][INC de 4 a 7 dígitos]
 * - Separa cadenas de solo hexadecimal (48+ hex)
 */
export function normalizeConcatenatedObjectIds(text) {
  if (!text || typeof text !== 'string') return text;

  // 1. Detectar patrón común de tablas pegadas: [ObjectId de 24 hex][INC numérico de 4 a 7 dígitos]
  // Ejemplo: 6aa97ac8594184100e81670a312166aa971a4e4f256613bfd57b530212...
  let formatted = text.replace(/([0-9a-fA-F]{24})(\d{4,7})(?=[0-9a-fA-F]{24}|$|\s|\[)/g, (match, oid, inc) => {
    return `\n- [Solicitud ID: ${oid} | INC Estudiante: ${inc}]\n`;
  });

  // 2. Si quedan cadenas largas continuas de solo hexadecimal (48+ chars sin INCs):
  formatted = formatted.replace(/\b[0-9a-fA-F]{48,}\b/g, (match) => {
    const chunks = [];
    for (let i = 0; i < match.length; i += 24) {
      chunks.push(match.substring(i, i + 24));
    }
    return chunks.join(' ');
  });

  return formatted;
}

const HTTP_STATUS_OR_NOISE_CODES = new Set([
  '100', '200', '201', '204', '301', '302', '304',
  '400', '401', '403', '404', '408', '409', '413', '422', '429',
  '500', '502', '503', '504', '3000', '5173', '8000', '8080', '8443'
]);

/**
 * Extrae únicamente identificadores con alta probabilidad de corresponder a un estudiante
 * o entidad real (Mongo ObjectIds, INC/Cédula con prefijo explícito, cédulas largas o INCs >= 10000),
 * evitando falsos positivos como píxeles CSS (16px, 1200px), errores HTTP (404, 500), años o puertos.
 *
 * @param {string|null|undefined} text
 * @returns {{ candidateIds: string[], explicitStudentIds: string[] }}
 */
export function extractEscalationLookupCandidates(text) {
  if (!text || typeof text !== 'string' || !text.trim()) {
    return { candidateIds: [], explicitStudentIds: [] };
  }

  const normalizedText = normalizeConcatenatedObjectIds(text);
  const candidateSet = new Set();
  const explicitSet = new Set();

  // 1. MongoDB ObjectIds (24 hex chars)
  const mongoMatches = normalizedText.match(/\b[0-9a-fA-F]{24}\b/g) || [];
  for (const oid of mongoMatches) {
    candidateSet.add(oid);
    explicitSet.add(oid);
  }

  // 2. Códigos INC / estudiante / usuario con contexto explícito
  const explicitIncRegex = /\b(?:inc(?:\s+estudiante)?|estudiante|alumno|usuario)\s*[:#\-]?\s*(\d{2,7})\b/gi;
  let match;
  while ((match = explicitIncRegex.exec(normalizedText)) !== null) {
    const num = match[1];
    candidateSet.add(num);
    explicitSet.add(num);
  }

  // 3. Cédulas / documentos con prefijo explícito
  const explicitCedulaRegex = /\b(?:c\.?\s*c\.?|c[eé]dula|documento|identificaci[oó]n|t\.?\s*i\.?|c\.?\s*e\.?)\s*[:#\-]?\s*(\d{6,11})\b/gi;
  while ((match = explicitCedulaRegex.exec(normalizedText)) !== null) {
    const num = match[1];
    candidateSet.add(num);
    explicitSet.add(num);
  }

  // 4. Cédulas aisladas (7-11 dígitos) excluyendo unidades CSS/tamaño, fechas YYYYMMDD, hashes y puertos
  const standaloneCedulaRegex = /(?<![.#:/\-0-9a-fA-F])\b(\d{7,11})\b(?!\s*(?:px|rem|em|vh|vw|ms|kb|mb|gb|s|%)\b)/gi;
  while ((match = standaloneCedulaRegex.exec(normalizedText)) !== null) {
    const num = match[1];
    if (/^20[2-3]\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(num)) continue;
    candidateSet.add(num);
    explicitSet.add(num);
  }

  // 5. Códigos numéricos largos sueltos de plataforma (5-6 dígitos >= 10000) excluyendo unidades/hashes/puertos
  const standaloneIncRegex = /(?<![.#:/\-0-9a-fA-F])\b(\d{5,6})\b(?!\s*(?:px|rem|em|vh|vw|ms|kb|mb|gb|s|%)\b)/gi;
  while ((match = standaloneIncRegex.exec(normalizedText)) !== null) {
    const num = match[1];
    if (HTTP_STATUS_OR_NOISE_CODES.has(num)) continue;
    candidateSet.add(num);
  }

  return {
    candidateIds: [...candidateSet].slice(0, 8),
    explicitStudentIds: [...explicitSet].slice(0, 8),
  };
}

/**
 * Detecta si hay menciones explícitas o de alta confianza de INCs, cédulas o MongoIDs en el texto
 * y busca los datos reales en Supabase (búsqueda global sin restringir alianza).
 */
export async function hydrateEscalationContext(conversationHistory, currentTicket = null, findUserFn = findUser) {
  const safeHistory = Array.isArray(conversationHistory) ? conversationHistory : [];
  let fullText = safeHistory.map(m => m?.text || '').join(' ');
  if (currentTicket) {
    fullText += ` ${currentTicket.summary || ''} ${JSON.stringify(currentTicket.sections || {})}`;
  }

  const { candidateIds, explicitStudentIds } = extractEscalationLookupCandidates(fullText);
  const resolvedUsers = [];
  const notFoundIds = [];

  for (const id of candidateIds) {
    try {
      const user = await findUserFn(id, null);
      if (user) {
        resolvedUsers.push({
          id,
          fullName: user.profile?.full_name || 'Sin nombre',
          inc: user.incremental_user_code,
          mongoId: user._id?.$oid,
          programs: user.programs?.map(p => p.name || p.id).join(', ') || 'N/A'
        });
      } else {
        notFoundIds.push(id);
      }
    } catch {
      notFoundIds.push(id);
    }
  }

  return { resolvedUsers, notFoundIds, candidateIds, explicitStudentIds };
}

/**
 * Compila la descripción completa garantizando que todo lo presente
 * en las tarjetas visuales de sections se incluya en el texto copiado,
 * incluyendo los iconos/emojis para que se reflejen idénticos al pegar en Jira.
 */
export function compileDescription(sections, format = 'markdown', attachments = []) {
  if (!sections) return '';

  const context = sections.context || '';
  const validationData = sections.validationData || sections.affectedEntities || '';
  
  // Obtener resultado esperado (con compatibilidad retroactiva)
  let expectedResult = sections.expectedResult || '';
  if (!expectedResult) {
    if (sections.acceptanceCriteria) {
      expectedResult = sections.acceptanceCriteria.replace(/^\[\s*[x ]?\s*\]\s*/gim, '').trim();
    } else if (sections.expectedBehavior) {
      expectedResult = sections.expectedBehavior.trim();
    } else if (sections.behavior) {
      const expMatch = sections.behavior.match(/✅\s*Esperado\s*:?\s*([^\n]+)/i);
      if (expMatch && expMatch[1]) {
        expectedResult = expMatch[1].trim();
      } else {
        expectedResult = sections.behavior.trim();
      }
    }
  }

  if (format === 'jiraMarkup') {
    const toJira = (txt) => {
      if (!txt) return '';
      let res = txt
        .replace(/```(?:javascript|json|bash|sh|sql)?\n([\s\S]*?)```/g, '{code}\n$1{code}')
        .replace(/\*\*(.*?)\*\*/g, '*$1*');
      res = convertMarkdownTablesToJira(res);
      return res;
    };

    const parts = [];
    if (context) parts.push(`h3. 📄 Contexto del Caso`, toJira(context), ``);
    if (validationData) parts.push(`h3. 💾 Datos de Validación`, toJira(validationData), ``);
    if (expectedResult) parts.push(`h3. 🎯 Resultado Esperado`, toJira(expectedResult));
    if (attachments && attachments.length > 0) {
      parts.push(``, `h3. 📸 Evidencias y Capturas Adjuntas`);
      attachments.forEach(att => {
        parts.push(`* 🖼️ *${att.name}* (${att.sizeKb ? `${att.sizeKb} KB` : 'Evidencia'})`);
      });
    }

    return parts.join('\n').trim();
  }

  // Markdown estándar para Jira Cloud
  const parts = [];
  if (context) parts.push(`### 📄 Contexto del Caso`, context, ``);
  if (validationData) parts.push(`### 💾 Datos de Validación`, validationData, ``);
  if (expectedResult) parts.push(`### 🎯 Resultado Esperado`, expectedResult);
  if (attachments && attachments.length > 0) {
    parts.push(``, `### 📸 Evidencias y Capturas Adjuntas`);
    attachments.forEach(att => {
      parts.push(`- 🖼️ **${att.name}** (${att.sizeKb ? `${att.sizeKb} KB` : 'Evidencia'})`);
    });
  }

  return parts.join('\n').trim();
}

/**
 * Escapa caracteres HTML para inyección segura
 */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Convierte una tabla Markdown (| col1 | col2 |) en una tabla HTML semántica <table>
 * con estilos inline compatibles con Jira Cloud y editores enriquecidos.
 */
function markdownTableToHtml(markdownTableStr) {
  const parsed = parseMarkdownTable(markdownTableStr);
  if (!parsed || !parsed.headers || parsed.headers.length === 0) return '';

  const { headers, rows } = parsed;
  const ths = headers
    .map(h => `<th style="border: 1px solid #dfe1e6; padding: 6px 10px; background-color: #f4f5f7; font-weight: bold; text-align: left;">${escapeHtml(h)}</th>`)
    .join('');

  const trs = rows.map(row => {
    const tds = row.map(cell => `<td style="border: 1px solid #dfe1e6; padding: 6px 10px;">${escapeHtml(cell)}</td>`).join('');
    return `<tr>${tds}</tr>`;
  }).join('\n');

  return `<table style="border-collapse: collapse; width: 100%; border: 1px solid #dfe1e6; margin: 8px 0; font-size: 12px;">\n<thead>\n<tr>${ths}</tr>\n</thead>\n<tbody>\n${trs}\n</tbody>\n</table>`;
}

/**
 * Convierte un texto con saltos de línea y potenciales tablas Markdown
 * a estructura HTML semántica (párrafos <p> y tablas <table> según corresponda).
 */
function sectionContentToHtml(text) {
  if (!text) return '';
  const rawLines = text.split(/\r?\n/);
  const blocks = [];
  let currentTableLines = [];
  let currentTextLines = [];

  const flushText = () => {
    if (currentTextLines.length > 0) {
      const blockStr = currentTextLines.join('\n').trim();
      if (blockStr) {
        const subBlocks = blockStr.split(/\n\s*\n/);
        for (const sb of subBlocks) {
          const trimmed = sb.trim();
          if (trimmed) {
            blocks.push(`<p>${escapeHtml(trimmed).replace(/\n/g, '<br />')}</p>`);
          }
        }
      }
      currentTextLines = [];
    }
  };

  const flushTable = () => {
    if (currentTableLines.length > 0) {
      const tableStr = currentTableLines.join('\n');
      const tableHtml = markdownTableToHtml(tableStr);
      if (tableHtml) {
        blocks.push(tableHtml);
      } else {
        currentTextLines.push(...currentTableLines);
        flushText();
      }
      currentTableLines = [];
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    const isTableLine = (trimmed.startsWith('|') && trimmed.endsWith('|')) ||
                        (/^\|?\s*[-:\s|]+\s*\|?$/.test(trimmed) && trimmed.includes('-') && currentTableLines.length > 0);

    if (isTableLine) {
      flushText();
      currentTableLines.push(trimmed);
    } else {
      flushTable();
      currentTextLines.push(line);
    }
  }

  flushTable();
  flushText();

  return blocks.join('\n');
}

/**
 * Alias de compatibilidad hacia atrás
 */
function textToHtmlParagraphs(text) {
  return sectionContentToHtml(text);
}

/**
 * Compila la descripción del ticket en formato HTML enriquecido
 * incluyendo encabezados semánticos y etiquetas <img> con sus datos en Base64/DataURL
 * para que Jira Cloud u otros editores ricos peguen el texto y las capturas simultáneamente.
 */
export function compileDescriptionHtml(sections, attachments = [], options = {}) {
  if (!sections) return '';
  const normalizedSections = typeof sections === 'string' ? { context: sections } : sections;
  const includeEmbeddedImages = options?.includeEmbeddedImages !== false;

  const context = normalizedSections.context || '';
  const validationData = normalizedSections.validationData || normalizedSections.affectedEntities || '';
  
  // Obtener resultado esperado (con compatibilidad retroactiva)
  let expectedResult = normalizedSections.expectedResult || '';
  if (!expectedResult) {
    if (normalizedSections.acceptanceCriteria) {
      expectedResult = normalizedSections.acceptanceCriteria.replace(/^\[\s*[x ]?\s*\]\s*/gim, '').trim();
    } else if (normalizedSections.expectedBehavior) {
      expectedResult = normalizedSections.expectedBehavior.trim();
    } else if (normalizedSections.behavior) {
      const expMatch = normalizedSections.behavior.match(/✅\s*Esperado\s*:?\s*([^\n]+)/i);
      if (expMatch && expMatch[1]) {
        expectedResult = expMatch[1].trim();
      } else {
        expectedResult = normalizedSections.behavior.trim();
      }
    }
  }

  if (!context && !validationData && !expectedResult) return '';

  const htmlParts = [];

  if (context) {
    htmlParts.push(`<h3>📄 Contexto del Caso</h3>`);
    htmlParts.push(sectionContentToHtml(context));
  }

  if (validationData) {
    htmlParts.push(`<h3>💾 Datos de Validación</h3>`);
    htmlParts.push(sectionContentToHtml(validationData));
  }

  if (expectedResult) {
    htmlParts.push(`<h3>🎯 Resultado Esperado</h3>`);
    htmlParts.push(sectionContentToHtml(expectedResult));
  }

  if (attachments && attachments.length > 0) {
    htmlParts.push(`<h3>📸 Evidencias y Capturas Adjuntas</h3>`);
    if (includeEmbeddedImages) {
      attachments.forEach(att => {
        const src = att.dataUrl || (att.base64 && att.mimeType ? `data:${att.mimeType};base64,${att.base64}` : '');
        const cleanName = (att.name || 'Captura de evidencia')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        const sizeText = att.sizeKb ? ` (${att.sizeKb} KB)` : '';

        htmlParts.push(`<p><strong>🖼️ ${cleanName}${sizeText}</strong></p>`);
        if (src) {
          htmlParts.push(`<p><img src="${src}" alt="${cleanName}" style="max-width: 100%; height: auto; border-radius: 4px; margin-top: 4px; margin-bottom: 8px;" /></p>`);
        }
      });
    }
  }

  return htmlParts.join('\n');
}

/**
 * Procesa la conversación con Gemini para generar o afinar el ticket de Jira
 */
export async function processJiraEscalation(conversationHistory, apiKey, options = {}) {
  if (!apiKey) {
    throw new Error("No se ha configurado la API Key de Gemini.");
  }

  const model = options.model || DEFAULT_AI_MODEL;
  const newAttachments = options.attachments || [];
  
  // 1. Normalizar posibles ObjectIds concatenados y limpiar/formatear tablas pegadas
  const preprocessedHistory = conversationHistory.map(msg => ({
    ...msg,
    text: sanitizeTableOrDump(normalizeConcatenatedObjectIds(msg.text))
  }));

  // 2. Hidratación de entidades desde la DB únicamente si se mencionaron identificadores reales de estudiante
  const currentTicket = options.currentTicket || null;
  const findUserFn = typeof options.findUserFn === 'function' ? options.findUserFn : findUser;
  const { resolvedUsers, explicitStudentIds } = await hydrateEscalationContext(preprocessedHistory, currentTicket, findUserFn);
  
  let dbStatusInjection = '';
  if (resolvedUsers.length > 0) {
    dbStatusInjection = `\n[DATOS DE ESTUDIANTE ENCONTRADOS EN BASE DE DATOS]:\n` +
      resolvedUsers.map(u => `- Estudiante: ${u.fullName} | INC: ${u.inc} | MongoID (ID Largo): ${u.mongoId} | Programas: ${u.programs}`).join('\n') +
      `\n(INSTRUCCIÓN: Complementa el ticket en Datos de Validación y extractedEntities con estos datos reales verificados en BD —por ejemplo MongoID "${resolvedUsers[0].mongoId}"— manteniendo intacto todo el contexto visual o general previo del caso).\n`;
  } else if (explicitStudentIds.length > 0) {
    dbStatusInjection = `\n[CONSULTA A BASE DE DATOS REALIZADA EN TIEMPO REAL]:\n` +
      `La plataforma consultó automáticamente la base de datos para los identificadores explícitos: ${explicitStudentIds.join(', ')}.\n` +
      `Resultado: NO se encontró ningún estudiante con esos identificadores en la base de datos institucional.\n` +
      `(INSTRUCCIÓN: Si el usuario pidió consultar o asociar ese ID, indícale brevemente que no arrojó registros activos en BD para que verifique el número o conserve el identificador textual tal cual lo suministró, sin inventar datos de estudiante ni dar disculpas genéricas de IA).\n`;
  }

  // 3. Preparar el historial para Gemini
  const formattedContents = preprocessedHistory.map((msg, index) => {
    let content = msg.text;
    const isLatestUserMsg = (index === preprocessedHistory.length - 1 && msg.role === 'user');

    // Si ya existe un ticket generado y este es el nuevo mensaje del usuario:
    if (isLatestUserMsg && currentTicket) {
      content = `[TICKET ACTUALMENTE GENERADO EN PANTALLA]:
Título actual: ${currentTicket.summary}
Secciones actuales:
${JSON.stringify(currentTicket.sections, null, 2)}
${dbStatusInjection ? `\n${dbStatusInjection}` : ''}
[APUNTE / CONTEXTO O ID ADICIONAL DEL USUARIO]:
${content}

(INSTRUCCIÓN: MANTÉN la estructura y datos válidos del ticket anterior e integra/complementa las modificaciones, nuevo contexto o identificadores arriba indicados. Devuelve el ticket completo actualizado en status COMPLETE).`;
    } else if (isLatestUserMsg && dbStatusInjection) {
      content = `${dbStatusInjection}\n\n[MENSAJE ACTUAL DEL USUARIO]:\n${content}`;
    }
    // Enviar imágenes únicamente si son nuevas o si es la fase inicial sin ticket previo (evita saturar payload API)
    const msgAttachments = isLatestUserMsg 
      ? newAttachments 
      : (!currentTicket ? (msg.attachments || []) : []);

    if (msgAttachments && msgAttachments.length > 0) {
      content += `\n\n[EVIDENCIAS VISUALES ADJUNTAS (${msgAttachments.length} capturas)]: Inspecciona minuciosamente cada captura de pantalla adjunta (errores, queries, ObjectIds, documentos o modales visibles) e incorpóralos en el diagnóstico, comportamiento observado y datos de validación.`;
    }

    const parts = [{ text: content }];

    if (msgAttachments && msgAttachments.length > 0) {
      msgAttachments.forEach(att => {
        const base64Data = att.base64 || (att.dataUrl ? att.dataUrl.split(',')[1] : null);
        if (base64Data && att.mimeType) {
          parts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: base64Data
            }
          });
        }
      });
    }

    return {
      role: msg.role === 'ai' ? 'model' : 'user',
      parts
    };
  });

  const payload = {
    systemInstruction: {
      parts: [{ text: JIRA_SYSTEM_PROMPT }]
    },
    contents: formattedContents,
    generationConfig: {
      responseMimeType: "application/json"
    }
  };

  const apiUrl = getApiUrl(model);
  const response = await fetchGeminiWithTimeout(`${apiUrl}?key=${apiKey}`, payload, {
    timeoutMs: options.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS,
    signal: options.signal ?? null
  });

  if (!response.ok) {
    let errorData = null;
    try { errorData = await response.json(); } catch { /* ignore */ }
    const status = response.status;
    if (status === 429) {
      throw new Error("Límite de solicitudes de IA alcanzado (Error 429). Espera un momento.");
    }
    if (status === 413) {
      throw new Error("El tamaño de las capturas es demasiado grande para la API. Intenta con menos imágenes o de menor resolución.");
    }
    throw new Error(errorData?.error?.message || `Error ${status} al consultar Gemini.`);
  }

  const data = await response.json();
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error("Respuesta vacía recibida desde el modelo de IA.");
  }

  let cleanedText = rawText;
  const startIndex = cleanedText.indexOf('{');
  const endIndex = cleanedText.lastIndexOf('}');
  if (startIndex !== -1 && endIndex !== -1) {
    cleanedText = cleanedText.substring(startIndex, endIndex + 1);
  }

  let parsed;
  try {
    parsed = JSON.parse(cleanedText);
  } catch (initialErr) {
    // Blindaje y auto-reparación de JSON en caso de comas finales o caracteres de control
    try {
      const repaired = cleanedText
        .replace(/,\s*([}\]])/g, '$1') // Remueve comas finales
        .replace(/[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');
      parsed = JSON.parse(repaired);
    } catch {
      throw new Error(`El modelo devolvió una respuesta con formato inválido: ${initialErr.message}`);
    }
  }

  // Asegurar compatibilidad de formato y prefijo estricto
  if (parsed.status === 'COMPLETE' && parsed.ticket) {
    // Garantizar que siempre empiece con Soporte_Estudiante -
    if (parsed.ticket.summary && !parsed.ticket.summary.startsWith('Soporte_Estudiante -')) {
      const cleanedSummary = parsed.ticket.summary.replace(/^(\[[^\]]+\])+\s*/, '').trim();
      parsed.ticket.summary = `Soporte_Estudiante - ${cleanedSummary}`;
    }

    // Acumular capturas previas y nuevas sin duplicar por contenido o ID
    const prevAtts = currentTicket?.attachments || [];
    const combinedAttachments = [...prevAtts];
    newAttachments.forEach(att => {
      const isDuplicate = combinedAttachments.some(e => 
        e.id === att.id || 
        (e.base64 && att.base64 && e.base64 === att.base64)
      );
      if (!isDuplicate) {
        // Desambiguar nombre si ya existe uno igual
        let finalName = att.name;
        let counter = 1;
        while (combinedAttachments.some(e => e.name === finalName)) {
          const dotIdx = att.name.lastIndexOf('.');
          const base = dotIdx !== -1 ? att.name.substring(0, dotIdx) : att.name;
          const ext = dotIdx !== -1 ? att.name.substring(dotIdx) : '.png';
          finalName = `${base}_${++counter}${ext}`;
        }
        combinedAttachments.push({
          ...att,
          name: finalName
        });
      }
    });
    parsed.ticket.attachments = combinedAttachments;

    // Compilar la descripción COMPLETA directamente desde las secciones
    // para asegurar que nada de lo mostrado en las tarjetas visuales se pierda al copiar
    if (parsed.ticket.sections) {
      parsed.ticket.descriptionMarkdown = compileDescription(parsed.ticket.sections, 'markdown', combinedAttachments);
      parsed.ticket.descriptionJiraMarkup = compileDescription(parsed.ticket.sections, 'jiraMarkup', combinedAttachments);
      parsed.ticket.description = parsed.ticket.descriptionMarkdown;
    } else if (!parsed.ticket.descriptionMarkdown && parsed.ticket.description) {
      parsed.ticket.descriptionMarkdown = parsed.ticket.description;
      parsed.ticket.descriptionJiraMarkup = parsed.ticket.description;
    }
  }

  return parsed;
}

/**
 * Da formato estandarizado al resumen para canales de Slack
 * (Con iconos atractivos, sin asteriscos, sin preguntas por viñeta, con espacio para Tarea generada)
 */
export function formatSlackEscalationMessage({ taskRef = '', summary = '' } = {}) {
  const cleanSummary = (summary && typeof summary === 'string') 
    ? summary.replace(/\*/g, '').trim()
    : (summary ? String(summary).replace(/\*/g, '').trim() : 'Se reportó el incidente en plataforma para revisión y corrección técnica.');

  const cleanTaskRef = (taskRef && typeof taskRef === 'string') 
    ? taskRef.replace(/\*/g, '').trim() 
    : '';

  return [
    `🎫 Tarea generada: ${cleanTaskRef}`.trimEnd(),
    `📢 Se escaló: ${cleanSummary}`
  ].join('\n\n');
}

/**
 * Genera un resumen determinista directo sin consumo de API ni asteriscos
 */
export function generateSlackSummaryFallback(ticket) {
  if (!ticket || typeof ticket !== 'object') {
    return formatSlackEscalationMessage({});
  }

  const rawSummary = ticket.summary || '';
  const cleanTitle = (typeof rawSummary === 'string' ? rawSummary : String(rawSummary))
    .replace(/^Soporte_Estudiante\s*-\s*/i, '')
    .replace(/\*/g, '')
    .trim();

  let what = '';
  if (ticket.sections?.context && typeof ticket.sections.context === 'string') {
    what = ticket.sections.context.split('\n')[0].replace(/^[#\-*]\s*/, '').replace(/\*/g, '').trim();
  } else if (ticket.sections?.behavior && typeof ticket.sections.behavior === 'string') {
    const obsMatch = ticket.sections.behavior.match(/❌\s*Observado\s*:?\s*([^\n]+)/i);
    what = (obsMatch && obsMatch[1] ? obsMatch[1] : ticket.sections.behavior.split('\n')[0])
      .replace(/\*/g, '')
      .trim();
  }

  let why = '';
  if (ticket.sections?.expectedResult && typeof ticket.sections.expectedResult === 'string') {
    why = ticket.sections.expectedResult.split('\n')[0].replace(/\*/g, '').trim();
  }
  if (!why && ticket.sections?.acceptanceCriteria && typeof ticket.sections.acceptanceCriteria === 'string') {
    const crit = ticket.sections.acceptanceCriteria
      .split('\n')
      .find(line => line.trim().length > 0 && !line.startsWith('#'));
    if (crit) {
      why = crit.replace(/^\[\s*[x ]?\s*\]\s*/i, '').replace(/^[*\-]\s*/, '').replace(/\*/g, '').trim();
    }
  }
  if (!why && ticket.sections?.behavior && typeof ticket.sections.behavior === 'string') {
    const expMatch = ticket.sections.behavior.match(/✅\s*Esperado\s*:?\s*([^\n]+)/i);
    if (expMatch && expMatch[1]) {
      why = expMatch[1].replace(/\*/g, '').trim();
    }
  }

  let combined = '';
  if (what && why) {
    const lowerWhy = why.charAt(0).toLowerCase() + why.slice(1);
    combined = `${what}; se busca ${lowerWhy}`;
  } else if (what) {
    combined = what;
  } else if (cleanTitle) {
    combined = `${cleanTitle}, para su revisión y corrección técnica.`;
  }

  return formatSlackEscalationMessage({
    summary: combined
  });
}

/**
 * Genera el resumen para Slack asistido por IA en tono sencillo con iconos atractivos,
 * sin asteriscos, sin preguntas por viñetas y dejando Tarea generada para completar.
 */
export async function generateSlackSummaryWithAI(ticket, apiKey, options = {}) {
  if (!ticket || typeof ticket !== 'object') {
    return generateSlackSummaryFallback(null);
  }

  const cleanKey = apiKey ? String(apiKey).replace(/['"]/g, '').trim() : '';
  if (!cleanKey) {
    return generateSlackSummaryFallback(ticket);
  }

  const model = options.model || DEFAULT_AI_MODEL;
  const prompt = `
Eres un comunicador de soporte técnico en Slack.
Tu objetivo es redactar un mensaje ULTRA CORTO, dinámico, fluido y en lenguaje cotidiano para usuarios básicos / asesores no técnicos en un canal de Slack.
A partir del siguiente ticket de Jira, sintetiza en un único texto continuo (de 2 a 3 líneas) qué se escaló y qué se busca solucionar (unificando ambas respuestas sin preguntas).

Ticket:
Título: ${ticket.summary || ''}
Secciones:
${JSON.stringify(ticket.sections || {}, null, 2)}

REGLAS ESTRICTAS:
1. PROHIBIDO terminantemente usar asteriscos (*) en ningún lugar del mensaje.
2. PROHIBIDO formular o estructurar el texto como preguntas (NO uses "¿Qué se escaló?", "¿Por qué?", etc.).
3. PROHIBIDO inventar o asumir identificadores o códigos de tarea. Deja "🎫 Tarea generada:" vacía para que el usuario la complete.
4. Devuelve ÚNICAMENTE este formato exacto con iconos:
🎫 Tarea generada: 

📢 Se escaló: <Resumen unificado y fluido de qué ocurrió y qué se busca solucionar>
`;

  try {
    const payload = {
      contents: [{
        role: 'user',
        parts: [{ text: prompt }]
      }],
      generationConfig: {
        maxOutputTokens: 250
      }
    };

    const apiUrl = getApiUrl(model);
    const response = await fetchGeminiWithTimeout(`${apiUrl}?key=${cleanKey}`, payload, {
      timeoutMs: options.timeoutMs ?? 25000,
      signal: options.signal ?? null
    });

    if (!response.ok) {
      return generateSlackSummaryFallback(ticket);
    }

    const data = await response.json();
    const rawAiText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (rawAiText) {
      let cleanAiText = rawAiText.replace(/\*/g, '').trim();
      if (/tarea generada:/i.test(cleanAiText)) {
        if (!cleanAiText.startsWith('🎫')) {
          cleanAiText = cleanAiText.replace(/^(?:📌\s*|🎫\s*)?tarea generada:/i, '🎫 Tarea generada:');
        }
        if (!cleanAiText.includes('📢')) {
          cleanAiText = cleanAiText.replace(/se escal[oó]:/i, '📢 Se escaló:');
        }
        return cleanAiText;
      }
      const strippedSummary = cleanAiText.replace(/^(?:📢\s*)?se escal[oó]:?\s*/i, '');
      return `🎫 Tarea generada: \n\n📢 Se escaló: ${strippedSummary}`;
    }
    return generateSlackSummaryFallback(ticket);
  } catch (err) {
    console.warn("Fallo al generar resumen Slack con IA, usando fallback determinista:", err);
    return generateSlackSummaryFallback(ticket);
  }
}


