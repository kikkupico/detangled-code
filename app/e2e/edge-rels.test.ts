import { test, expect } from './fixtures'
import { parseGraph } from '../src/parseGraph'
import { createGraph } from './helpers'

// Typed edges: a parents entry `{ id, rel }` says how a change refers to the one it
// depends on, with every kind the analysis found, and the viewer shows the strongest.
// Serial for the same reason as graphs.test.ts.
test.describe.configure({ mode: 'serial' })

const REL_YAML = `meta:
  title: Edge kinds test
nodes:
  make:
    title: function make
    content: Makes it.
  user:
    title: function user
    content: Calls it, and names its type.
    parents:
      - { id: make, rel: [uses-type, calls] }
  spec:
    title: describe(make)
    content: Tests it.
    parents:
      - { id: make, rel: tests }
  plain:
    title: Plain
    content: Just builds on make.
    parents: [make]
`

test.describe('Edge kinds: parsing', () => {
  test('one kind or a list, kept whole and sorted strongest first', () => {
    const g = parseGraph(REL_YAML)
    expect(g.nodes.user.parents).toEqual(['make'])
    expect(g.nodes.user.parentRels).toEqual({ make: ['calls', 'uses-type'] })
    expect(g.nodes.spec.parentRels).toEqual({ make: ['tests'] })
    // Plain string entries stay untyped: no parentRels at all
    expect(g.nodes.plain.parentRels).toBeUndefined()
    expect(g.nodes.make.children.sort()).toEqual(['plain', 'spec', 'user'])
  })

  test('unknown kinds and malformed entries are dropped leniently', () => {
    const g = parseGraph(`nodes:
  a:
    title: A
  b:
    title: B
    parents:
      - { id: a, rel: [banana, calls, calls] }
  c:
    title: C
    parents:
      - { id: a, rel: supports }
  d:
    title: D
    parents:
      - { rel: calls }
      - a
`)
    // An unknown kind goes; the known one stays, once.
    expect(g.nodes.b.parentRels).toEqual({ a: ['calls'] })
    // The prose vocabulary this viewer once had is unknown now: the edge survives, untyped.
    expect(g.nodes.c.parents).toEqual(['a'])
    expect(g.nodes.c.parentRels).toBeUndefined()
    // Object without an id string: whole entry dropped
    expect(g.nodes.d.parents).toEqual(['a'])
  })
})

test.describe('Edge notes', () => {
  test('a note on a typed entry parses; one on a plain entry is dropped', () => {
    const g = parseGraph(`nodes:
  make:
    title: make
  doc:
    title: doc
    parents:
      - { id: make, rel: [names], note: in a comment }
`)
    expect(g.nodes.doc.parentRels).toEqual({ make: ['names'] })
    expect(g.nodes.doc.parentNotes).toEqual({ make: 'in a comment' })

    // A note needs a kind to annotate.
    const untyped = parseGraph(`nodes:
  a:
    title: A
  b:
    title: B
    parents:
      - { id: a, note: dangling }
`)
    expect(untyped.nodes.b.parents).toEqual(['a'])
    expect(untyped.nodes.b.parentNotes).toBeUndefined()
  })

  test('an overlong note is truncated rather than allowed to overflow the chip', () => {
    const g = parseGraph(`nodes:
  a:
    title: A
  b:
    title: B
    parents:
      - { id: a, rel: names, note: "${'word '.repeat(60)}" }
`)
    expect(g.nodes.b.parentNotes!.a.length).toBe(120)
  })
})

test.describe('Edge kinds: in the column', () => {
  test('a link is labelled with its strongest kind, and lists them all on hover', async ({ page }) => {
    await createGraph(page, REL_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    const rel = page.locator('.map-details-section', { hasText: 'Calls it, and names its type.' }).locator('.node-nav--up .node-link-rel')
    await expect(rel.locator('.node-link-rel-kind')).toHaveText('calls')
    await expect(rel).toHaveAttribute('title', 'calls, uses type')
  })

  test('"Uses" puts the verb before the link; "Used by" after it, about this node', async ({ page }) => {
    await createGraph(page, REL_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    // function user: it calls make, so the verb reads first, with user as its subject.
    const up = page.locator('.map-details-section', { hasText: 'Calls it, and names its type.' }).locator('.node-nav--up')
    await expect(up.locator('.node-nav-label')).toHaveText('Uses')
    await expect(up.locator('.node-link-wrap')).toHaveText(/^calls\s*function make$/)
    // function make: the others refer to it, so each link comes first and the verb says "it".
    const down = page.locator('.map-details-section', { hasText: 'Makes it.' }).locator('.node-nav--down')
    await expect(down.locator('.node-nav-label')).toHaveText('Used by')
    await expect(down.locator('.node-link-wrap', { hasText: 'function user' })).toHaveText(/function user\s*calls it$/)
    await expect(down.locator('.node-link-wrap', { hasText: 'describe(make)' })).toHaveText(/describe\(make\)\s*tests it$/)
  })
})

test('members linked only through their class are one entry, which opens into them', async ({ page }) => {
  await createGraph(page, `meta:
  title: Class use test
nodes:
  file: { title: store.ts, kind: group, content: "", parents: [] }
  get: { title: method Store.get, short_title: Store.get, content: Gets., parents: [], group: file }
  put: { title: method Store.put, short_title: Store.put, content: Puts., parents: [], group: file }
  helper: { title: helper, content: Helps., parents: [], group: file }
  user:
    title: function user
    content: Takes a store.
    parents:
      - { id: get, rel: [uses-type], via: Store }
      - { id: helper, rel: [calls] }
      - { id: put, rel: [uses-type], via: Store }
`)
  const up = page.locator('.map-details-section', { hasText: 'Takes a store.' }).locator('.node-nav--up')
  await expect(up.locator('.node-link')).toHaveText(['helper'])
  await expect(up.locator('.node-class-use')).toHaveText(/^uses type\s*Store\s*2 changed members$/)
  await up.getByRole('button', { name: '2 changed members' }).click()
  await expect(up.locator('.node-class-use .node-link')).toHaveText(['Store.get', 'Store.put'])
  // The other way round, the member says it is the class that is used.
  await expect(page.locator('.map-details-section', { hasText: 'Gets.' }).locator('.node-nav--down')).toContainText('uses Store as a type', { useInnerText: true })
  // The map draws one line for the class and one for helper, and a member's own when it is open.
  await expect(page.locator('.map-edge')).toHaveCount(2)
  await up.locator('.node-class-use .node-link').last().click()
  await expect(page).toHaveURL(/\/put$/)
  await expect(page.locator('.map-edge')).toHaveCount(3)
  // Only the open node's own lines fade towards the end they arrive at.
  await expect(page.locator('.map-edge--selected')).toHaveCount(1)
  await expect(page.locator('.map-edge-fade')).toHaveCount(1)
})

// The CLI opens each change with `path:lines` · +added −removed. The counts go beside the
// title, coloured like the diff, and the line itself isn't shown: the breadcrumb and the
// diff already give the path. Anything else after a code chip is left as prose.
test('a change\'s line counts are beside its title, in green and red', async ({ page }) => {
  const id = await createGraph(page, `meta:
  title: Counts test
nodes:
  make:
    title: function make
    content: "\`src/make.ts:1-9\` · +9 −7\\n\\nMakes it."
  other:
    title: function other
    content: "\`a.ts\` · and some words."
`)
  await page.goto(`/map#g/${id}`)
  const make = page.locator('.map-details-section', { hasText: 'Makes it.' })
  await expect(page.locator('.node-counts')).toHaveCount(1)
  await expect(make.locator('.node-title')).toHaveText('function make +9 −7')
  await expect(make.locator('.node-counts')).toHaveAttribute('title', 'src/make.ts:1-9')
  await expect(make.locator('.node-content')).toHaveText('Makes it.')
  await expect(make.locator('.node-counts-add')).toHaveCSS('color', 'rgb(26, 127, 55)')
  await expect(make.locator('.node-counts-del')).toHaveCSS('color', 'rgb(207, 34, 46)')
  await expect(page.locator('.node-content p', { hasText: 'and some words.' })).toHaveCount(1)
})
