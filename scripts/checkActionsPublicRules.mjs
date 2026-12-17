/*
	Checks that the `public` attribute of the rules of the `actions` tree matches
	their nature: an action is public, the other rules are not.

	An action is a rule of the tree carrying a `meta . id`: the uuid is what the
	interfaces use to reference the action, so the rule takes part in the public
	decomposition and must be marked as `public: oui`.

	The other rules of the tree (helpers, sub-rules of an `avec`, ...) are
	implementation details of the model: marking them as public would expose them
	in the public decomposition next to the actions.

	The check runs on the rules parsed by the publicodes engine, not on the raw
	model: only the engine resolves the `avec` sub-rules and flattens the tree.

	Called from `rulesToJSON.mjs`, which owns the engine.
*/

import c from 'ansi-colors'

const rootActionDottedName = 'actions'

// The id used by the interfaces to reference an action.
const getActionId = (parsedRule) => parsedRule?.rawNode?.meta?.id

const isAction = (parsedRule) => typeof getActionId(parsedRule) === 'string'

const isPublic = (parsedRule) => parsedRule?.rawNode?.public === 'oui'

// Returns the `{ dottedName, action, public }` of the rules of the `actions`
// tree whose `public` attribute does not match their nature.
export function getActionPublicFlagErrors(parsedRules) {
  return Object.keys(parsedRules)
    .filter((dottedName) => dottedName.startsWith(`${rootActionDottedName} . `))
    .map((dottedName) => ({
      dottedName,
      action: isAction(parsedRules[dottedName]),
      public: isPublic(parsedRules[dottedName])
    }))
    .filter(({ action, public: publicRule }) => action !== publicRule)
}

// Logs the errors and exits the process if the check fails.
export function checkActionsPublicRules(
  parsedRules,
  { markdown = false } = {}
) {
  const errors = getActionPublicFlagErrors(parsedRules)

  if (errors.length > 0) {
    if (markdown) {
      console.log(
        `| Actions public flag | ❌ | <details><summary>${errors.length} rule(s) with a public flag not matching their nature:</summary><br /><br /><ul>${errors
          .map(
            ({ dottedName, action }) =>
              `<li><b>${dottedName}</b> ${action ? 'is an action (meta . id) but is not marked as <code>public: oui</code>' : 'is not an action (no meta . id) but is marked as <code>public: oui</code>'}</li>`
          )
          .join('')}</ul></details> |`
      )
    } else {
      console.error(
        `❌ ${c.red(errors.length)} rule(s) of the ${c.bold('actions')} tree have a ${c.bold('public')} attribute that does not match their nature:\n`
      )
      errors.forEach(({ dottedName, action }) => {
        console.error(
          action
            ? `  ${c.magenta(dottedName)} ${c.dim('is an action (')}${c.dim('meta . id')}${c.dim(') but is not marked as')} ${c.bold('public: oui')}`
            : `  ${c.magenta(dottedName)} ${c.dim('is not an action (no')} ${c.dim('meta . id')}${c.dim(') but is marked as')} ${c.bold('public: oui')}`
        )
      })
      console.error(
        `\n➡️ Add ${c.bold('public: oui')} to the actions above, or remove it from the other rules.`
      )
    }
    process.exit(1)
  }

  if (markdown) {
    console.log(`| Actions public flag | :heavy_check_mark: | Ø |`)
  } else {
    console.log(
      `✅ All the actions are marked as public and no other rule of the ${c.bold('actions')} tree is`
    )
  }
}
