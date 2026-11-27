/**
 * studentHydrator.js
 * 
 * Servicio de "hidratación" de estudiantes: dado un texto en lenguaje natural,
 * detecta todos los INCs y ObjectIDs mencionados, busca los estudiantes en la BD,
 * y devuelve perfiles ricos listos para inyectar como contexto al LLM.
 * 
 * Esto permite que la IA reciba datos reales (nombre, programas, IDs largos)
 * SIN tener que preguntar al usuario, reduciendo fricciones.
 */

import { findUser, findUsersByIncList, findUsersByMongoIds } from './usuariosService.js';
import { supabase } from './supabaseClient.js';
import { ALLIANCE_IDS } from '../utils/constants.js';
import { cleanTicketNoise } from '../utils/academicTerms.js';

/**
 * Detecta todos los números que parecen INCs en el texto.
 * Un INC es un número de 1 a 7 dígitos que NO forma parte de un ObjectID (24 hex chars).
 * 
 * @param {string} text - Texto del usuario
 * @returns {string[]} - Array de INCs encontrados como strings
 */
export function extractINCs(text) {
  if (!text || typeof text !== 'string') return [];
  // Limpiar ruido de tickets (menciones de Slack, enlaces externos, números de tickets)
  const cleanedText = cleanTicketNoise(text);

  // Primero, eliminamos los ObjectIDs para no confundir dígitos dentro de ellos
  const textWithoutObjectIds = cleanedText.replace(/\b[a-f0-9]{24}\b/gi, '___OID___');
  
  // Buscamos secuencias de dígitos de 1-7 caracteres para capturar INCs cortos y largos.
  // Se excluyen números de 1-2 dígitos que sean respuestas de selección ("1", "2", "el 3")
  // para evitar falsos positivos en mensajes de desambiguación.
  const matches = textWithoutObjectIds.match(/\b\d{1,7}\b/g) || [];
  
  // Filtrar falsos positivos comunes
  const filtered = matches.filter(n => {
    const num = parseInt(n, 10);
    // Excluir números de 1-2 dígitos (respuestas de selección, opciones de menú)
    if (n.length <= 2) return false;
    // Excluir años comunes (2020-2035)
    if (num >= 2020 && num <= 2035) return false;
    return true;
  });
  
  // Deduplicar
  return [...new Set(filtered)];
}

/**
 * Detecta todos los ObjectIDs (24 caracteres hexadecimales) en el texto.
 * 
 * @param {string} text - Texto del usuario
 * @returns {string[]} - Array de ObjectIDs encontrados
 */
export function extractObjectIDs(text) {
  if (!text || typeof text !== 'string') return [];
  const matches = text.match(/\b[a-f0-9]{24}\b/gi) || [];
  return [...new Set(matches)];
}

/**
 * Determina si es necesario consultar e inyectar los grupos inscritos de los estudiantes.
 * Para inscripciones puras (enroll_user), consultar todos los grupos es innecesario,
 * sobrecarga el contexto con cientos de IDs y produce alucinaciones de tokens en el LLM.
 * Solo se requiere para retiros, traslados o eliminación de cuatrimestres.
 * 
 * @param {string} text - Texto del usuario
 * @returns {boolean}
 */
export function isGroupLookupNeeded(text) {
  if (!text || typeof text !== 'string') return false;
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  const withdrawOrTransferRegex = /\b(retir\w*|sac\w*|desinscrib\w*|desmatricul\w*|traslad\w*|mov\w*|cambi\w*|elimin\w*|baj\w*|quit\w*|c[1-9]|c10|m0|modulo\s*0|alpha|alfa|materias|grupos?\s+actual\w*|grupos?\s+inscrit\w*)\b/i;
  return withdrawOrTransferRegex.test(normalized);
}

const programNamesCache = new Map();

/**
 * Dado un array de program structure IDs, busca sus nombres en el catálogo de Supabase
 * usando una caché en memoria para evitar re-consultar programas conocidos.
 * 
 * @param {string[]} programIds - Array de ObjectIDs de programas (structure)
 * @param {string} allianceId - ObjectID de la alianza
 * @returns {Promise<Object>} - Mapa de programId → nombre
 */
export async function resolveProgramNames(programIds, allianceId) {
  if (!programIds.length) return {};

  const resultMap = {};
  const missingIds = [];

  for (const pid of programIds) {
    const cacheKey = `${allianceId}:${pid}`;
    if (programNamesCache.has(cacheKey)) {
      resultMap[pid] = programNamesCache.get(cacheKey);
    } else {
      missingIds.push(pid);
    }
  }

  if (missingIds.length === 0) {
    return resultMap;
  }

  try {
    const { data } = await supabase
      .from('programas')
      .select('mongo_id, name')
      .eq('alliance_id', allianceId)
      .in('mongo_id', missingIds);

    if (data) {
      for (const p of data) {
        const cacheKey = `${allianceId}:${p.mongo_id}`;
        programNamesCache.set(cacheKey, p.name);
        resultMap[p.mongo_id] = p.name;
      }
    }
    return resultMap;
  } catch (err) {
    console.error('Error resolviendo nombres de programas:', err);
    return resultMap;
  }
}

/**
 * Función principal: Hidrata el texto del usuario detectando estudiantes
 * y construyendo perfiles ricos para cada uno.
 * 
 * @param {string} text - Mensaje del usuario en lenguaje natural
 * @param {string} allianceKey - Clave de alianza ('na' o 'kuepa')
 * @param {function} onStateChange - Callback para actualizar estado visual (opcional)
 * @returns {Promise<{ students: HydratedStudent[], objectIds: string[], enrichedContext: string }>}
 * 
 * @typedef {Object} HydratedStudent
 * @property {string} inc - INC original
 * @property {string} objectId - ObjectID largo del estudiante
 * @property {string} name - Nombre completo
 * @property {string} email - Email
 * @property {Array} programs - Programas con id y nombre resuelto
 * @property {number} programCount - Cantidad de programas
 * @property {Object|null} autoProgram - Programa auto-resuelto si tiene exactamente 1
 * @property {Object} rawUser - Objeto de usuario completo normalizado
 */
export async function hydrateStudents(text, allianceKey, onStateChange, options = {}) {
  const allianceId = ALLIANCE_IDS[allianceKey];
  const detectedINCs = extractINCs(text);
  const detectedObjectIDs = extractObjectIDs(text);
  
  if (detectedINCs.length === 0 && detectedObjectIDs.length === 0) {
    return {
      students: [],
      objectIds: detectedObjectIDs,
      enrichedContext: ''
    };
  }
  
  if (onStateChange) onStateChange('resolving_students');
  
  const hydratedStudents = [];
  const allProgramIds = [];
  
  // 1. Batch lookup para INCs (aprovechando cache si se proporciona)
  const incNumbers = [...new Set(detectedINCs.map(n => parseInt(n, 10)).filter(n => !isNaN(n)))];
  let usersByInc = [];
  const uncachedIncs = [];

  for (const incNum of incNumbers) {
    const cached = options?.cache?.get(String(incNum));
    if (cached) {
      usersByInc.push(cached);
    } else {
      uncachedIncs.push(incNum);
    }
  }

  if (uncachedIncs.length > 0) {
    try {
      const fetched = await findUsersByIncList(uncachedIncs, allianceId);
      usersByInc.push(...fetched);
    } catch (err) {
      console.warn('Error hidratando lista de INCs:', err.message);
    }
  }

  // 2. Batch lookup para ObjectIDs que no hayan sido resueltos aún por INC
  const resolvedOids = new Set(usersByInc.map(u => u._id?.$oid).filter(Boolean));
  const remainingOids = detectedObjectIDs.filter(oid => !resolvedOids.has(oid));
  let usersByOid = [];
  const uncachedOids = [];

  for (const oid of remainingOids) {
    const cached = options?.cache?.get(oid);
    if (cached) {
      usersByOid.push(cached);
    } else {
      uncachedOids.push(oid);
    }
  }

  if (uncachedOids.length > 0) {
    try {
      const fetched = await findUsersByMongoIds(uncachedOids, allianceId);
      usersByOid.push(...fetched);
    } catch (err) {
      console.warn('Error hidratando ObjectIDs:', err.message);
    }
  }

  const allFoundUsers = [...usersByInc, ...usersByOid];

  // Batch lookup de grupos activos SOLO si la acción involucra retiros, traslados o consulta de grupos
  const shouldFetchGroups = options?.forceGroupLookup ?? isGroupLookupNeeded(text);
  const studentOids = allFoundUsers.map(u => u._id?.$oid).filter(Boolean);
  const groupsByStudent = new Map();
  if (shouldFetchGroups && studentOids.length > 0) {
    try {
      await Promise.all(studentOids.map(async (sId) => {
        const { data: userStructures } = await supabase
          .from('structures')
          .select('mongo_id, name, parent:parent_id(name, level:pensum_level_id(name))')
          .contains('users', [sId]);
        if (userStructures && userStructures.length > 0) {
          groupsByStudent.set(sId, userStructures);
        }
      }));
    } catch (err) {
      console.warn('Error hidratando grupos de estudiantes:', err.message);
    }
  }

  for (const user of allFoundUsers) {
    if (user && user._id && user._id.$oid) {
      const studentPrograms = (user.programs || []).map(p => {
        const pid = p.structure?.$oid || p.structure;
        if (pid && !p.name) allProgramIds.push(pid);
        return { id: pid, name: p.name || undefined };
      }).filter(p => p.id);

      hydratedStudents.push({
        inc: user.incremental_user_code ? String(user.incremental_user_code) : '',
        objectId: user._id.$oid,
        name: user.profile?.full_name || 'Sin nombre',
        email: user.profile?.email || user.email || '',
        phone: user.profile?.phone || user.phone || '',
        programs: studentPrograms,
        programCount: studentPrograms.length,
        autoProgram: studentPrograms.length === 1 ? studentPrograms[0] : null,
        groups: shouldFetchGroups ? (groupsByStudent.get(user._id.$oid) || []) : undefined,
        rawUser: user
      });
    }
  }
  
  // Resolver nombres de programas en batch
  if (allProgramIds.length > 0) {
    const programNames = await resolveProgramNames([...new Set(allProgramIds)], allianceId);
    
    // Enriquecer los programas con sus nombres
    for (const student of hydratedStudents) {
      for (const prog of student.programs) {
        prog.name = prog.name || programNames[prog.id] || prog.id;
      }
      if (student.autoProgram) {
        student.autoProgram.name = student.autoProgram.name || programNames[student.autoProgram.id] || student.autoProgram.id;
      }
    }
  }
  
  // Construir el bloque de contexto enriquecido para el LLM
  const enrichedContext = buildContextBlock(hydratedStudents, detectedObjectIDs);
  
  return {
    students: hydratedStudents,
    objectIds: detectedObjectIDs,
    enrichedContext
  };
}

/**
 * Construye el bloque de texto [CONTEXTO DEL SISTEMA] que se inyectará
 * al mensaje antes de enviarlo al LLM.
 */
export function buildContextBlock(students, objectIds = []) {
  if (!students || !Array.isArray(students) || students.length === 0) return '';
  
  let context = '\n[CONTEXTO DEL SISTEMA - ESTUDIANTES DETECTADOS]:';
  
  for (const s of students) {
    context += `\n- INC ${s.inc} → ObjectID: "${s.objectId}"`;
    context += `\n  Nombre: "${s.name}"`;
    if (s.email) {
      context += `\n  Email: "${s.email}"`;
    }
    if (s.phone) {
      context += `\n  Teléfono: "${s.phone}"`;
    }
    
    if (s.programCount === 0) {
      context += `\n  Programas: Ninguno registrado.`;
    } else if (s.programCount === 1) {
      context += `\n  Programa (1): "${s.autoProgram?.name || 'Programa'}" (ID: ${s.autoProgram?.id || ''})`;
      context += `\n  → Tiene 1 solo programa. USA ESTE DIRECTAMENTE como program_id sin preguntar.`;
    } else {
      context += `\n  Programas (${s.programCount}):`;
      for (const p of (s.programs || [])) {
        context += `\n    • "${p.name}" (ID: ${p.id})`;
      }
      context += `\n  → Tiene múltiples programas. Si la acción requiere program_id, verifica si el usuario ya mencionó cuál quiere (ej: por nombre o palabra clave), y USA su ID directamente. Si no lo especificó, PREGUNTA al usuario cuál necesita listando los nombres con saltos de línea (\\n) como una lista vertical. Si la acción NO requiere program_id (ej. enroll_user, remove_user, fix_deliverable), ignora los programas.`;
    }

    if (s.groups && s.groups.length > 0) {
      context += `\n  Grupos inscritos (${s.groups.length}):`;
      for (const g of s.groups) {
        const subjectName = g.parent?.name || '';
        const levelName = g.parent?.level?.name || (subjectName ? 'N/A' : 'N/A');
        const gId = g.mongo_id || g._id?.$oid || g._id;
        const subjectInfo = subjectName ? `, Materia: ${subjectName}` : '';
        context += `\n    • "${g.name}" (ID: ${gId}${subjectInfo}, Nivel: ${levelName})`;
      }
    } else if (s.groups && s.groups.length === 0) {
      context += `\n  Grupos inscritos: Ninguno registrado.`;
    }
  }
  
  if (Array.isArray(objectIds) && objectIds.length > 0) {
    context += `\n\nObjectIDs detectados en el mensaje: ${objectIds.join(', ')}`;
    context += `\n(Pueden ser group_id, program_id, u otro ID según el contexto del mensaje.)`;
    if (objectIds.length === 1) {
      context += `\nIMPORTANTE: Si la solicitud es de inscripción masiva (enroll_user) en este grupo, usa ESTRICTAMENTE "${objectIds[0]}" como group_id para TODOS los estudiantes. NUNCA inventes ni alternes con otros IDs de grupo.`;
    }
  }
  
  context += `\n\nUSA ESTOS DATOS DIRECTAMENTE EN TUS ACCIONES. No preguntes por student_id ni program_id si ya están aquí.`;
  context += `\nSi el usuario solicita retirar de materias/grupos o realizar traslados, USA DIRECTAMENTE los IDs de los grupos inscritos listados arriba para emitir las acciones "remove_user" de cada estudiante SIN hacer QUERY adicional a la base de datos. Si un estudiante no tiene grupos inscritos, no emitas acciones de retiro para él pero procesa a los que sí tengan.`;
  
  return context;
}
