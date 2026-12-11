import { test, expect } from './fixtures'
import { createGraph } from './helpers'
import { grammarFor, grammarForPath, highlightDiff, parseDiff } from '../src/highlight'

const colorOf = (toks: { content: string; color?: string }[] | undefined, word: string) =>
  toks?.find((t) => t.content.includes(word))?.color

test.describe('Highlighting: diffs', () => {
  test('grammars come from fence names and file extensions', () => {
    expect(grammarFor('ts')).toBe('typescript')
    expect(grammarFor('TSX')).toBe('tsx')
    expect(grammarFor('brainfuck')).toBeNull()
    expect(grammarForPath('src/a/b.test.ts')).toBe('typescript')
    expect(grammarForPath('Makefile')).toBeNull()
  })

  test('a fragment with no hunk header is still read as a diff', () => {
    const lines = parseDiff('-old()\n+new()\n same()\n')
    expect(lines.map((l) => l.kind)).toEqual(['del', 'add', 'ctx'])
    expect(lines.map((l) => l.text)).toEqual(['old()', 'new()', 'same()'])
  })

  test('each side is highlighted as its own program', async () => {
    // A string opened on the removed line must not swallow the added line under it.
    const lines = await highlightDiff([
      '@@ -1,1 +1,1 @@',
      '-const a = "unterminated',
      '+const b = 1',
    ].join('\n'), 'typescript')
    const keyword = colorOf(lines[2].tokens, 'const')
    const string = colorOf(lines[1].tokens, 'unterminated')
    expect(keyword).toBeTruthy()
    expect(keyword).not.toBe(string)
    expect(colorOf(lines[2].tokens, 'const')).toBe(colorOf(lines[1].tokens, 'const'))
    expect(lines[0].tokens).toBeUndefined() // the hunk header stays plain
  })
})

const YAML = `\
meta:
  title: "Code"
  start: [a]
nodes:
  a:
    title: Changed function
    short_title: A
    emoji: "📦"
    content: |
      \`\`\`diff src/a.ts
      @@ -1,1 +1,1 @@
      -export function f() { return 1 }
      +export function f() { return 2 }
      \`\`\`

      \`\`\`ts
      const x: number = 3
      \`\`\`

      \`\`\`text
      plain words
      \`\`\`
    parents: []`

test('code fences render highlighted, diffs keep their rows', async ({ page }) => {
  await createGraph(page, YAML)
  const diff = page.locator('pre.code-block--diff').first()
  await expect(diff.locator('.diff-line--del')).toHaveCount(1)
  await expect(diff.locator('.diff-line--add')).toHaveCount(1)
  // Rows stack, one per line, rather than flowing side by side.
  const [del, add] = [await diff.locator('.diff-line--del').boundingBox(), await diff.locator('.diff-line--add').boundingBox()]
  expect(add!.y).toBeGreaterThan(del!.y)
  // Highlighted once the grammar chunk lands: tokens carry their own colour.
  await expect(diff.locator('.diff-line--add span[style*="color"]').first()).toBeVisible()
  await expect(page.locator('pre.code-block:not(.code-block--diff) span[style*="color"]').first()).toBeVisible()
  // An unknown language is left as plain text.
  await expect(page.locator('pre.code-block code.language-text')).toHaveText('plain words')
})
