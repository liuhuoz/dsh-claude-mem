/**
 * claude-mem's "My Rules" file, as the session-start block reads it.
 *
 * claude-mem keeps the rules the user approved in `MY-RULES.md` beside its
 * other data and lets Claude Code see them through an `@` import in
 * `CLAUDE.md`. DSH does not interpret `@` imports, so the file is read here
 * and its text rides the memory message a session starts with.
 *
 * The file is a generated artifact: claude-mem rewrites it whenever a rule is
 * approved or edited. Reading it — rather than re-rendering the rules — keeps
 * both harnesses on exactly the same words.
 * @module dsh-claude-mem/rules
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** File claude-mem regenerates from the rules the user approved. */
export const MY_RULES_FILE = 'MY-RULES.md'

/** Cap on how much of the file one injection carries, in characters. */
export const MY_RULES_MAX_CHARS = 8_000

/**
 * Directory claude-mem keeps its data in, honouring the override it reads too.
 * @param env - process environment, injectable for tests.
 * @returns the absolute data directory.
 */
export function myRulesDirectory(env: Record<string, string | undefined> = process.env): string {
  const configured = env.CLAUDE_MEM_DATA_DIR?.trim()
  return configured !== undefined && configured.length > 0 ? configured : join(homedir(), '.claude-mem')
}

/**
 * Absolute path of the rules file.
 * @param env - process environment, injectable for tests.
 * @returns the path the plugin reads.
 */
export function myRulesPath(env: Record<string, string | undefined> = process.env): string {
  return join(myRulesDirectory(env), MY_RULES_FILE)
}

/**
 * The file's text as one injected block, or undefined when there is nothing to
 * inject.
 *
 * `@` import lines are dropped: the rendered file ends with
 * `@<RULES-AND-TOOLS.md>`, which Claude Code expands and DSH cannot, so
 * keeping it would hand the model a path nothing is going to open. Text past
 * `MY_RULES_MAX_CHARS` is cut with an explicit marker rather than silently.
 * @param text - the raw file content.
 * @returns the block to inject, or undefined when the file holds no rules.
 */
export function sanitizeMyRules(text: string): string | undefined {
  const kept = text
    .split(/\r\n?|\n/)
    .filter(line => !line.trimStart().startsWith('@'))
    .join('\n')
    .trim()
  if (kept.length === 0) return undefined
  if (kept.length <= MY_RULES_MAX_CHARS) return kept
  return `${kept.slice(0, MY_RULES_MAX_CHARS)}\n\n… (rules truncated)`
}

/**
 * Read the rules file, best effort: a missing or unreadable file means "no
 * rules", never an error that could block the session's first turn.
 * @param path - absolute path to read.
 * @returns the sanitized block, or undefined.
 */
export function readMyRules(path: string = myRulesPath()): string | undefined {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
  return sanitizeMyRules(text)
}
