import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('install a marketplace team and route handoffs through the document', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-article-team-'))
  process.env.GAUZZADOCS_HOME = home
  try {
    const plugins = await import('../src/core/plugins')
    const { setSettings } = await import('../src/core/paths')
    const { attachWorkflow } = await import('../src/core/workflows')
    const { subscribe, listSubscriptions, routeEvent, removeWorkflowSubscriptions } = await import('../src/core/subscriptions')
    setSettings({ registry: path.resolve('plugins') })
    const id = 'article-studio'
    await plugins.install(id)
    const doc = path.join(home, 'story.md')
    fs.writeFileSync(doc, 'Existing opening')
    const prior = subscribe(doc, { name: 'HeadlineEditor', agent: 'claude' })
    const opts = { provider: 'codex' as const, assignments: { Reporter: 'claude' as const }, brief: 'Test assignment' }
    assert.throws(() => attachWorkflow(doc, id, opts), /already on this document/)
    assert.deepEqual(listSubscriptions(doc), [prior])
    const next = path.join(home, 'story 2.docx')
    fs.writeFileSync(next, '')
    const { added, lead } = attachWorkflow(next, id, opts)
    assert.equal(added[0].name, lead.name)
    assert.equal(added.find(m => m.name === 'Reporter')?.agent, 'claude')
    assert.ok(added.every(m => m.workflow === id && m.brief.includes(opts.brief)))
    assert.throws(() => attachWorkflow(next, id, opts), /already attached/)
    for (const [i, name] of ['Reporter', 'HeadlineEditor', 'VisualEditor', 'ManagingEditor', 'CopyDesk', 'ManagingEditor'].entries()) {
      const event = { type: 'comment', by: 'agent' as const, author: ['ManagingEditor','Reporter','HeadlineEditor','VisualEditor','ManagingEditor','CopyDesk'][i], thread: { text: '@' + name } }
      assert.deepEqual(routeEvent(added, event), [{ id: added.find(m => m.name === name)!.id, settle: false }])
    }
    const joined = path.join(home, 'listen.md')
    fs.writeFileSync(joined, '')
    assert.throws(() => attachWorkflow(joined, id, { ...opts, assignments: { Missing: 'codex' } }), /assignment/)
    const external = attachWorkflow(joined, id, { ...opts, listening: true })
    assert.equal(external.added.length, 4)
    assert.ok(!external.added.some(m => m.name === lead.name))
    assert.deepEqual(routeEvent(external.added, { type: 'comment', by: 'user', thread: { text: 'Change the opening' } }), [])
    assert.deepEqual(routeEvent(added, { type: 'comment', by: 'user', thread: { text: 'Change the opening' } }), [{ id: added[0].id, settle: false }])
    // Stop removes this workflow's team and nothing else on the document
    const own = subscribe(next, { name: 'Helper', agent: 'claude' })
    assert.deepEqual(removeWorkflowSubscriptions(next, id).map(m => m.name).sort(), added.map(m => m.name).sort())
    assert.deepEqual(listSubscriptions(next), [own])
    assert.deepEqual(removeWorkflowSubscriptions(next, id), [])
    assert.equal(listSubscriptions(joined).length, 4)
    plugins.setEnabled(id, false)
    assert.throws(() => attachWorkflow(doc, id, opts), /enable/)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
