import { readFile } from 'fs/promises'

import {
  availableLanguages,
  defaultLang
} from '@incubateur-ademe/nosgestesclimat-scripts/utils'
import c from 'ansi-colors'
import { disabledLogger } from '@publicodes/tools'
import Engine from 'publicodes'
import yargs from 'yargs'

import { getLocalRules } from './commons.mjs'
import { createGenerator, createRandom } from './fuzz/generator.mjs'
import { checkComparisons, createChecker } from './fuzz/oracles.mjs'
import { buildScope, listQuestions } from './fuzz/scope.mjs'
import { shrink } from './fuzz/shrink.mjs'

/**
 * Fuzz testing du modèle : génère des situations aléatoires sur les questions du
 * périmètre (`bilan` et actions, hors `ui`), les évalue, et vérifie des invariants
 * que les personas ne couvrent pas.
 *
 * Les personas testent des trajectoires réalistes ; ce test cherche les
 * combinaisons qu'aucun persona n'atteint (saisies à 0, bornes, modes de chauffage
 * et de climatisation qui ne vont pas ensemble).
 *
 * Usage : node tests/testFuzz.mjs [--count 100] [--seed 1] [--deep] [--markdown]
 */

const args = yargs(process.argv.slice(2))
  .version(false)
  .usage('Fuzz testing du modèle\n\nUsage: $0 [options]')
  .option('country', {
    alias: 'c',
    describe: 'Target country code',
    type: 'string',
    default: 'FR'
  })
  .option('language', {
    alias: 'l',
    describe: 'Target language code',
    type: 'string',
    default: defaultLang,
    choices: availableLanguages
  })
  .option('metric', {
    alias: 'i',
    type: 'string',
    description: 'Métrique évaluée',
    default: 'carbone',
    choices: ['carbone', 'eau']
  })
  .option('count', {
    type: 'number',
    description: 'Nombre de situations générées',
    default: 100
  })
  .option('seed', {
    type: 'number',
    description: 'Graine du générateur aléatoire',
    default: 1
  })
  .option('density', {
    type: 'number',
    description: 'Probabilité de répondre à une question non obligatoire',
    default: 0.5
  })
  .option('model', {
    type: 'string',
    description: 'Modèle compilé à tester (par défaut celui de public/)'
  })
  .option('deep', {
    type: 'boolean',
    description: 'Évalue toutes les règles du périmètre (lent)',
    default: false
  })
  .option('shrink', {
    type: 'boolean',
    description: 'Réduit les situations en échec avant de les reporter',
    default: true
  })
  .option('markdown', {
    alias: 'm',
    type: 'boolean',
    description: 'Prints the result in a Markdown table format.'
  })
  .help('h')
  .alias('h', 'help').argv

const {
  country,
  language,
  markdown,
  metric,
  count,
  seed,
  density,
  model,
  deep,
  shrink: shouldShrink
} = args

const rules = model
  ? JSON.parse(await readFile(model, 'utf8'))
  : await getLocalRules(country, language)

const engine = new Engine(rules, {
  logger: disabledLogger,
  strict: { situation: false }
})

const scope = buildScope(engine)
const questions = listQuestions(engine, scope)
const mandatory = questions.filter((question) => question.mandatory)
const actionRules = [...scope].filter((dottedName) =>
  dottedName.startsWith('actions .')
)

// Par défaut on évalue le bilan, ses postes, la page de fin et les actions : c'est
// là que les erreurs se propagent. `--deep` descend dans toutes les règles du
// périmètre (~1300), à réserver au nightly.
const evaluatedRules = deep ? [...scope] : ['page de fin', ...actionRules]
const check = createChecker(engine, evaluatedRules)
const generate = createGenerator(questions, metric)

const causeOf = (error) =>
  (error.message ?? String(error))
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-1)[0]

const safeCheck = (situation) => {
  try {
    return check(situation)
  } catch (error) {
    return [
      { oracle: 'erreur de situation', rule: '-', message: causeOf(error) }
    ]
  }
}

// --- oracle statique -------------------------------------------------------
const staticViolations = checkComparisons(engine, scope)

// --- situations ------------------------------------------------------------
const failures = []
const answered = new Set()
const start = Date.now()

for (let index = 0; index < count; index++) {
  const random = createRandom(seed + index)
  const situation = generate(random, density)

  for (const dottedName of Object.keys(situation)) {
    if (dottedName !== 'métrique') answered.add(dottedName)
  }

  const violations = safeCheck(situation)
  if (violations.length === 0) continue

  const reduced = shouldShrink
    ? shrink(situation, (candidate) => safeCheck(candidate).length > 0)
    : situation

  failures.push({ seed: seed + index, violations, situation: reduced })
}

const elapsed = Date.now() - start
const couverture = Math.round((answered.size / questions.length) * 100)

// une cause distincte = un oracle + une règle, pour ne pas répéter 30 fois le même bug
const causes = new Map()
for (const failure of failures) {
  for (const violation of failure.violations) {
    const key = `${violation.oracle} :: ${violation.rule}`
    if (!causes.has(key)) causes.set(key, { violation, failure })
  }
}

if (markdown) {
  console.log('### Fuzz testing\n')
  console.log(
    `| Situation | Périmètre | Violations | Couverture |\n|:---|:---|:---|:---|`
  )
  console.log(
    `| ${count} situations, graine ${seed} | ${scope.size} règles, ${questions.length} questions | ${failures.length} en échec | ${couverture} % |`
  )
  if (causes.size > 0) {
    console.log('\n| Oracle | Règle | Détail | Graine |')
    console.log('|:---|:---|:---|:---|')
    for (const { violation, failure } of causes.values()) {
      console.log(
        `| ${violation.oracle} | ${violation.rule} | ${violation.message ?? violation.value ?? ''} | ${failure.seed} |`
      )
    }
  }
} else {
  console.log(c.bold('Fuzz testing du modèle'))
  console.log(`Pays : ${country}, langue : ${language}, métrique : ${metric}`)
  console.log(
    `Périmètre : ${scope.size} règles, ${questions.length} questions (${mandatory.length} sans valeur par défaut), ${actionRules.length} actions`
  )
  console.log(`Situations : ${count}, graine : ${seed}, densité : ${density}\n`)

  if (staticViolations.length > 0) {
    console.log(
      `${c.red('✖')} ${staticViolations.length} comparaison(s) booléen / chaîne :`
    )
    for (const violation of staticViolations) {
      console.log(`  ${c.magenta(violation.rule)} : ${violation.message}`)
    }
    console.log()
  }

  if (failures.length > 0) {
    console.log(
      `${c.red('✖')} ${failures.length}/${count} situations en échec (${causes.size} causes distinctes)\n`
    )
    for (const { violation, failure } of causes.values()) {
      console.log(`  ${c.red(violation.oracle)} ${c.magenta(violation.rule)}`)
      if (violation.message) console.log(`    ${violation.message}`)
      if (violation.value !== undefined)
        console.log(`    valeur : ${violation.value}`)
      console.log(`    graine : ${failure.seed}`)
      console.log(`    situation : ${JSON.stringify(failure.situation)}\n`)
    }
  } else {
    console.log(
      `${c.green('✓')} ${count} situations, aucune violation (${elapsed} ms, ${(elapsed / count).toFixed(0)} ms/situation)`
    )
  }

  console.log(
    `Couverture des questions : ${answered.size}/${questions.length} (${couverture} %)`
  )
}

if (failures.length + staticViolations.length > 0) {
  process.exit(1)
}
