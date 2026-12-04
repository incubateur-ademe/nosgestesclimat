// Périmètre du fuzz testing : les règles atteignables depuis `bilan` et depuis les
// actions, à l'exclusion du namespace `ui` (règles d'affichage propres à l'app).
//
// La fermeture se fait sur les références du modèle parsé : une règle est dans le
// périmètre si elle est atteignable depuis une racine, indépendamment de son
// applicabilité.

const ROOTS = ['bilan', 'actions']
const EXCLUDED_PREFIXES = ['ui']

const isExcluded = (dottedName) =>
  EXCLUDED_PREFIXES.some(
    (prefix) => dottedName === prefix || dottedName.startsWith(`${prefix} .`)
  )

export function buildScope(engine) {
  const parsedRules = engine.getParsedRules()
  const actionRules = Object.keys(parsedRules).filter((name) =>
    name.startsWith('actions .')
  )
  const pending = [...ROOTS, ...actionRules]
  const rules = new Set()

  while (pending.length > 0) {
    const dottedName = pending.pop()
    if (!dottedName || rules.has(dottedName) || !parsedRules[dottedName])
      continue
    if (isExcluded(dottedName)) continue
    rules.add(dottedName)
    for (const reference of referencesOf(parsedRules[dottedName])) {
      pending.push(reference)
    }
  }

  return rules
}

function referencesOf(parsedRule) {
  const references = new Set()
  walk(parsedRule.explanation, (node) => {
    if (node.nodeKind === 'reference' && node.dottedName)
      references.add(node.dottedName)
  })
  return references
}

// Parcours commun de l'AST publicodes. Les enfants d'un nœud ne sont pas
// toujours sous `explanation` : les mécanismes les rangent aussi sous `alors`,
// `sinon`, `valeur`, `consequence`, `termes`… On parcourt donc toutes les
// propriétés objet, en sautant les métadonnées (`rawNode`, `parent`).
const IGNORED_KEYS = ['rawNode', 'parent', 'sourceMap']

export function walk(node, visit, seen = new Set()) {
  if (!node || typeof node !== 'object' || seen.has(node)) return
  seen.add(node)
  visit(node)
  for (const key of Object.keys(node)) {
    if (IGNORED_KEYS.includes(key)) continue
    const child = node[key]
    if (child && typeof child === 'object') walk(child, visit, seen)
  }
}

// Univers de tirage : les questions du périmètre, avec de quoi produire une
// valeur valide pour chacune. Les types sont lus sur le moteur et non dans
// `types/questions.d.ts`, qui n'est régénéré qu'au packaging.
export function listQuestions(engine, rules) {
  const parsedRules = engine.getParsedRules()
  const questions = []

  for (const dottedName of rules) {
    const rule = engine.getRule(dottedName)
    if (!rule || !rule.rawNode.question) continue

    const possibilities = engine.getPossibilitiesFor(dottedName)
    const mosaique = rule.rawNode.mosaique

    questions.push({
      dottedName,
      possibilities: possibilities?.map(({ nodeValue }) => nodeValue),
      type: engine.context.nodesTypes.get(parsedRules[dottedName])?.type,
      plancher: rule.rawNode.plancher,
      plafond: rule.rawNode.plafond,
      mosaique,
      // Une question sans valeur par défaut n'a pas de réponse par défaut :
      // c'est une information sur le modèle, pas une obligation pour
      // l'utilisateur, qui répond dans l'ordre qu'il veut (une situation vide
      // doit d'ailleurs produire un bilan).
      sansDéfaut: rule.rawNode['par défaut'] === undefined && !mosaique
    })
  }

  return questions.sort((a, b) => a.dottedName.localeCompare(b.dottedName))
}
