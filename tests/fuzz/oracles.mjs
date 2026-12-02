// Oracles : ce qui décide qu'une situation révèle un bug.
//
// Deux familles :
//  - dynamiques, exécutés sur chaque situation générée (le bilan doit être défini,
//    positif, égal à la somme de ses postes, sans erreur d'évaluation) ;
//  - statique, exécuté une fois sur le modèle (une règle booléenne ne peut pas être
//    comparée à la chaîne 'oui' : la condition serait toujours fausse).
import { walk } from './scope.mjs'

export const POSTES = [
  'alimentation',
  'transport',
  'logement',
  'divers',
  'services sociétaux'
]

// Les erreurs publicodes sont multi-lignes ; la dernière ligne porte la cause
// (par exemple « Division by zero »).
const causeOf = (error) =>
  (error.message ?? String(error))
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-1)[0]

export function createChecker(engine, evaluatedRules) {
  const rulesToEvaluate = new Set([
    'bilan',
    'page de fin',
    ...POSTES,
    ...evaluatedRules
  ])

  return function check(situation) {
    const violations = []
    const values = new Map()

    engine.setSituation(situation)

    for (const dottedName of rulesToEvaluate) {
      try {
        const { nodeValue } = engine.evaluate(dottedName)
        values.set(dottedName, nodeValue)
        if (typeof nodeValue === 'number' && !Number.isFinite(nodeValue)) {
          violations.push({
            oracle: 'valeur non finie',
            rule: dottedName,
            value: nodeValue
          })
        }
      } catch (error) {
        // `error.info.dottedName` porte la règle où l'erreur naît : c'est elle
        // qui intéresse le développeur, pas la règle qu'on évaluait.
        violations.push({
          oracle: 'erreur d’évaluation',
          rule: error.info?.dottedName ?? dottedName,
          message: causeOf(error)
        })
      }
    }

    violations.push(...checkBilan(values))
    return violations
  }
}

// `bilan` est ce que l'utilisateur voit : un bilan indéfini est un échec, même
// sans exception (publicodes renvoie `undefined` sans rien signaler).
function checkBilan(values) {
  const violations = []
  const bilan = values.get('bilan')

  if (typeof bilan !== 'number' || !Number.isFinite(bilan)) {
    violations.push({ oracle: 'bilan non défini', rule: 'bilan', value: bilan })
  } else if (bilan < 0) {
    violations.push({ oracle: 'bilan négatif', rule: 'bilan', value: bilan })
  }

  const postes = POSTES.map((poste) => [poste, values.get(poste)])
  for (const [poste, value] of postes) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      violations.push({ oracle: 'poste non défini', rule: poste, value })
    }
  }

  const tousDéfinis = postes.every(([, value]) => typeof value === 'number')
  if (tousDéfinis && typeof bilan === 'number') {
    const somme = postes.reduce((total, [, value]) => total + value, 0)
    if (Math.abs(somme - bilan) > 0.01) {
      violations.push({
        oracle: 'bilan ≠ somme des postes',
        rule: 'bilan',
        value: `${bilan} ≠ ${somme}`
      })
    }
  }

  return violations
}

// Une règle booléenne comparée à la chaîne `'oui'` (ou `'non'`) ne matche jamais.
// Seul le type résolu par publicodes permet de distinguer ce cas légitime :
// `présent = 'oui et utilisation'` sur une question à choix reste valide.
export function checkComparisons(engine, rules) {
  const parsedRules = engine.getParsedRules()
  const types = engine.context.nodesTypes
  const violations = []

  const typeOfNode = (node) => {
    if (!node) return undefined
    const type = types.get(node)?.type
    if (type) return type
    if (node.type) return node.type
    if (node.nodeKind === 'reference' && parsedRules[node.dottedName]) {
      return types.get(parsedRules[node.dottedName])?.type
    }
    return undefined
  }

  for (const dottedName of rules) {
    walk(parsedRules[dottedName].explanation, (node) => {
      if (node.nodeKind !== 'operation') return
      if (node.operationKind !== '=' && node.operationKind !== '≠') return

      const [left, right] = node.explanation ?? []
      for (const [value, compared] of [
        [left, right],
        [right, left]
      ]) {
        if (compared?.type !== 'string') continue
        if (!['oui', 'non'].includes(compared.nodeValue)) continue
        if (typeOfNode(value) !== 'boolean') continue

        violations.push({
          oracle: 'comparaison booléen / chaîne',
          rule: dottedName,
          message: `${value.dottedName ?? '?'} ${node.operator} "${compared.nodeValue}" : règle booléenne, condition toujours fausse`
        })
      }
    })
  }

  return violations
}
