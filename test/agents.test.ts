import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('agent skills: install where each agent looks, update in place, remove only our files', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-agents-'))
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  try {
    const a = await import('../src/core/agentSkills')
    fs.mkdirSync(path.join(home, '.claude'))
    // Someone else's skill beside ours must survive a remove.
    fs.mkdirSync(path.join(home, '.claude', 'skills', 'other'), { recursive: true })
    fs.writeFileSync(path.join(home, '.claude', 'skills', 'other', 'SKILL.md'), 'not ours')

    const r = a.installSkills(['claude', 'codex', 'gemini'], '0.1.0')
    assert.deepEqual(r.map(x => [x.id, x.installed]), [['claude', true], ['codex', true], ['gemini', true]])
    const skill = fs.readFileSync(path.join(home, '.claude', 'skills', 'gauzzadocs', 'SKILL.md'), 'utf8')
    assert.match(skill, /^---\nname: gauzzadocs\ndescription: Use when/)
    assert.match(skill, /gdocs listen <file> --once/)
    assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'gauzzadocs', 'SKILL.md')))
    const ext = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'extensions', 'gauzzadocs', 'gemini-extension.json'), 'utf8'))
    assert.equal(ext.contextFileName, 'GEMINI.md')

    a.refreshInstalledSkills('0.2.0')
    assert.match(fs.readFileSync(path.join(home, '.claude', 'skills', 'gauzzadocs', 'SKILL.md'), 'utf8'), /gauzzaDocs 0\.2\.0/)
    assert.ok(!fs.existsSync(path.join(home, '.copilot', 'skills', 'gauzzadocs')), 'refresh never installs new ones')

    a.removeSkills('all')
    assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'gauzzadocs')))
    assert.ok(!fs.existsSync(path.join(home, '.gemini', 'extensions', 'gauzzadocs', 'GEMINI.md')))
    assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'other', 'SKILL.md'), 'utf8'), 'not ours')
  } finally {
    process.env.HOME = saved.HOME
    process.env.USERPROFILE = saved.USERPROFILE
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('agent skill: describes along paint, bristle-curve, loaded brushes and live Oil 2.0 painting', async () => {
  const { skillText } = await import('../src/core/agentSkills')
  const skill = skillText('0.5.0')
  assert.match(skill, /"type":"along","stops"/)
  assert.match(skill, /ALONG_ONLY_STROKES/)
  assert.match(skill, /bristle-curve/)
  assert.match(skill, /"load":\{"ridges"/)
  assert.match(skill, /gdocs brushes add -/)
  assert.match(skill, /oil-flat/)
  assert.match(skill, /oil-filbert-loaded/)
  assert.match(skill, /do not need to\s+stack layers/)
  // the live-painting pacing guidance is unchanged
  assert.match(skill, /Keep sending a few strokes at a time and pause briefly so the person can watch it/)
})

test('agent skill: says how to convert a file to another format and what each direction loses', async () => {
  const { skillText } = await import('../src/core/agentSkills')
  const skill = skillText('0.5.0')
  assert.match(skill, /^description: .*another format/m)
  assert.match(skill, /## Converting files/)
  assert.match(skill, /gdocs convert report\.html --to md/)
  assert.match(skill, /gdocs convert notes\.md --to docx/)
  assert.match(skill, /gdocs convert budget\.xlsx --to csv\s+# only the first sheet's values/)
  assert.match(skill, /colors, fonts, underline and alignment are lost/)
  const section = skill.slice(skill.indexOf('## Converting files'), skill.indexOf('## Presentations'))
  assert.ok(section.includes('`gdocs convert`') && !section.includes('\\`'), 'template escapes leaked into the section')
})
