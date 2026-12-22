import { readFile } from 'fs/promises'

import {
  availableLanguages,
  defaultLang
} from '@incubateur-ademe/nosgestesclimat-scripts/utils'
import c from 'ansi-colors'
import { disabledLogger } from '@publicodes/tools'
import Engine from 'publicodes'
import yargs from 'yargs'

import { getLocalPersonas, getLocalRules } from './commons.mjs'
import { checkDegradation } from './fuzz/degradation.mjs'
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
  .option('personas', {
    type: 'boolean',
    description:
      'Rejoue la dégradation gracieuse sur les situations des personas',
    default: true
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
  count,
  seed,
  density,
  model,
  deep,
  shrink: shouldShrink,
  personas: avecPersonas
} = args

// Indicateur de progression : met à jour la même ligne du terminal (stderr).
// Désactivé en mode markdown (sortie parsée) et hors TTY (CI, redirection).
function createProgress(total, label) {
  if (markdown || !process.stderr.isTTY) return () => {}
  let lastUpdate = 0
  return (current) => {
    const now = Date.now()
    // Throttle : max une mise à jour toutes les 100 ms pour éviter le flicker
    if (now - lastUpdate < 100 && current < total) return
    lastUpdate = now
    const pct = Math.round((current / total) * 100)
    const barWidth = 20
    const filled = Math.round((current / total) * barWidth)
    const bar = '█'.repeat(filled) + '░'.repeat(barWidth - filled)
    process.stderr.write(`\r${label} [${bar}] ${current}/${total} (${pct} %)`)
    if (current >= total) process.stderr.write('\n')
  }
}

const rules = model
  ? JSON.parse(await readFile(model, 'utf8'))
  : await getLocalRules(country, language)

const engine = new Engine(rules, {
  logger: disabledLogger,
  strict: { situation: false }
})

const scope = buildScope(engine)
const questions = listQuestions(engine, scope)
// Les parents de mosaïques ne sont pas répondables : leur valeur est calculée
// depuis leurs enfants. On les compte à part dans la couverture.
const répondables = questions.filter((question) => !question.mosaique)
const mosaiques = questions.length - répondables.length
const sansDéfaut = questions.filter((question) => question.sansDéfaut)
const actionRules = [...scope].filter((dottedName) =>
  dottedName.startsWith('actions .')
)

// Par défaut on évalue le bilan, ses postes, la page de fin et les actions : c'est
// là que les erreurs se propagent. `--deep` descend dans toutes les règles du
// périmètre (~1300), à réserver au nightly.
const evaluatedRules = deep ? [...scope] : ['page de fin', ...actionRules]
const check = createChecker(engine, evaluatedRules)
const generate = createGenerator(questions)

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

// --- oracle de dégradation gracieuse ---------------------------------------
// Le simulateur est progressif : l'utilisateur répond dans l'ordre qu'il veut, et
// le bilan doit rester calculable à chaque étape, y compris depuis une situation
// vide. On teste donc des situations partielles, de façon déterministe :
//  - une situation complète privée d'une seule de ses réponses ;
//  - chaque situation de persona, complétée par la même situation, puis privée
//    d'une seule réponse.
const complète = generate(createRandom(seed), 1)
const dégradations = new Map()

const knownViolations = JSON.parse(
  await readFile('./tests/fuzz/known-violations.json', 'utf8')
)
const violationKey = (violation) => `${violation.oracle} :: ${violation.rule}`
const isKnown = (violation) => violationKey(violation) in knownViolations

const addDegradations = (situation, contexte) => {
  for (const violation of checkDegradation(engine, sansDéfaut, situation)) {
    const key = violationKey(violation)
    if (!dégradations.has(key)) {
      dégradations.set(key, { violation, contextes: new Set() })
    }
    dégradations.get(key).contextes.add(contexte)
  }
}

addDegradations(complète, `graine ${seed}`)

// Un persona dont le bilan est déjà indéfini ne teste rien : le retrait d'une
// réponse ne fait que révéler l'indéfinition préexistante.
const personasIndéfinies = []
const probe = new Engine(rules, {
  logger: disabledLogger,
  strict: { situation: false }
})

if (avecPersonas) {
  const personas = await getLocalPersonas(country, language)
  const personaNames = Object.keys(personas)
  const progressPersonas = createProgress(
    personaNames.length,
    'Dégradation personas'
  )
  for (let i = 0; i < personaNames.length; i++) {
    const nom = personaNames[i]
    const situation = personas[nom].situation
    probe.setSituation(situation)
    const bilan = probe.evaluate('bilan')
    if (bilan.nodeValue === undefined) {
      personasIndéfinies.push({
        nom: nom.replace('personas . ', ''),
        manquantes: bilan.missingVariables
      })
      progressPersonas(i + 1)
      continue
    }
    addDegradations(situation, nom.replace('personas . ', ''))
    progressPersonas(i + 1)
  }
}

const dégradationViolations = [...dégradations.values()]

// --- situations ------------------------------------------------------------
const failures = []
const answered = new Set()
const start = Date.now()
const progressSituations = createProgress(count, 'Situations')

for (let index = 0; index < count; index++) {
  const random = createRandom(seed + index)
  const situation = generate(random, density)

  for (const dottedName of Object.keys(situation)) {
    answered.add(dottedName)
  }

  const violations = safeCheck(situation)
  if (violations.length === 0) {
    progressSituations(index + 1)
    continue
  }

  const reduced = shouldShrink
    ? shrink(situation, (candidate) => safeCheck(candidate).length > 0)
    : situation

  failures.push({ seed: seed + index, violations, situation: reduced })
  progressSituations(index + 1)
}

const elapsed = Date.now() - start
const couverture = Math.round((answered.size / répondables.length) * 100)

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
    `| ${count} situations, graine ${seed} | ${scope.size} règles, ${répondables.length} questions${mosaiques > 0 ? ` (+${mosaiques} mosaïques)` : ''} | ${failures.length} en échec | ${couverture} % |`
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
  console.log(`Pays : ${country}, langue : ${language}`)
  console.log(
    `Périmètre : ${scope.size} règles, ${répondables.length} questions (${sansDéfaut.length} sans valeur par défaut), ${actionRules.length} actions`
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

  if (dégradationViolations.length > 0) {
    const nouvelles = dégradationViolations.filter(
      ({ violation }) => !isKnown(violation)
    )
    console.log(
      `Dégradation gracieuse : ${dégradationViolations.length} réponse(s) dont l'absence rend le bilan indéfini, ${nouvelles.length} non documentée(s)`
    )
    for (const { violation, contextes } of dégradationViolations) {
      const où = [...contextes].slice(0, 3).join(', ')
      const connue = isKnown(violation)
      console.log(
        `  ${c.magenta(violation.rule)} ${connue ? c.dim('(connue)') : c.red('(nouvelle)')} ${c.dim(`— ${où}`)}`
      )
      if (connue) {
        const documentée = knownViolations[violationKey(violation)]
        if (documentée.note) console.log(`    ${c.dim(documentée.note)}`)
        if (documentée.situation)
          console.log(`    ${c.dim(JSON.stringify(documentée.situation))}`)
      }
    }
    console.log()
  }

  if (personasIndéfinies.length > 0) {
    console.log(
      `${c.yellow('!')} ${personasIndéfinies.length} persona(s) au bilan indéfini, exclus de la dégradation :`
    )
    for (const { nom, manquantes } of personasIndéfinies) {
      const variables = Object.keys(manquantes).slice(0, 4).join(', ')
      console.log(`  ${c.magenta(nom)} : ${c.dim(variables)}`)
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
      console.log(
        `    situation (${Object.keys(failure.situation).length} clés) : ${JSON.stringify(failure.situation)}\n`
      )
    }
  } else {
    console.log(
      `${c.green('✓')} ${count} situations, aucune violation (${elapsed} ms, ${(elapsed / count).toFixed(0)} ms/situation)`
    )
  }

  console.log(
    `Couverture des questions : ${answered.size}/${répondables.length} (${couverture} %)` +
      (mosaiques > 0
        ? ` — ${mosaiques} parents de mosaïques non répondables exclus`
        : '')
  )
}

const bloquantes = [
  ...staticViolations,
  ...dégradationViolations.map(({ violation }) => violation),
  ...failures.flatMap((failure) => failure.violations)
].filter((violation) => !isKnown(violation))

if (bloquantes.length > 0) {
  process.exit(1)
}
