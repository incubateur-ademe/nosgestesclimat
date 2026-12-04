// Oracle de dégradation gracieuse : retirer une à une chaque question sans valeur
// par défaut, en partant d'une situation complète, et vérifier que le bilan reste
// calculable.
//
// C'est le contrat d'un simulateur progressif : tant qu'il manque une réponse, le
// modèle doit produire une estimation par défaut, pas un bilan indéfini. Une
// question dont l'absence casse le bilan signale soit une applicabilité
// indéterminée (une condition `applicable si` qui dépend elle-même d'une question
// non répondue), soit une valeur par défaut manquante.
//
// Cet oracle est déterministe : pas de graine, pas de tirage, il produit toujours
// la même liste pour un modèle et une situation de départ donnés.

export function checkDegradation(engine, questions, situation) {
  const violations = []

  for (const question of questions) {
    if (!question.sansDéfaut) continue
    if (!(question.dottedName in situation)) continue

    const partielle = { ...situation }
    delete partielle[question.dottedName]
    engine.setSituation(partielle)

    let bilan
    try {
      bilan = engine.evaluate('bilan').nodeValue
    } catch (error) {
      violations.push({
        oracle: 'dégradation gracieuse',
        rule: question.dottedName,
        message: `erreur d'évaluation quand cette question n'est pas répondue`
      })
      continue
    }

    if (bilan === undefined) {
      violations.push({
        oracle: 'dégradation gracieuse',
        rule: question.dottedName,
        message: `bilan indéfini quand cette question n'est pas répondue`
      })
    }
  }

  return violations
}
