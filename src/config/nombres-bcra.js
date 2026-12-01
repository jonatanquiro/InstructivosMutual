const fs = require("fs/promises");
const path = require("path");
const { CARPETA_BANCOS } = require("./motor");

// Razón social de un CUIT/CUIL según la Central de Deudores del BCRA (API
// pública). La usan la pantalla de conciliación (para ponerle nombre a los que
// no son socios) y el motor (para comparar el apellido del asiento con el
// titular de la transferencia).
//
// Se guarda en memoria y en un archivo junto a la caché de los PDF, así no se
// le vuelve a preguntar al BCRA por el mismo CUIT ni después de reiniciar.
// null = el BCRA no lo tiene registrado. Los errores de conexión no se guardan.
const ARCHIVO = path.join(CARPETA_BANCOS, "_cache", "nombres-bcra.json");
const TIMEOUT_MS = 8000;

let nombres = null; // Map cuit → denominación | null
let guardando = Promise.resolve();

async function cargar() {
  if (nombres) return nombres;
  try {
    nombres = new Map(Object.entries(JSON.parse(await fs.readFile(ARCHIVO, "utf8"))));
  } catch {
    nombres = new Map();
  }
  return nombres;
}

function guardar() {
  guardando = guardando
    .then(async () => {
      await fs.mkdir(path.dirname(ARCHIVO), { recursive: true });
      await fs.writeFile(ARCHIVO, JSON.stringify(Object.fromEntries(nombres)));
    })
    .catch((error) => console.error("No se pudo guardar la caché de nombres del BCRA:", error.message));
  return guardando;
}

async function consultar(ruta, cuit) {
  const respuesta = await fetch(`https://api.bcra.gob.ar/centraldedeudores/v1.0/${ruta}/${cuit}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (respuesta.status === 404) return null;
  if (!respuesta.ok) throw new Error(`BCRA respondió ${respuesta.status} en ${ruta}`);
  return (await respuesta.json()).results;
}

// Devuelve la denominación (o null). Lanza error si el BCRA no responde.
async function nombreBcra(cuit) {
  const cache = await cargar();
  if (cache.has(cuit)) return cache.get(cuit);
  // Si no tiene deudas este mes puede tenerlas en el historial (24 meses).
  const datos = (await consultar("Deudas", cuit)) || (await consultar("Deudas/Historicas", cuit));
  const denominacion = datos?.denominacion?.trim() || null;
  cache.set(cuit, denominacion);
  guardar();
  return denominacion;
}

// Busca de a pocos los CUIT que todavía no están en la caché (como mucho
// `maximo` por vez, para no demorar una lectura). Devuelve cuántos nombres
// nuevos encontró.
async function completarNombres(cuits, maximo = 300) {
  const cache = await cargar();
  const faltan = [...new Set(cuits)].filter((c) => !cache.has(c)).slice(0, maximo);
  let nuevos = 0;
  const trabajar = async () => {
    while (faltan.length) {
      const cuit = faltan.shift();
      try {
        if (await nombreBcra(cuit)) nuevos++;
      } catch (error) {
        console.error(`Nombre del BCRA para ${cuit}:`, error.message);
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, trabajar));
  return nuevos;
}

// Los nombres ya conocidos: { cuit: denominación } (sin los que el BCRA no tiene).
async function nombresConocidos() {
  const cache = await cargar();
  return Object.fromEntries([...cache].filter(([, n]) => n));
}

module.exports = { nombreBcra, completarNombres, nombresConocidos };
