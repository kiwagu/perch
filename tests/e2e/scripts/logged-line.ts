/**
 * Whether the output of `mcproc --json logs <app>` holds a line the app logged as JSON with the
 * message `message`: each line of the output is one log entry, whose `text` is the line pm2 kept,
 * its time stamp first.
 */
export function loggedLine(output: string, message: string): boolean {
  return output.split('\n').some((line) => {
    const text = textOf(line)
    const json = text === undefined ? undefined : text.slice(text.indexOf('{'))

    return json !== undefined && messageOf(json) === message
  })
}

/** The `text` of one entry of mcproc's JSON logs, or `undefined` for a line that is not one. */
function textOf(line: string): string | undefined {
  const entry = parsed(line)

  return isRecord(entry) && typeof entry['text'] === 'string' ? entry['text'] : undefined
}

/** The `msg` of a JSON log line, or `undefined` for one that is not JSON or has none. */
function messageOf(json: string): string | undefined {
  const line = parsed(json)

  return isRecord(line) && typeof line['msg'] === 'string' ? line['msg'] : undefined
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
