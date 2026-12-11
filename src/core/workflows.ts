import fs from 'node:fs'
import path from 'node:path'
import { extOf, languageOf } from '../shared/kinds'
import { installed } from './plugins'
import { AGENT_LABELS, listSubscriptions, subscribeTeam, type AgentKind } from './subscriptions'

export interface WorkflowOptions {
  provider: AgentKind
  assignments?: Record<string, AgentKind>
  listening?: boolean
  brief?: string
}

export function loadWorkflow(id: string) {
  const plugin = installed().find(p => p.id === id && p.enabled && p.workflow)
  if (!plugin) throw new Error(`Install and enable the workflow plugin "${id}" first.`)
  const names = plugin.workflow!.members
  if (!Array.isArray(names) || names.length < 2 || names.some(n => typeof n !== 'string' || !/^[A-Za-z][\w-]{0,23}$/.test(n)) ||
      new Set(names.map(n => n.toLowerCase())).size !== names.length) throw new Error(`Invalid workflow team in ${id}`)
  const members = names.map(name => {
    const file = `briefs/${name}.md`
    if (!plugin.files?.includes(file)) throw new Error(`Workflow is missing ${file}`)
    const brief = fs.readFileSync(path.join(plugin.dir, file), 'utf8').trim()
    if (!brief) throw new Error(`Empty workflow brief: ${file}`)
    return { name, brief }
  })
  return { id, name: plugin.name, languages: plugin.languages, members }
}

export function attachWorkflow(file: string, id: string, options: WorkflowOptions) {
  if (!fs.statSync(file).isFile()) throw new Error('Choose a document for this workflow')
  const workflow = loadWorkflow(id)
  const lang = extOf(file) === 'docx' ? 'html' : languageOf(file)
  if (workflow.languages?.length && !workflow.languages.includes('*') && !workflow.languages.includes(lang))
    throw new Error(`${workflow.name} supports ${workflow.languages.join(', ')} documents.`)
  const [lead] = workflow.members
  const team = options.listening ? workflow.members.slice(1) : workflow.members
  if (!Object.hasOwn(AGENT_LABELS, options.provider)) throw new Error('Choose claude, codex, gemini or copilot.')
  for (const [name, kind] of Object.entries(options.assignments || {})) {
    if (!team.some(m => m.name === name) || !Object.hasOwn(AGENT_LABELS, kind)) throw new Error(`Unknown workflow assignment: ${name}=${kind}`)
  }
  const current = listSubscriptions(file)
  if (current.some(s => s.workflow === id)) throw new Error(`${workflow.name} is already attached. Use gdocs participants or stop the workflow before starting again.`)
  if (options.listening && current.some(s => s.name.toLowerCase() === lead.name.toLowerCase()))
    throw new Error(`${lead.name} is already subscribed on this document.`)
  const added = subscribeTeam(file, team.map(member => ({
    name: member.name, agent: options.assignments?.[member.name] ?? options.provider,
    role: member.name === lead.name ? 'writer' : 'custom', workflow: id,
    brief: [member.brief, options.brief?.trim() && `Article assignment from the person:\n${options.brief.trim()}`].filter(Boolean).join('\n\n')
  })))
  return { added, lead }
}
