import { test, expect } from './fixtures'
import { createGraph } from './helpers'

// Widgets: ```widget fenced code blocks inside a node's markdown content. A widget without a
// <script> tag is sanitized (DOMPurify) and inlined into a Shadow DOM (`.widget-block--inline`);
// a widget with a <script> tag renders in a sandboxed, no-network iframe (`.widget-block--frame`).
// See app/src/WidgetBlock.tsx and app/src/widget.ts for the render/classification contract.

const WIDGET_YAML = `\
meta:
  title: "Widget E2E Graph"
  description: "A small graph exercising both widget render paths."
  start: [root]
nodes:
  root:
    title: Root Node
    short_title: Root
    emoji: "🧪"
    content: |
      Root node with a plain inline SVG widget.

      \`\`\`widget
      <svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#3366cc" /></svg>
      \`\`\`
    parents: []
  pwn:
    title: Onclick Node
    short_title: Onclick
    emoji: "⚠️"
    content: |
      This widget's markup carries an inline onclick handler that sanitization must strip.

      \`\`\`widget
      <div id="pwn-target" onclick="window.__pwn=1" style="width:60px;height:60px;background:#cc3333;">Click me</div>
      \`\`\`
    parents: [root]
  scripted:
    title: Scripted Node
    short_title: Scripted
    emoji: "🎛️"
    content: |
      This widget has a script and a button that mutates the page when clicked.

      \`\`\`widget
      <div>
        <p id="status">Before</p>
        <button id="go">Go</button>
        <script>
          document.getElementById('go').addEventListener('click', function () {
            document.getElementById('status').textContent = 'After';
          });
        </script>
      </div>
      \`\`\`
    parents: [root]`

test.describe('Widgets in node content', () => {
  test('inline widget renders sanitized, onclick handlers are stripped, scripted widget runs sandboxed', async ({ page }) => {
    await createGraph(page, WIDGET_YAML)

    // Widgets render in the map's reading panel.
    await expect(page.locator('.map-details-scroll')).toBeVisible()

    // Root's widget-free-of-script content renders inline, inside a Shadow DOM (Playwright
    // locators pierce shadow roots automatically).
    const rootSection = page.locator('.map-details-scroll .node-section[data-node-id="root"]')
    await expect(rootSection.locator('.widget-block--inline svg')).toBeVisible()

    // The onclick-bearing widget also takes the inline (sanitized) path — its handler must be
    // stripped, so clicking it never runs the attacker's script.
    const pwnSection = page.locator('.map-details-scroll .node-section[data-node-id="pwn"]')
    await pwnSection.locator('#pwn-target').click()
    expect(await page.evaluate(() => (window as unknown as { __pwn?: unknown }).__pwn)).toBeUndefined()

    // The scripted widget renders as a sandboxed iframe (allow-scripts only, no network) and its
    // script runs as expected inside that isolated context.
    const scriptedSection = page.locator('.map-details-scroll .node-section[data-node-id="scripted"]')
    // Scroll the section, not the iframe: the iframe is loading="lazy" and mounts behind a
    // Suspense boundary (WidgetBlock is a lazy import), so targeting it directly races its
    // own remount. The section element is stable.
    await scriptedSection.scrollIntoViewIfNeeded()
    const frame = scriptedSection.locator('iframe.widget-block--frame')
    await expect(frame).toBeVisible()
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')

    const frameContent = scriptedSection.frameLocator('.widget-block--frame')
    await expect(frameContent.locator('#status')).toHaveText('Before')
    await frameContent.locator('#go').click()
    await expect(frameContent.locator('#status')).toHaveText('After')
  })

})
