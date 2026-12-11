import { applyDocOp } from '../../shared/ops/doc'
import { OpError, type OpHandler } from '../../shared/ops/types'
import { listCharts, listDesigns, refreshCharts } from '../../shared/sheet/docChart'
import { diskCharts, refreshFromDisk } from '../docCharts'

/** Ops on a document's HTML when it is not open in the app (see src/shared/ops.md, "doc"). */
export const docOps: OpHandler = async (payload, op, ctx) => {
  if (payload.kind !== 'doc') throw new OpError('not a document')
  // Charts linked to sheets, drawn again from the sheets on disk (the open editor does this by itself as they change).
  if (op.op === 'refreshCharts') {
    const r = await refreshCharts(payload.html, diskCharts(ctx.path))
    const result = { charts: listCharts(payload.html).length, changed: r.changed, missing: r.missing }
    return { result, payload: r.changed ? { kind: 'doc', html: r.html } : undefined }
  }
  // ...and the designs linked to their files too
  if (op.op === 'refreshLinks') {
    const r = await refreshFromDisk(payload.html, ctx.path)
    const result = { charts: listCharts(payload.html).length, designs: listDesigns(payload.html).length, changed: r.changed, missing: r.missing }
    return { result, payload: r.changed ? { kind: 'doc', html: r.html } : undefined }
  }
  const r = applyDocOp(payload.html, op)
  return { result: r.result, payload: r.html === undefined ? undefined : { kind: 'doc', html: r.html } }
}
