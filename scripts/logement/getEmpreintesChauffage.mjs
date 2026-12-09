import fs from 'fs'
import path from 'path'
import Engine, { formatValue } from 'publicodes'

const rules = JSON.parse(
  fs.readFileSync(path.resolve('./nosgestesclimat.model.json'), 'utf-8')
)

const engine = new Engine(rules, {
  warn: {
    cyclicReferences: false
  }
})

// Situation de base : chauffage individuel, consommations estimées par le modèle.
// Seule la source d'énergie du chauffage principal varie, avec son système pour le bois.
const situationDeBase = {
  'logement . chauffage . mode': "'individuel'"
}

// Empreinte par m2 du chauffage de l'air : on reprend la décomposition de
// "actions . logement . calcul . empreinte chauffage air", c'est-à-dire l'empreinte
// de la source pondérée par la part de l'énergie consommée pour chauffer l'air.
const partChauffageAir = (source) =>
  `parc français . CEREN . chauffage . part chauffage air ${source} / logement . surface`

const empreinteBois = (type, fe) =>
  `logement . chauffage . bois . type . ${type} . consommation * parc français . CEREN . chauffage . part chauffage air bois * logement . chauffage . bois . ${fe} / logement . surface`

const situationBois = (système) => ({
  'logement . chauffage . principal': "'bois'",
  [`logement . chauffage . bois . système . ${système} . présent`]: 'oui'
})

const lignes = [
  {
    nom: 'électricité',
    situation: { 'logement . chauffage . principal': "'électricité'" },
    présence: 'logement . chauffage . électricité . est présent chauffage',
    empreinteParM2:
      'parc français . CEREN . chauffage . consommation électricité chauffage air hors PAC par m2 * logement . électricité . empreinte au kWh équivalente'
  },
  {
    nom: 'PAC air air',
    situation: { 'logement . chauffage . principal': "'PAC air air'" },
    présence: 'logement . chauffage . PAC . est présent chauffage',
    empreinteParM2:
      'parc français . CEREN . chauffage . consommation électricité chauffage air PAC par m2 * logement . électricité . empreinte au kWh équivalente'
  },
  {
    nom: 'PAC air eau',
    situation: { 'logement . chauffage . principal': "'PAC air eau'" },
    présence: 'logement . chauffage . PAC . est présent chauffage',
    empreinteParM2:
      'parc français . CEREN . chauffage . consommation électricité chauffage air PAC par m2 * logement . électricité . empreinte au kWh équivalente'
  },
  {
    nom: 'gaz',
    situation: { 'logement . chauffage . principal': "'gaz'" },
    présence: 'logement . chauffage . gaz . est présent chauffage',
    empreinteParM2: `logement . chauffage . empreinte gaz * ${partChauffageAir('gaz')}`
  },
  {
    nom: 'fioul',
    situation: { 'logement . chauffage . principal': "'fioul'" },
    présence: 'logement . chauffage . fioul . est présent chauffage',
    empreinteParM2: `logement . chauffage . empreinte fioul * ${partChauffageAir('fioul')}`
  },
  {
    nom: 'bois bûches · poêle',
    situation: situationBois('poêle bûches'),
    présence: 'logement . chauffage . bois . est présent chauffage',
    empreinteParM2: empreinteBois('bûches', 'fe poêle bûches')
  },
  {
    nom: 'bois bûches · chaudière',
    situation: situationBois('chaudière bûches'),
    présence: 'logement . chauffage . bois . est présent chauffage',
    empreinteParM2: empreinteBois('bûches', 'fe chaudière bûches')
  },
  {
    nom: 'bois granulés · poêle',
    situation: situationBois('poêle granulés'),
    présence: 'logement . chauffage . bois . est présent chauffage',
    empreinteParM2: empreinteBois('granulés', 'fe poêle granulés')
  },
  {
    nom: 'bois granulés · chaudière',
    situation: situationBois('chaudière granulés'),
    présence: 'logement . chauffage . bois . est présent chauffage',
    empreinteParM2: empreinteBois('granulés', 'fe chaudière granulés')
  },
  {
    nom: 'réseau de chaleur',
    situation: { 'logement . chauffage . principal': "'réseau de chaleur'" },
    présence:
      'logement . chauffage . réseau de chaleur . est présent chauffage',
    empreinteParM2: `logement . chauffage . empreinte réseau de chaleur * ${partChauffageAir('réseau de chaleur')}`
  },
  {
    nom: 'citerne propane',
    // La citerne propane est calibrée sur les consommations de gaz de ville
    situation: { 'logement . chauffage . principal': "'citerne propane'" },
    présence: 'logement . chauffage . citerne propane . est présent chauffage',
    empreinteParM2: `logement . chauffage . empreinte citerne propane * ${partChauffageAir('gaz')}`
  }
]

console.log(
  `Empreinte par m2 du chauffage de l'air, en kgCO2e/m2 — chauffage individuel, surface par défaut : ${formatValue(engine.evaluate('logement . surface'))}\n`
)
console.log(`| Chauffage principal | Empreinte par m2 |`)
console.log(`|:-----|:------|`)

for (const { nom, situation, présence, empreinteParM2 } of lignes) {
  engine.setSituation({ ...situationDeBase, ...situation })
  const { nodeValue } = engine.evaluate(empreinteParM2)
  const valeur = engine.evaluate(présence).nodeValue ? nodeValue : undefined
  console.log(`| ${nom} | ${valeur == null ? 'non' : valeur.toFixed(3)} |`)
}

console.log(`
Notes :
- Situation de base : "logement . chauffage . mode" = individuel, surface du parc (91,5 m2), consommations estimées par le ressenti "moyen" (DPE D). Le script ignore volontairement les consommations saisies par l'utilisateur.
- Les pompes à chaleur air/air et air/eau partagent la même empreinte par m2 : elles sont toutes deux raccordées à l'électricité, et le modèle ne distingue que "électricité hors PAC" et "électricité PAC".
- Le bois est décliné par type de combustible et par système, car les facteurs d'émission diffèrent (poêle bûches 0,046, chaudière bûches 0,032, poêle granulés 0,032, chaudière granulés 0,027 kgCO2e/kWh). La cheminée à foyer ouvert n'apparaît pas : faute de facteur d'émission propre, le modèle lui applique celui du poêle à bûches.
- Les consommations de bois ne sont pas distinguées entre bûches et granulés par le CEREN : les deux types ont la même consommation en kWh/m2, donc l'écart entre les lignes bois ne vient que du facteur d'émission. La consommation de granulés est donc probablement surestimée.
- Les consommations de fioul, bois et propane sont calibrées sur le parc ; un léger écart avec "parc français . chauffage . empreinte … par m2" est attendu (facteurs d'émission différents).
`)
