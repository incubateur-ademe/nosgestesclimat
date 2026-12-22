import { describe, test, before } from 'node:test'
import assert from 'node:assert/strict'
import Engine from 'publicodes'
import { disabledLogger } from '@publicodes/tools'

import { getLocalRules } from '../commons.mjs'
import { buildScope, listQuestions } from './scope.mjs'
import { createChecker, checkComparisons, POSTES } from './oracles.mjs'
import { checkDegradation } from './degradation.mjs'
import { createGenerator, createRandom } from './generator.mjs'
import { shrink } from './shrink.mjs'

/**
 * Meta-tests du fuzz testing : on injecte un bug dans une copie du modèle
 * (en écrasant une règle) et on vérifie que l'oracle correspondant le détecte.
 * Sans ces tests, un oracle qui ne détecte plus rien (régression silencieuse)
 * passerait inaperçu.
 *
 * Usage : node --test tests/fuzz/fuzz.test.mjs
 */

let rules
before(async () => {
  rules = await getLocalRules('FR', 'fr')
})

// Clone profond du modèle + mutation pour injecter le bug
function buggyModel(mutate) {
  const clone = JSON.parse(JSON.stringify(rules))
  mutate(clone)
  return clone
}

function makeEngine(model) {
  return new Engine(model, {
    logger: disabledLogger,
    strict: { situation: false }
  })
}

// Évalue le bilan, les postes et la page de fin sur une situation donnée
function checkModel(model, situation = {}) {
  const engine = makeEngine(model)
  const check = createChecker(engine, [])
  return check(situation)
}

const hasViolation = (violations, oracle) =>
  violations.some((v) => v.oracle === oracle)

// --- Oracle dynamique ------------------------------------------------------

describe('oracle dynamique : modèle sain', () => {
  test('aucune violation sur une situation vide', () => {
    const violations = checkModel(rules, {})
    assert.strictEqual(violations.length, 0)
  })
})

describe('oracle dynamique : détection de bugs', () => {
  test('détecte un bilan négatif', () => {
    const model = buggyModel((m) => {
      m['bilan'].formule = '-5'
    })
    const violations = checkModel(model, {})
    assert.ok(hasViolation(violations, 'bilan négatif'))
  })

  test('détecte un bilan différent de la somme des postes', () => {
    const model = buggyModel((m) => {
      // On retire un poste de la somme : le bilan ne correspond plus
      m['bilan'].formule = {
        somme: ['logement', 'transport', 'alimentation', 'divers']
      }
    })
    const violations = checkModel(model, {})
    assert.ok(hasViolation(violations, 'bilan ≠ somme des postes'))
  })

  test('détecte un poste non défini', () => {
    const model = buggyModel((m) => {
      // Rend le poste transport non applicable : sa valeur devient null
      m['transport']['non applicable si'] = 'oui'
    })
    const violations = checkModel(model, {})
    assert.ok(hasViolation(violations, 'poste non défini'))
  })

  test('détecte une valeur non finie', () => {
    const model = buggyModel((m) => {
      m['divers'].formule = '1 / 0'
    })
    const violations = checkModel(model, {})
    assert.ok(
      hasViolation(violations, 'valeur non finie') ||
        hasViolation(violations, 'erreur d’évaluation') ||
        hasViolation(violations, 'poste non défini')
    )
  })
})

// --- Cas de bugs métier ----------------------------------------------------
// On injecte une condition d'applicabilité défaillante dans une copie du
// modèle, puis on vérifie que le fuzz la détecte. Les tests sont autonomnes :
// ils ne dépendent pas de l'état actuel du modèle.

// Injecte le bug : une condition `applicable si` qui dépend de règles non
// renseignées. `chauffage . gaz . est présent chauffage` dépend de
// `chauffage . principal` et `chauffage . collectif` : quand seule
// `chauffage . mode` est répondue, l'applicabilité est indéterminée → la
// règle, le poste logement et le bilan deviennent undefined.
function injectApplicabiliteDefaillante(m) {
  m['logement . électricité . consommation moyenne cuisson']['applicable si'] =
    'chauffage . gaz . est présent chauffage'
}

describe('cas de bugs métier', () => {
  // Test 1 : oracle isolé. On présente la situation déclencheuse directement
  // et on vérifie que l'oracle la détecte. Déterministe, utile pour debugger :
  // si ce test échoue, c'est l'oracle qui est cassé.
  test("oracle : détecte le bilan indéfini quand chauffage . mode = 'individuel'", () => {
    const model = buggyModel(injectApplicabiliteDefaillante)
    const situation = { 'logement . chauffage . mode': "'individuel'" }
    const violations = checkModel(model, situation)

    assert.ok(
      hasViolation(violations, 'bilan non défini') ||
        hasViolation(violations, 'poste non défini'),
      `Violations attendues mais aucune détectée. Violations: ${JSON.stringify(violations)}`
    )
  })

  // Test 2 : découvrabilité. On injecte le bug puis on laisse le générateur
  // produire des situations aléatoires. Au moins une doit déclencher une
  // violation : ça prouve que la chaîne complète (générateur → oracle)
  // découvre le bug sans situation codée en dur.
  test('découvrabilité : le générateur trouve une situation qui déclenche le bug', () => {
    const model = buggyModel(injectApplicabiliteDefaillante)
    const engine = makeEngine(model)
    const scope = buildScope(engine)
    const questions = listQuestions(engine, scope)
    const generate = createGenerator(questions)
    const check = createChecker(engine, [])

    const NB_SITUATIONS = 200
    let detected = false
    let firstFailure = null

    for (let i = 0; i < NB_SITUATIONS && !detected; i++) {
      const situation = generate(createRandom(i + 1), 0.5)
      const violations = check(situation)
      if (violations.length > 0) {
        detected = true
        firstFailure = { seed: i + 1, situation, violations }
      }
    }

    assert.ok(
      detected,
      `Aucune situation générée sur ${NB_SITUATIONS} tirages n'a déclenché de violation. ` +
        `Le fuzzer ne découvrirait pas ce bug tout seul.`
    )
  })

  // Test 3 : témoin. Sans l'injection, la situation déclencheuse ne doit
  // produire aucune violation sur le modèle de base. Si ce test échoue,
  // le bug existe déjà dans le modèle (ou vient d'ailleurs).
  test('témoin : le modèle de base ne produit pas de violation sur la situation déclencheuse', () => {
    const situation = { 'logement . chauffage . mode': "'individuel'" }
    const violations = checkModel(rules, situation)

    assert.strictEqual(
      violations.length,
      0,
      `Violations inattendues sur le modèle de base: ${JSON.stringify(violations)}`
    )
  })
})

// --- Oracle statique -------------------------------------------------------

describe('oracle statique : comparaison booléen / chaîne', () => {
  test('détecte une règle booléenne comparée à la chaîne "oui"', () => {
    const model = buggyModel((m) => {
      // Namespace parent requis par publicodes
      m['bug'] = { titre: 'Namespace de test' }
      // Règle booléenne (oui/non sont des littéraux booléens publicodes)
      m['bug . maRègleBooléenne'] = {
        question: 'Question test ?',
        'par défaut': 'oui'
      }
      // 'oui' entre guillemets simples = chaîne, pas booléen : toujours faux
      m['bug . comparaison'] = {
        formule: "bug . maRègleBooléenne = 'oui'"
      }
    })
    const engine = makeEngine(model)
    // On passe les règles directement : la règle buggée n'est pas atteignable
    // depuis `bilan`, donc absente du scope calculé par buildScope.
    const violations = checkComparisons(engine, [
      'bug . comparaison',
      'bug . maRègleBooléenne'
    ])
    assert.ok(
      violations.some((v) => v.oracle === 'comparaison booléen / chaîne')
    )
  })

  test('ne détecte rien sur le modèle sain', () => {
    const engine = makeEngine(rules)
    const scope = buildScope(engine)
    const violations = checkComparisons(engine, scope)
    assert.strictEqual(violations.length, 0)
  })
})

// --- Oracle de dégradation gracieuse ---------------------------------------

describe('oracle de dégradation gracieuse', () => {
  test("détecte une question sans défaut dont l'absence casse le bilan", () => {
    const model = buggyModel((m) => {
      // On retire la valeur par défaut de la question café...
      delete m['alimentation . boisson . chaude . café . nombre']['par défaut']
      // ...et on fait dépendre le bilan directement d'elle
      m['bilan'].formule = 'alimentation . boisson . chaude . café . nombre'
    })
    const engine = makeEngine(model)
    const scope = buildScope(engine)
    const questions = listQuestions(engine, scope)

    const café = questions.find(
      (q) => q.dottedName === 'alimentation . boisson . chaude . café . nombre'
    )
    assert.strictEqual(café?.sansDéfaut, true)

    // Situation complète : la question est répondue
    const situation = { 'alimentation . boisson . chaude . café . nombre': 2 }
    const violations = checkDegradation(engine, questions, situation)

    assert.ok(
      violations.some(
        (v) =>
          v.oracle === 'dégradation gracieuse' &&
          v.rule === 'alimentation . boisson . chaude . café . nombre'
      )
    )
  })

  test('ne détecte rien quand toutes les questions ont un défaut', () => {
    const engine = makeEngine(rules)
    const scope = buildScope(engine)
    const questions = listQuestions(engine, scope)
    const generate = createGenerator(questions)
    const situation = generate(createRandom(1), 1)

    const violations = checkDegradation(engine, questions, situation)
    assert.strictEqual(violations.length, 0)
  })
})

// --- Générateur ------------------------------------------------------------

describe('générateur de situations', () => {
  function setupGenerator() {
    const engine = makeEngine(rules)
    const scope = buildScope(engine)
    const questions = listQuestions(engine, scope)
    return { questions, generate: createGenerator(questions) }
  }

  test('est déterministe : même graine, même situation', () => {
    const { generate } = setupGenerator()
    const s1 = generate(createRandom(42), 0.5)
    const s2 = generate(createRandom(42), 0.5)
    assert.deepStrictEqual(s1, s2)
  })

  test('produit des situations différentes avec des graines différentes', () => {
    const { generate } = setupGenerator()
    const s1 = generate(createRandom(1), 0.5)
    const s2 = generate(createRandom(2), 0.5)
    assert.notDeepStrictEqual(s1, s2)
  })

  test('respecte les bornes plancher/plafond des questions numériques', () => {
    const { questions, generate } = setupGenerator()

    // 50 situations pour couvrit un maximum de questions
    for (let i = 0; i < 50; i++) {
      const situation = generate(createRandom(i), 1)
      for (const q of questions) {
        if (q.mosaique || !(q.dottedName in situation)) continue
        if (q.type !== 'number') continue
        const value = situation[q.dottedName]
        if (typeof value !== 'number' || !Number.isFinite(value)) continue
        // plancher/plafond peuvent être des références de règles (strings) :
        // on ne vérifie que les bornes numériques
        if (typeof q.plancher === 'number') {
          assert.ok(
            value >= q.plancher,
            `${q.dottedName}: ${value} < plancher ${q.plancher}`
          )
        }
        if (typeof q.plafond === 'number') {
          assert.ok(
            value <= q.plafond,
            `${q.dottedName}: ${value} > plafond ${q.plafond}`
          )
        }
      }
    }
  })

  test('ne génère jamais de parent de mosaïque', () => {
    const { questions, generate } = setupGenerator()
    const mosaiqueNames = new Set(
      questions.filter((q) => q.mosaique).map((q) => q.dottedName)
    )
    for (let i = 0; i < 20; i++) {
      const situation = generate(createRandom(i), 1)
      for (const key of Object.keys(situation)) {
        assert.ok(!mosaiqueNames.has(key), `${key} est un parent de mosaïque`)
      }
    }
  })
})

// --- Shrink ----------------------------------------------------------------

describe('shrink', () => {
  test('réduit une situation en échec au minimum reproductible', () => {
    // Situation avec 3 clés, seule la clé "bug" cause l'échec
    const situation = { a: 1, bug: 2, c: 3 }
    const isViolating = (s) => 'bug' in s

    const reduced = shrink(situation, isViolating)
    assert.deepStrictEqual(reduced, { bug: 2 })
  })

  test('ne réduit pas une situation qui ne viole rien', () => {
    const situation = { a: 1, b: 2 }
    const isViolating = () => false

    const reduced = shrink(situation, isViolating)
    assert.deepStrictEqual(reduced, situation)
  })

  test('préserve le résultat quand toutes les clés sont nécessaires', () => {
    const situation = { a: 1, b: 2 }
    const isViolating = (s) => 'a' in s && 'b' in s

    const reduced = shrink(situation, isViolating)
    assert.deepStrictEqual(reduced, { a: 1, b: 2 })
  })
})

// --- Scope -----------------------------------------------------------------

describe('scope', () => {
  test('exclut le namespace ui', () => {
    const engine = makeEngine(rules)
    const scope = buildScope(engine)
    for (const name of scope) {
      assert.ok(
        !name.startsWith('ui .'),
        `${name} ne devrait pas être dans le scope`
      )
      assert.notStrictEqual(name, 'ui')
    }
  })

  test('inclut le bilan et les actions', () => {
    const engine = makeEngine(rules)
    const scope = buildScope(engine)
    assert.ok(scope.has('bilan'))
    assert.ok([...scope].some((n) => n.startsWith('actions .')))
  })
})
