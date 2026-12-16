const FLOOR_ML = {
  'Ground Floor': 'താഴത്തെ നില',
  'First Floor': 'ഒന്നാം നില',
  'Second Floor': 'രണ്ടാം നില',
  'Third Floor': 'മൂന്നാം നില',
  'Fourth Floor': 'നാലാം നില',
  'Fifth Floor': 'അഞ്ചാം നില',
  'Sixth Floor': 'ആറാം നില',
}

function floorInMalayalam(value) {
  return FLOOR_ML[value] || value
}

function openingInMalayalam(value) {
  if (value === 'From the kiosk') return 'കിയോസ്കിൽ നിന്ന്'
  if (value === 'From where you are') return 'നിങ്ങൾ നിൽക്കുന്ന സ്ഥലത്ത് നിന്ന്'
  if (value === 'Outside') return 'പുറത്ത്'
  if (value === 'Inside') return 'കെട്ടിടത്തിനുള്ളിൽ'
  if (value === 'After the bridge') return 'പാലം കടന്ന ശേഷം'
  const floor = value.match(/^On the (.+)$/)
  if (floor) return `${floorInMalayalam(floor[1])}യിൽ`
  return value
}

function connectorInMalayalam(value) {
  const connector = value.replace(/^the /i, '')
  const named = connector.match(/^(Staircase|Stairs|Lift)(?:\s+([A-Z0-9]+))?(?:\s*\((.+)\))?$/i)
  let translated = connector
  if (named) {
    const [, type, id, description = ''] = named
    const noun = /^lift$/i.test(type) ? 'ലിഫ്റ്റ്' : 'പടിക്കെട്ട്'
    const details = description.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean).map((item) => ({
      east: 'കിഴക്ക്', 'east side': 'കിഴക്കുഭാഗം', west: 'പടിഞ്ഞാറ്', 'west side': 'പടിഞ്ഞാറുഭാഗം',
      north: 'വടക്ക്', 'north side': 'വടക്കുഭാഗം', south: 'തെക്ക്', 'south side': 'തെക്കുഭാഗം',
      'library side': 'ലൈബ്രറിയുടെ വശം', corridor: 'ഇടനാഴി ഭാഗം', central: 'മധ്യഭാഗം',
      'main entrance side': 'പ്രധാന പ്രവേശന കവാടത്തിന്റെ വശം',
    }[item] || item))
    translated = `${noun}${id ? ` ${id}` : ''}${details.length ? ` (${details.join(', ')})` : ''}`
  } else {
    translated = translated.replace(/^main lift/i, 'പ്രധാന ലിഫ്റ്റ്')
      .replace(/\bcorridor\b/gi, 'ഇടനാഴി ഭാഗം')
  }
  return translated
}

export function routeInstructionMalayalam(text = '') {
  let match = text.match(/^On the (.+), leave the (stairs|lift) and follow the (path|line) for about ([\d,.]+) m$/)
  if (match) {
    const [, floor, connector, routeKind, distance] = match
    const exitConnector = connector === 'stairs' ? 'പടിക്കെട്ടിൽ നിന്ന് ഇറങ്ങി' : 'ലിഫ്റ്റിൽ നിന്ന് ഇറങ്ങി'
    const path = routeKind === 'path' ? 'വഴിയിലൂടെ' : 'പാതയിലൂടെ'
    return `${floorInMalayalam(floor)}യിൽ ${exitConnector} ${path} ഏകദേശം ${distance} മീറ്റർ നടക്കുക.`
  }

  match = text.match(/^(.*?), follow the (path|line) for about ([\d,.]+) m$/)
  if (match) {
    const [, opening, routeKind, distance] = match
    const path = routeKind === 'path' ? 'വഴിയിലൂടെ' : 'പാതയിലൂടെ'
    return `${openingInMalayalam(opening)} ${path} ഏകദേശം ${distance} മീറ്റർ നടക്കുക.`
  }

  match = text.match(/^(Turn around|Turn left|Turn right|Bear left|Bear right)(?: at (.+?))? and walk about ([\d,.]+) m$/)
  if (match) {
    const [, action, landmark, distance] = match
    const actions = {
      'Turn around': 'തിരിഞ്ഞ്',
      'Turn left': 'ഇടത്തോട്ട് തിരിഞ്ഞ്',
      'Turn right': 'വലത്തോട്ട് തിരിഞ്ഞ്',
      'Bear left': 'ഇടത്തേക്ക് ചെറുതായി തിരിഞ്ഞ്',
      'Bear right': 'വലത്തേക്ക് ചെറുതായി തിരിഞ്ഞ്',
    }
    return `${landmark ? `${landmark} സമീപത്ത് ` : ''}${actions[action]} ഏകദേശം ${distance} മീറ്റർ നടക്കുക.`
  }

  match = text.match(/^(.+) is (ahead of you|on your left|on your right)$/)
  if (match) {
    const [, place, side] = match
    const sides = { 'ahead of you': 'നിങ്ങളുടെ മുന്നിലാണ്', 'on your left': 'നിങ്ങളുടെ ഇടതുവശത്താണ്', 'on your right': 'നിങ്ങളുടെ വലതുവശത്താണ്' }
    return `${place} ${sides[side]}.`
  }

  match = text.match(/^Go out through the (.+)$/)
  if (match) return `${match[1]} വഴി പുറത്തേക്ക് പോകുക.`
  match = text.match(/^Go into the M\. George Block through the (.+)$/)
  if (match) return `${match[1]} വഴി M. George ബ്ലോക്കിലേക്ക് പ്രവേശിക്കുക.`

  match = text.match(/^Cross the bridge into Ramanujan Block; you arrive on its (.+)$/)
  if (match) return bridgeInstructionMl('Ramanujan ബ്ലോക്കിലേക്ക്', match[1])
  match = text.match(/^Cross the bridge back into the M\. George Block; you arrive on its (.+)$/)
  if (match) return bridgeInstructionMl('M. George ബ്ലോക്കിലേക്ക്', match[1])

  match = text.match(/^Take (.+) (up|down) to the (.+)$/)
  if (match) {
    const [, rawConnector, direction, floor] = match
    const connector = rawConnector.replace(/^the /, '')
    const isStairs = /stairs|staircase/i.test(connector)
    const name = connectorInMalayalam(connector)
    const via = isStairs ? `${name} വഴി` : `${name} ഉപയോഗിച്ച്`
    return `${via} ${direction === 'up' ? 'മുകളിലേക്ക് കയറി' : 'താഴേക്ക് ഇറങ്ങി'} ${floorInMalayalam(floor)}യിലേക്ക് പോകുക.`
  }

  match = text.match(/^(.+) is on this floor, (.+) away\. Follow the walking person\.$/)
  if (match) return `${match[1]} ഈ നിലയിലാണ്; ${match[2]} ദൂരമുണ്ട്. നടക്കുന്ന വ്യക്തിയെ പിന്തുടരുക.`

  match = text.match(/^Start at (.+) on (.+)\.$/)
  if (match) return `${floorInMalayalam(match[2])}യിൽ ${match[1]}ൽ നിന്ന് തുടങ്ങുക.`
  match = text.match(/^Destination: (.+)\. Confirm the room entrance and corridor route on the floor plan\.$/)
  if (match) return `ലക്ഷ്യസ്ഥലം: ${match[1]}. ഫ്ലോർ പ്ലാനിൽ മുറിയുടെ പ്രവേശനവും ഇടനാഴി വഴിയും ഉറപ്പാക്കുക.`
  match = text.match(/^Destination: (.+)\.$/)
  if (match) return `ലക്ഷ്യസ്ഥലം: ${match[1]}.`
  match = text.match(/^Preview approach toward (.+)\. This is a straight-line estimate and is not checked against doors or corridor walls\.$/)
  if (match) return `${match[1]}ലേക്കുള്ള ഏകദേശ നേരായ വഴി. വാതിലുകളോ ഇടനാഴി ചുവരുകളോ പരിശോധിച്ചിട്ടില്ല.`
  match = text.match(/^Candidate approach to the (.+) landing\. Door and corridor access are not verified\.$/)
  if (match) return `${match[1]} ലാൻഡിംഗിലേക്കുള്ള സാധ്യതയുള്ള വഴി. വാതിലും ഇടനാഴിയിലേക്കുള്ള പ്രവേശനവും സ്ഥിരീകരിച്ചിട്ടില്ല.`
  match = text.match(/^Candidate (lift ride|stair transition): (.+) to (.+)\. Confirm this connector serves both floors\.$/)
  if (match) return `${match[1] === 'lift ride' ? 'ലിഫ്റ്റ് യാത്ര' : 'പടിക്കെട്ട് വഴി'}: ${floorInMalayalam(match[2])} മുതൽ ${floorInMalayalam(match[3])} വരെ. ഈ വഴി രണ്ടു നിലകളെയും ബന്ധിപ്പിക്കുന്നുണ്ടെന്ന് ഉറപ്പാക്കുക.`
  match = text.match(/^Candidate approach from the connector to (.+)\. Confirm the exit, corridor and room doorway before using this route\.$/)
  if (match) return `${match[1]}ലേക്കുള്ള കണക്ടറിൽ നിന്നുള്ള സാധ്യതയുള്ള വഴി. ഈ വഴി ഉപയോഗിക്കുന്നതിന് മുമ്പ് പുറത്തേക്കുള്ള വഴി, ഇടനാഴി, മുറിയുടെ വാതിൽ എന്നിവ ഉറപ്പാക്കുക.`

  return text
}

function bridgeInstructionMl(destination, floor) {
  return `പാലം കടന്ന് ${destination} പോകുക; അവിടെ ${floorInMalayalam(floor)}യിലെത്തും.`
}
