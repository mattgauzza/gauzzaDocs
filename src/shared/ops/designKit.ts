import { detachKitItem, findKitItem, kitColorRef } from '../design/kit'
import type { AgentOp } from '../types'
import type { Draft } from './design'
import { kitSourceName, linkKitItem, nameOf } from './designLayers'
import { OpError } from './types'

export function kitOp(draft: Draft, op: AgentOp, add: (d: Draft, op: AgentOp) => unknown): unknown {
  switch (op.action) {
    case 'list': {
      const kit = draft.services.kit?.design
      return {
        colors: kit?.styles.colors ?? [],
        text: kit?.styles.text ?? [],
        components: kit?.components.map(c => ({ id: c.id, name: c.name })) ?? [],
        found: !!kit
      }
    }
    case 'link': {
      if (op.kind !== 'color' && op.kind !== 'component') throw new OpError('kit link needs kind: color or component')
      const name = kitSourceName(nameOf('name', op.name))
      const { ref, changed } = linkKitItem(draft, op.kind, name)
      if (changed) draft.changes.push({ verb: 'linked brand kit items', names: [] })
      return { ref }
    }
    case 'place': {
      const source = kitSourceName(nameOf('component', op.component))
      const component = draft.services.kit?.design.components.some(c => c.name === source)
        ? linkKitItem(draft, 'component', source).ref : findKitItem(draft.design, source, 'component')?.local
      if (!component) throw new OpError(`No brand kit component "${source}".`)
      const { ids } = add(draft, { op: 'add', type: 'instance', artboard: op.artboard, props: { component, x: op.x ?? 0, y: op.y ?? 0 } }) as { ids: string[] }
      return { id: ids[0] }
    }
    case 'detach': {
      const name = nameOf('name', op.name)
      const kind = op.kind
      if (kind !== undefined && kind !== 'color' && kind !== 'component') throw new OpError('kit detach kind must be color or component')
      const item = findKitItem(draft.design, name, kind)
      if (!item) throw new OpError(`This design has no brand kit link named ${name}.`)
      const color = draft.design.styles.colors.findIndex(c => c.name === kitColorRef(item))
      try {
        draft.design = detachKitItem({ design: draft.design, assets: draft.assets }, name, kind).design
      } catch (error) {
        throw new OpError((error as Error).message)
      }
      const detached = item.kind === 'color' ? draft.design.styles.colors[color]?.name
        : draft.design.components.find(c => c.id === item.local)?.name
      draft.changes.push({ verb: 'detached a brand kit item', names: [] })
      return { name: detached }
    }
    default:
      throw new OpError('kit needs action: list, link, place or detach')
  }
}
