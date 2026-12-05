import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MY_RULES_MAX_CHARS, myRulesPath, readMyRules, sanitizeMyRules } from '../src/rules.ts'

const roots: string[] = []

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-rules-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('sanitizeMyRules', () => {
  it('drops the @ import line the rendered file ends with', () => {
    const text = '# My Rules\n\n- When writing code: discuss first.\n\n@C:\\Users\\me\\.claude-mem\\RULES-AND-TOOLS.md\n'
    expect(sanitizeMyRules(text)).toBe('# My Rules\n\n- When writing code: discuss first.')
  })

  it('reports no rules for an empty file', () => {
    expect(sanitizeMyRules('   \n\n@~/.claude-mem/RULES-AND-TOOLS.md\n')).toBeUndefined()
  })

  it('cuts over-long content at the cap and says so', () => {
    const block = sanitizeMyRules('x'.repeat(MY_RULES_MAX_CHARS + 50))
    expect(block).toBeDefined()
    expect(block?.length).toBeGreaterThan(MY_RULES_MAX_CHARS)
    expect(block?.startsWith('x'.repeat(MY_RULES_MAX_CHARS))).toBe(true)
    expect(block).toContain('rules truncated')
  })
})

describe('readMyRules', () => {
  it('returns undefined when the file does not exist', () => {
    expect(readMyRules(join(temp(), 'MY-RULES.md'))).toBeUndefined()
  })

  it('reads the file and strips its import line', () => {
    const path = join(temp(), 'MY-RULES.md')
    writeFileSync(path, '# My Rules\n\n- Keep replies short.\n\n@~/.claude-mem/RULES-AND-TOOLS.md\n')
    expect(readMyRules(path)).toBe('# My Rules\n\n- Keep replies short.')
  })
})

describe('myRulesPath', () => {
  it('honours the data-directory override', () => {
    expect(myRulesPath({ CLAUDE_MEM_DATA_DIR: 'C:/data' })).toBe(join('C:/data', 'MY-RULES.md'))
  })

  it('falls back to the claude-mem home', () => {
    expect(myRulesPath({})).toContain('.claude-mem')
  })
})
