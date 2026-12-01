// Blizzard identifica la raza de una mascota con un número (pet_breed_id).
// Los machos usan 3-12 y las hembras 13-22, pero cada par es el mismo tipo:
// el código de dos letras es el que usan Wowhead y los addons del juego.
const BREED_CODES = {
  3: 'B/B', 13: 'B/B',
  4: 'P/P', 14: 'P/P',
  5: 'S/S', 15: 'S/S',
  6: 'H/H', 16: 'H/H',
  7: 'H/P', 17: 'H/P',
  8: 'P/S', 18: 'P/S',
  9: 'H/S', 19: 'H/S',
  10: 'P/B', 20: 'P/B',
  11: 'S/B', 21: 'S/B',
  12: 'H/B', 22: 'H/B',
};

function breedCode(id) {
  return BREED_CODES[Number(id)] || null;
}

// Los pares macho/hembra (3-12 y 13-22) son la misma raza: solo cambia el sexo
// del modelo, no sus estadísticas. Se unifican para no partir una misma
// versión de la mascota en dos filas con el mismo código de dos letras.
function canonicalBreed(id) {
  const value = Number(id);
  if (!Number.isFinite(value) || value <= 0) return 0;
  // Las hembras son 13-22, no 11-22: 11 y 12 son machos S/B y H/B.
  // 1 y 2 no existen en el mapa de Blizzard; aparecieron en instantáneas
  // generadas con una conversión anterior y se reparan al volver a 11 y 12.
  if (value === 1 || value === 2) return value + 10;
  return value >= 13 && value <= 22 ? value - 10 : value;
}

// Las claves `pet:especie:nivel:raza:calidad` también deben usar la raza
// canónica, para que una fila procedente de una subasta macho encuentre el
// detalle agregado (que se guarda con la raza del par).
function canonicalPetKey(value) {
  const parts = String(value || '').split(':');
  if (parts[0] !== 'pet' || parts.length < 5) return value;
  const breed = canonicalBreed(parts[3]);
  if (String(breed) === String(parts[3])) return value;
  return ['pet', parts[1], parts[2], breed, ...parts.slice(4)].join(':');
}

export { breedCode, canonicalBreed, canonicalPetKey, BREED_CODES };
