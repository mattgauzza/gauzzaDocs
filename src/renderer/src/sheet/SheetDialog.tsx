import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { Cell, Sheet, SheetPivot } from '../../../shared/types'
import { addr, colName, rangeStr, type Range } from '../../../shared/sheet/address'
import { label, listValues, reorder } from '../../../shared/sheet/data'
import { DEF_H, DEF_W } from './layout'
import './SheetDialog.css'

export type SheetTool = {
  kind: 'sort' | 'unique' | 'filter' | 'pivot' | 'validation' | 'borders' | 'bands' | 'sizeRow' | 'sizeCol' | 'protection'
  range: Range
  col: number
}
interface Props {
  tool: SheetTool
  sheet: Sheet
  apply: (fn: (s: Sheet) => void, values?: boolean) => boolean
  onPivot: (p: SheetPivot) => void
  onClose: () => void
}
const titles = {
  sort: 'Sort range', unique: 'Remove duplicate rows', filter: 'Filter by value', pivot: 'Create pivot table',
  validation: 'Data validation', borders: 'Cell borders', bands: 'Alternating colors', sizeRow: 'Row height',
  sizeCol: 'Column width', protection: 'Sheet protection'
}
const edges = ['top', 'bottom', 'left', 'right'] as const

export function SheetDialog({ tool, sheet, apply, onPivot, onClose }: Props) {
  const { kind, col, range: g } = tool
  const range = rangeStr(g)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  const [header, setHeader] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const initialRule = sheet.cells[addr(g.r1, g.c1)]?.validation
  const [criteria, setCriteria] = useState(initialRule?.type === 'whole' || initialRule?.type === 'decimal' ? initialRule.type : 'list')
  const [remove, setRemove] = useState(false)
  const options = useMemo(() => {
    const values = new Set<string>()
    if (kind === 'filter') for (let r = g.r1 + 1; r <= g.r2; r++) values.add(label(sheet.cells[addr(r, col)]))
    return [...values].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  }, [kind, g, col, sheet])
  const [selected, setSelected] = useState(() => new Set(sheet.filters?.[col] ?? options))
  const visible = options.filter(v => v.toLowerCase().includes(search.toLowerCase()))
  const duplicates = useMemo(() => {
    if (kind !== 'unique') return 0
    const seen = new Set<string>()
    const first = g.r1 + Number(header)
    for (let r = first; r <= g.r2; r++) {
      const row = []
      for (let c = g.c1; c <= g.c2; c++) row.push(sheet.cells[addr(r, c)]?.v ?? null)
      seen.add(JSON.stringify(row))
    }
    return g.r2 - first + 1 - seen.size
  }, [kind, sheet, g, header])
  const excel = sheet.protection?.excel
  const locked = Boolean(excel?.hashValue || excel?.password || (excel?.attributes as Record<string, unknown> | undefined)?.password)
  const [whole, setWhole] = useState(Boolean(sheet.protection?.sheet))
  const [ranges, setRanges] = useState(sheet.protection?.ranges ?? [])
  function field(title: string, name: string, initial: number | '', optional = false) {
    return <label>{title}<select name={name} defaultValue={initial}>
      {optional && <option value="">None</option>}
      {Array.from({ length: g.c2 - g.c1 + 1 }, (_, i) => {
        const c = g.c1 + i
        const caption = header && label(sheet.cells[addr(g.r1, c)])
        return <option key={c} value={c}>{caption ? colName(c) + ' · ' + caption : colName(c)}</option>
      })}
    </select></label>
  }
  const headerControl = <label className="sd-check"><input type="checkbox" checked={header} onChange={e => setHeader(e.target.checked)} />First row is a header</label>
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const get = (name: string) => String(form.get(name) ?? '')
    try {
      if (kind === 'pivot') {
        onPivot({ source: sheet.name, range, row: Number(get('row')), value: Number(get('value')),
          column: get('column') === '' ? undefined : Number(get('column')), aggregate: get('aggregate') as SheetPivot['aggregate'] })
      } else {
        const change = (s: Sheet) => {
          switch (kind) {
            case 'sort':
            case 'unique':
              reorder(s, g, Number(get('field')), kind === 'unique' ? 'unique' : get('order') === 'desc' ? 'desc' : 'asc', header)
              return
            case 'filter': {
              if (s.nativeFilters?.[col]) {
                s.nativeFilters = { ...s.nativeFilters }
                delete s.nativeFilters[col]
              }
              const filters = { ...s.filters }
              if (options.every(v => selected.has(v))) delete filters[col]
              else filters[col] = [...selected]
              s.autoFilter = range
              s.filters = filters
              return
            }
            case 'protection':
              if (locked) throw new Error('Manage this password-protected sheet in Excel.')
              s.protection = whole || ranges.length ? { ...s.protection, sheet: whole, ranges } : undefined
              return
            case 'sizeCol':
            case 'sizeRow': {
              const size = Number(get('size'))
              if (!Number.isFinite(size) || size <= 0) throw new Error('Enter a positive size in pixels.')
              if (kind === 'sizeCol') {
                s.colWidths = { ...s.colWidths }
                for (let c = g.c1; c <= g.c2; c++) s.colWidths[c] = size
              } else {
                s.rowHeights = { ...s.rowHeights }
                for (let r = g.r1; r <= g.r2; r++) s.rowHeights[r] = size
              }
              return
            }
          }
          const items = get('items').split(',').map(s => s.trim())
          if (kind === 'validation' && !remove && criteria === 'list' && (items.some(x => !x) || /["\r\n]/.test(items.join(',')) || items.join(',').length > 255))
            throw new Error('Enter comma-separated values up to 255 characters in total. Omit empty entries and quotation marks.')
          const limits = [Number(get('min')), Number(get('max'))]
          if (kind === 'validation' && !remove && criteria !== 'list' && limits[0] > limits[1]) throw new Error('Minimum must be at most the maximum.')
          const preset = get('preset')
          const line = { style: get('weight'), color: get('color') }
          const fills = [get('first'), get('second')]
          const headerColor = get('headerColor')
          for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) {
            const key = addr(r, c)
            const cell: Cell = { ...s.cells[key] }
            if (kind === 'validation') {
              if (remove) {
                if (!cell.validation) continue
                delete cell.validation
              } else {
                delete cell.checkbox
                cell.validation = {
                  type: criteria, allowBlank: true, showErrorMessage: true, errorStyle: 'stop',
                  ...(criteria === 'list' ? { formulae: ['"' + items.join(',') + '"'], error: 'Choose a value from the list.' }
                    : { operator: 'between', formulae: limits, error: 'Enter a number within the allowed range.' })
                }
              }
            } else if (kind === 'bands') {
              const offset = r - g.r1
              cell.s = { ...cell.s, bg: header && !offset ? headerColor : fills[(offset - Number(header)) % 2] }
            } else {
              const border = { ...cell.s?.border }
              const outside = { top: r === g.r1, bottom: r === g.r2, left: c === g.c1, right: c === g.c2 }
              for (const edge of edges) {
                if (preset === 'clear') delete border[edge]
                else if (preset === 'all' || preset === edge || (preset === 'outside' && outside[edge]) || (preset === 'inside' && !outside[edge])) border[edge] = line
              }
              cell.s = { ...cell.s, border }
            }
            s.cells[key] = cell
          }
        }
        if (!apply(change, kind === 'unique' || kind === 'sort')) {
          setError('The sheet rejected this change. Check the selection and its protection or validation rules.')
          return
        }
      }
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }
  function selectVisible(checked: boolean) {
    const next = new Set(selected)
    for (const value of visible) {
      if (checked) next.add(value)
      else next.delete(value)
    }
    setSelected(next)
  }
  return <dialog ref={dialog} className="sg-tool-dialog" aria-labelledby="sg-dialog-title" onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); onClose() }}>
    <form onSubmit={submit}>
      <header><h2 id="sg-dialog-title">{titles[kind]}</h2><span>{sheet.name} · {range}</span></header>
      <section>
        {(kind === 'sort' || kind === 'unique' || kind === 'bands') && headerControl}
        {kind === 'sort' && <>{field('Sort by', 'field', col)}<label>Order<select name="order"><option value="asc">Ascending</option><option value="desc">Descending</option></select></label></>}
        {kind === 'unique' && <p>{duplicates} duplicate {duplicates === 1 ? 'row' : 'rows'} will be removed. All selected columns must match.</p>}
        {kind === 'filter' && <>
          <label>Search column {colName(col)}<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
          <label className="sd-check"><input type="checkbox" checked={visible.length > 0 && visible.every(v => selected.has(v))} onChange={e => selectVisible(e.target.checked)} />Select all matching values</label>
          <div className="sd-values">{visible.map(v => <label key={v} className="sd-check"><input type="checkbox" checked={selected.has(v)} onChange={e => {
            const next = new Set(selected)
            if (e.target.checked) next.add(v)
            else next.delete(v)
            setSelected(next)
          }} />{v || '(blank)'}</label>)}{!visible.length && <p>No matching values</p>}</div>
        </>}
        {kind === 'pivot' && <>{field('Rows', 'row', g.c1)}{field('Columns', 'column', '', true)}{field('Values', 'value', g.c2)}
          <label>Summarize by<select name="aggregate">{['Sum','Count','Average','Min','Max'].map(v => <option key={v}>{v}</option>)}</select></label></>}
        {kind === 'validation' && <>
          <label>Allow<select disabled={remove} value={criteria} onChange={e => setCriteria(e.target.value)}>
            <option value="list">Dropdown list</option><option value="whole">Whole numbers</option><option value="decimal">Decimal numbers</option>
          </select></label>
          {criteria === 'list' ? <label>List values, separated by commas<textarea name="items" disabled={remove} required defaultValue={listValues(sheet.cells[addr(g.r1, g.c1)], sheet)?.join(', ')} placeholder="Planned, In progress, Done" /></label> :
            ['Minimum', 'Maximum'].map((title, i) => <label key={title}>{title}<input type="number" name={i ? 'max' : 'min'} step={criteria === 'whole' ? 1 : 'any'}
              disabled={remove} required defaultValue={typeof initialRule?.formulae[i] === 'number' ? initialRule.formulae[i] : undefined} /></label>)}
          <label className="sd-check"><input type="checkbox" checked={remove} onChange={e => setRemove(e.target.checked)} />Remove validation from selection</label></>}
        {kind === 'borders' && <><label>Apply to<select name="preset">{['all','outside','inside',...edges,'clear'].map(v => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}</select></label>
          <label>Line weight<select name="weight">{['thin','medium','thick'].map(v => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}</select></label>
          <label>Line color<input type="color" name="color" defaultValue="#60758b" /></label></>}
        {kind === 'bands' && <>{header && <label>Header fill<input type="color" name="headerColor" defaultValue="#aac8e8" /></label>}
          <label>First row fill<input type="color" name="first" defaultValue="#f0f6fc" /></label><label>Second row fill<input type="color" name="second" defaultValue="#ffffff" /></label></>}
        {(kind === 'sizeCol' || kind === 'sizeRow') && <label>Size in pixels<input name="size" type="number" min="1" required defaultValue={kind === 'sizeCol' ? sheet.colWidths?.[g.c1] ?? DEF_W : sheet.rowHeights?.[g.r1] ?? DEF_H} /></label>}
        {kind === 'protection' && <>
          <p>{locked ? 'Manage password protection for this sheet in Excel.' : 'Protect cells against accidental edits.'}</p>
          <label className="sd-check"><input type="checkbox" disabled={locked} checked={whole} onChange={e => setWhole(e.target.checked)} />Protect the whole sheet</label>
          <strong>Protected ranges</strong>
          {ranges.map(v => <div className="sd-range" key={v}><span>{v}</span><button type="button" disabled={locked} aria-label={'Remove ' + v} onClick={() => setRanges(ranges.filter(x => x !== v))}>Remove</button></div>)}
          <button type="button" disabled={locked || ranges.includes(range)} onClick={() => setRanges([...ranges, range])}>Add {range}</button></>}
        {error && <p role="alert">{error}</p>}
      </section>
      <footer><button type="button" onClick={onClose}>Cancel</button><button className="sd-primary" disabled={kind === 'protection' && locked} type="submit">{kind === 'pivot' ? 'Create pivot table' : 'Apply'}</button></footer>
    </form>
  </dialog>
}
