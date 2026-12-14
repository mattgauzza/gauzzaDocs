import { useEffect, useRef, useState } from 'react'
import type { InstalledPlugin } from '../../../shared/types'
import { extOf, languageOf } from '../../../shared/kinds'
import { AGENT_COLORS } from '../../../shared/agentColors'
import { type AgentStatus, type Listener, api } from '../lib'
import { JoinChip } from './JoinChip'
import { Modal } from './Dialogs'
import { Icon } from './icons'
import type { SayHow } from './noticeKind'

const COLORS: Record<AgentStatus['agent'], string> = AGENT_COLORS as Record<AgentStatus['agent'], string>
const LABELS: Record<AgentStatus['agent'], string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', copilot: 'GitHub Copilot CLI' }
const DEFAULT_NAMES: Record<AgentStatus['agent'], string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot' }
const STATE_TEXT: Record<AgentStatus['state'], string> = { idle: 'idle', working: 'working', waiting: 'waiting for a turn', paused: 'paused', error: 'last run failed' }
const ROLE_HINT: Record<AgentStatus['role'], string> = {
  writer: 'Writes and owns the content, and acts on review comments.',
  reviewer: 'Reads what others write and leaves comments. Fixes only small things.',
  editor: 'Improves clarity and flow with small edits.',
  custom: 'Does what the brief says.'
}

/**
 * The agents subscribed to this document, as avatars in the file header. gauzzaDocs wakes them in the background when
 * someone comments, @mentions them, replies to them or (reviewers and editors) edits the doc.
 */
export function Participants({ path, say }: { path: string; say(msg: string, how?: SayHow): void }) {
  const [agents, setAgents] = useState<AgentStatus[]>([])
  const [menu, setMenu] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [log, setLog] = useState<{ name: string; text: string } | null>(null)
  const [briefFor, setBriefFor] = useState<AgentStatus | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const mine = (list: AgentStatus[]) => list.filter(a => a.path.toLowerCase() === path.toLowerCase())
    api.agentsOn(path).then(l => setAgents(mine(l)), () => {})
    return window.gd.on('agents-state', (l: AgentStatus[]) => setAgents(mine(l)))
  }, [path])
  useEffect(() => {
    if (!menu) return
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMenu(null)
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [menu])

  const act = (fn: () => Promise<unknown>) => () => (setMenu(null), fn().catch(e => say((e as Error).message, 'problem')))

  return (
    <div className="participants" ref={ref}>
      {agents.map(a => (
        <div key={a.id} className="pt-wrap">
          <button
            className={`pt-avatar ${a.state}`}
            style={{ ['--pt' as string]: COLORS[a.agent] }}
            title={`${a.name}: ${LABELS[a.agent]}, ${a.role}, ${STATE_TEXT[a.state]}${a.pausedReason ? `\n${a.pausedReason}` : ''}${a.error ? `\n${a.error}` : ''}`}
            onClick={() => setMenu(menu === a.id ? null : a.id)}
          >
            {initials(a.name, a.agent)}
            {a.state !== 'idle' && <span className={`pt-dot ${a.state}`} />}
          </button>
          {menu === a.id && (
            <div className="menu pt-menu">
              <div className="pt-head">
                <b>{a.name}</b> <span className="muted small">{LABELS[a.agent]} · {a.role}{a.access === 'full' ? ' · Full access' : ''}</span>
                <div className="muted small">{a.pausedReason || a.error || STATE_TEXT[a.state]}</div>
              </div>
              <div className="menu-sep" />
              <button className="menu-item" onClick={act(() => api.agentWake(a.id))}><span className="menu-check" /><span className="menu-label">Take a turn now</span></button>
              <button className="menu-item" onClick={act(() => api.agentUpdate(a.id, { paused: a.state !== 'paused' }))}>
                <span className="menu-check" /><span className="menu-label">{a.state === 'paused' ? 'Resume' : 'Pause'}</span>
              </button>
              <button className="menu-item" onClick={act(async () => setLog({ name: a.name, text: await api.agentLog(a.id) }))}>
                <span className="menu-check" /><span className="menu-label">View last run</span>
              </button>
              <button className="menu-item" onClick={() => (setMenu(null), setBriefFor(a))}><span className="menu-check" /><span className="menu-label">Edit brief</span></button>
              <div className="menu-sep" />
              <button className="menu-item" onClick={act(() => api.agentRemove(a.id))}><span className="menu-check" /><span className="menu-label">Remove from this document</span></button>
              {a.workflow && (
                <button className="menu-item" onClick={act(async () => {
                  const removed = await api.workflowStop(path, a.workflow!)
                  say(removed.length ? `Stopped the workflow and removed ${removed.join(', ')}.` : 'No agents from this workflow are on the document.')
                })}>
                  <span className="menu-check" /><span className="menu-label">Stop workflow ({agents.filter(x => x.workflow === a.workflow).length} agents)</span>
                </button>
              )}
            </div>
          )}
        </div>
      ))}
      <button className="pt-add" title="Add an agent to this document" onClick={() => setAdding(true)}>
        <Icon name="plus" size={16} />
        {!agents.length && <span>Add agent</span>}
      </button>

      {adding && <AddAgent path={path} taken={agents.map(a => a.name.toLowerCase())} onClose={() => setAdding(false)} say={say} />}
      {log && (
        <Modal title={`${log.name}: last run`} onClose={() => setLog(null)} wide>
          <pre className="code pt-log">{log.text}</pre>
        </Modal>
      )}
      {briefFor && <EditBrief agent={briefFor} onClose={() => setBriefFor(null)} say={say} />}
    </div>
  )
}

function AddAgent({ path, taken, onClose, say }: { path: string; taken: string[]; onClose(): void; say(m: string, how?: SayHow): void }) {
  const [workflows, setWorkflows] = useState<InstalledPlugin[]>([])
  const [workflowId, setWorkflowId] = useState('')
  const workflow = workflows.find(p => p.id === workflowId)
  useEffect(() => {
    const lang = extOf(path) === 'docx' ? 'html' : languageOf(path)
    api.pluginsInstalled().then(all => setWorkflows(all.filter(p => p.enabled && p.workflow &&
      (!p.languages?.length || p.languages.includes('*') || p.languages.includes(lang)))), () => {})
  }, [path])
  const [found, setFound] = useState<{ id: string; label: string; detected: boolean }[] | null>(null)
  const [agent, setAgent] = useState<AgentStatus['agent'] | ''>('')
  const [name, setName] = useState('')
  const [role, setRole] = useState<AgentStatus['role']>('writer')
  const [brief, setBrief] = useState('')
  const [start, setStart] = useState(true)
  const [busy, setBusy] = useState(false)
  // An agent the person already has open joins with the copied command; say so when one shows up.
  const [joined, setJoined] = useState('')
  useEffect(() => {
    let before: Set<number> | null = null
    const mine = (ls: Listener[]) => ls.filter(l => !l.virtual && (!l.path || l.path.toLowerCase() === path.toLowerCase()))
    const check = (ls: Listener[]) => {
      if (!before) before = new Set(mine(ls).map(l => l.id))
      const fresh = mine(ls).find(l => !before!.has(l.id))
      if (fresh) setJoined(fresh.agent)
    }
    api.listeners().then(check, () => {})
    return window.gd.on('listeners', check)
  }, [path])
  useEffect(() => {
    api.agentsDetect().then(list => {
      setFound(list)
      const first = list.find(a => a.detected)
      if (first) pick(first.id as AgentStatus['agent'])
    }, () => setFound([]))
  }, [])
  const pick = (id: AgentStatus['agent']) => {
    setAgent(id)
    let n = DEFAULT_NAMES[id]
    for (let i = 2; taken.includes(n.toLowerCase()); i++) n = `${DEFAULT_NAMES[id]}${i}`
    setName(n)
  }
  const add = async () => {
    if (!agent) return
    setBusy(true)
    try {
      if (workflow) await api.workflowStart(path, workflow.id, agent, brief)
      else await api.agentSubscribe(path, { agent, name, role, brief, start })
      onClose()
    } catch (e) {
      say((e as Error).message, 'problem')
      setBusy(false)
    }
  }
  const detected = found?.filter(a => a.detected) || []
  return (
    <Modal title="Add an agent to this document" onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!agent || (!workflow && !name.trim()) || busy} onClick={add}>{busy ? 'Adding...' : workflow ? 'Start workflow' : 'Add agent'}</button>
    </>}>
      <p className="pt-join small">
        {joined ? (
          <span className="pt-joined">{joined} joined and is listening.</span>
        ) : (
          <>Already have an agent open? Paste this into it: <JoinChip path={path} /></>
        )}
      </p>
      <p className="muted small">
        Or let gauzzaDocs run one in the background with its own login when there is something for it to do: a comment, an
        @mention, a reply to it or, for reviewers and editors, new edits. Its edits and comments show up live under its name.
      </p>
      {found && !detected.length && <p className="error small">No agents found on this PC. Install Claude Code, Codex, Gemini CLI or Copilot CLI first.</p>}
      <div className="form">
        <div className="pt-agents">
          {detected.map(a => (
            <button key={a.id} className={`pt-choice${agent === a.id ? ' on' : ''}`} onClick={() => pick(a.id as AgentStatus['agent'])}>
              <span className="pt-avatar" style={{ ['--pt' as string]: COLORS[a.id as AgentStatus['agent']] }}>{a.label.slice(0, 1)}</span>
              {a.label}
            </button>
          ))}
        </div>
        {workflows.length > 0 && <label>Assignment
          <select aria-label="Assignment" value={workflowId} onChange={e => setWorkflowId(e.target.value)}>
            <option value="">Single agent</option>
            {workflows.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>}
        {workflow ? <p className="muted small">Team: {workflow.workflow!.members.join(', ')}. Each uses the selected provider.</p> : <>
          <label>Name (others @mention it)<input value={name} onChange={e => setName(e.target.value.replace(/\s+/g, ''))} /></label>
          <label>Role
            <select value={role} onChange={e => setRole(e.target.value as AgentStatus['role'])}>
              <option value="writer">Writer</option>
              <option value="reviewer">Reviewer</option>
              <option value="editor">Editor</option>
              <option value="custom">Custom (brief only)</option>
            </select>
          </label>
          <p className="muted small" style={{ margin: '-6px 0 0' }}>{ROLE_HINT[role]}</p>
        </>}
        <label>Brief
          <textarea className="instructions" rows={4} value={brief} onChange={e => setBrief(e.target.value)}
            placeholder={workflow ? 'Topic, audience and what the finished article should give them.' : role === 'reviewer' ? 'e.g. Review for clarity and accuracy. Leave at most three comments per turn.' : 'e.g. Write a one page plan for moving our docs to gauzzaDocs. Use headings and a short summary at the top.'} />
        </label>
        {!workflow && <label className="row"><input type="checkbox" checked={start} onChange={e => setStart(e.target.checked)} /> Start now</label>}
        {agent === 'gemini' && <p className="muted small">Gemini CLI runs with Full access (it approves its own commands), because it has no narrow allow list.</p>}
      </div>
    </Modal>
  )
}

function EditBrief({ agent, onClose, say }: { agent: AgentStatus; onClose(): void; say(m: string, how?: SayHow): void }) {
  const [brief, setBrief] = useState(agent.brief)
  const [role, setRole] = useState(agent.role)
  return (
    <Modal title={`${agent.name}'s brief`} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" onClick={() => api.agentUpdate(agent.id, { brief, role }).then(onClose, e => say((e as Error).message, 'problem'))}>Save</button>
    </>}>
      <div className="form">
        <label>Role
          <select value={role} onChange={e => setRole(e.target.value as AgentStatus['role'])}>
            <option value="writer">Writer</option><option value="reviewer">Reviewer</option><option value="editor">Editor</option><option value="custom">Custom (brief only)</option>
          </select>
        </label>
        <label>Brief<textarea className="instructions" rows={6} value={brief} onChange={e => setBrief(e.target.value)} /></label>
      </div>
    </Modal>
  )
}

/** Two letters per agent so Claude and Codex (both "C") are told apart at a glance; a custom name uses its own letters. */
const ABBR: Record<string, string> = { claude: 'Cl', codex: 'Cx', gemini: 'Ge', copilot: 'Cp' }
function initials(name: string, agent: string) {
  const n = name.trim()
  if (!n || n.toLowerCase().startsWith(agent.toLowerCase().slice(0, 4))) return ABBR[agent] || n.slice(0, 2)
  const words = n.split(/\s+/)
  return (words.length > 1 ? words[0][0] + words[1][0] : n.slice(0, 2)).replace(/^./, c => c.toUpperCase())
}
