// Réduction d'une situation en échec : on retire les réponses une à une tant que
// l'échec persiste, pour ne garder que ce qui est nécessaire à le reproduire.
//
// Toute réponse est retirable : une situation partielle est un cas nominal du
// test, l'utilisateur répondant question par question.
//
// Le résultat est directement collable dans `engine.setSituation()` et se rejoue
// avec la graine reportée par le test.

export function shrink(situation, isViolating) {
  let current = { ...situation }
  let reduced = true

  while (reduced) {
    reduced = false
    for (const dottedName of Object.keys(current)) {
      // `métrique` n'est pas une réponse de l'utilisateur : le retirer ferait
      // basculer le test sur la métrique par défaut.
      if (dottedName === 'métrique') continue

      const candidate = { ...current }
      delete candidate[dottedName]
      if (!isViolating(candidate)) continue

      current = candidate
      reduced = true
    }
  }

  return current
}
