// Générateur de situations : produit une réponse possible pour chaque question du
// périmètre, à partir de son type lu sur le moteur (possibilités, bornes, booléen).
//
// Le tirage est déterministe : une graine suffit à rejouer une situation.

// Générateur pseudo-aléatoire déterministe (mulberry32) : pas de dépendance, et
// la même graine donne la même suite de situations d'une exécution à l'autre.
export function createRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function createGenerator(questions) {
  return function generate(random, density = 0.5) {
    const situation = {}

    for (const question of questions) {
      // Le parent d'une mosaïque vaut `null` dans la situation : ce sont ses
      // enfants, questions à part entière, qui portent les réponses.
      if (question.mosaique) continue
      // Aucune question n'est forcée : l'utilisateur répond dans l'ordre qu'il
      // veut, et le modèle doit produire un bilan pour tout sous-ensemble de
      // réponses. Les situations partielles sont donc le cas nominal du test.
      if (random() > density) continue
      situation[question.dottedName] = drawValue(question, random)
    }

    return situation
  }
}

// Trois tirages : valeur quelconque dans le domaine, borne exacte (là où les
// erreurs de bornage et les divisions par zéro apparaissent), et valeur
// dégénérée à 0.
function drawValue(question, random) {
  if (question.possibilities?.length) {
    const index = Math.floor(random() * question.possibilities.length)
    return `'${question.possibilities[index]}'`
  }

  if (question.type === 'number') {
    // `plancher`/`plafond` peuvent être des références de règles (ex :
    // `plafond: 'logement . surface'`) et non des nombres : on ne les utilise
    // que si ce sont bien des valeurs numériques.
    const min = typeof question.plancher === 'number' ? question.plancher : 0
    const max =
      typeof question.plafond === 'number'
        ? question.plafond
        : min === 0
          ? 1000
          : min * 10
    const draw = random()
    if (draw < 0.15) return min
    if (draw < 0.25) return max
    if (min === 0 && draw < 0.35) return 0
    return Math.round((min + random() * (max - min)) * 100) / 100
  }

  return random() < 0.5 ? 'oui' : 'non'
}
