import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { Cell, Sheet, SheetPivot, TableColumn } from '../../../shared/types'
import { addr, colName, parseRange, rangeStr, type Range } from '../../../shared/sheet/address'
import { label, listValues, reorder } from '../../../shared/sheet/data'
import { columnTypes, removeTable, setTable, typeError } from '../../../shared/sheet/tables'
import { DEF_H, DEF_W } from './layout'
import './SheetDialog.css'

export type SheetTool = {
  kind: 'resizeTable' | 'table' | 'saveView' | 'chips' | 'sort' | 'unique' | 'filter' | 'pivot' | 'validation' | 'borders' | 'bands' | 'sizeRow' | 'sizeCol' | 'protection'
  range: Range
  col: number
  focusColumn?: boolean
}
interface Props {
  tool: SheetTool
  sheet: Sheet
  apply: (fn: (s: Sheet) => void, values?: boolean) => boolean
  onPivot: (p: SheetPivot) => void
  onClose: () => void
}
const chipColors = ['#c6e7d2', '#cfe2ff', '#ffe5ae', '#f8cdd4', '#e3d5fe', '#bcebec']
const titles = {
  resizeTable: 'Change table range', table: 'Table settings', saveView: 'Save filter view', chips: 'Choose values',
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
    if (tool.focusColumn) node.querySelectorAll<HTMLSelectElement>('select[name=column]')[col - g.c1]?.focus()
    return () => node.close()
  }, [])
  const [header, setHeader] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const initialRule = sheet.cells[addr(g.r1, g.c1)]?.validation
  const current = sheet.cells[addr(g.r1, g.c1)]
  const table = sheet.tables?.find(t => t.range === range)
  const [itemsText, setItemsText] = useState(() => kind === 'validation' ? listValues(current, sheet)?.join(', ') ?? '' : '')
  const chipItems = [...new Set(itemsText.split(',').map(v => v.trim()).filter(Boolean))]
  const [colored, setColored] = useState(!!current?.chips)
  const [multiple, setMultiple] = useState(!!current?.chips?.multiple)
  const [criteria, setCriteria] = useState(initialRule?.type === 'whole' || initialRule?.type === 'decimal' ? initialRule.type : 'list')
  const [remove, setRemove] = useState(false)
  const options = useMemo(() => {
    const values = new Set<string>()
    if (kind === 'filter') for (let r = g.r1 + 1; r <= g.r2; r++) values.add(label(sheet.cells[addr(r, col)]))
    return [...values].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  }, [kind, g, col, sheet])
  const [selected, setSelected] = useState(() => new Set((sheet.autoFilter === range ? sheet.filters?.[col] : undefined) ?? options))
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
  const headerControl = <label className="sd-check"><input type="checkbox" disabled={!!table && (kind === 'sort' || kind === 'unique')} checked={header} onChange={e => setHeader(e.target.checked)} />First row is a header</label>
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
            case 'saveView': {
              const name = get('name').trim()
              if (!name) throw new Error('Enter a name for this view.')
              if (s.filterViews?.some(v => v.name.toLowerCase() === name.toLowerCase())) throw new Error('This view name already exists.')
              s.filterViews = [...(s.filterViews ?? []), { name, range, filters: { ...s.filters } }]
              return
            }
            case 'chips': {
              const a = addr(g.r1, g.c1)
              const picks = form.getAll('pick').map(String)
              s.cells[a] = { ...s.cells[a], v: picks.length ? picks.join(', ') : undefined, f: undefined }
              return
            }
            case 'resizeTable': {
              const ref = get('ref').trim()
              const next = parseRange(ref)
              if (!table || !/^[a-z]{1,3}[1-9]\d*:[a-z]{1,3}[1-9]\d*$/i.test(ref) || !next || next.r1 === next.r2 ||
                next.c2 > 16383 || next.r2 > 1048575) throw new Error('Enter a range with a header and at least one data row, such as A1:F30.')
              if ((next.r2 - next.r1 + 1) * (next.c2 - next.c1 + 1) > 2000000) throw new Error('Select up to two million cells.')
              const types = Array.from({ length: next.c2 - next.c1 + 1 }, (_, i) => table.types[next.c1 + i - g.c1] ?? 'Auto')
              for (let r = next.r1 + 1; r <= next.r2; r++) for (let c = next.c1; c <= next.c2; c++) {
                if (typeError(types[c - next.c1], s.cells[addr(r, c)]?.v)) throw new Error(addr(r, c) + ' does not match the column type.')
              }
              const refText = rangeStr(next)
              setTable(s, { ...table, range: refText, types }, table)
              const within = <T,>(rules?: Record<number, T>) => rules && Object.fromEntries(Object.entries(rules).filter(([c]) => +c >= next.c1 && +c <= next.c2))
              if (s.autoFilter === range) {
                s.autoFilter = refText
                s.filters = within(s.filters)
                s.nativeFilters = within(s.nativeFilters)
              }
              s.filterViews = s.filterViews?.map(v => v.range === range ? { ...v, range: refText, filters: within(v.filters)! } : v)
              return
            }
            case 'table': {
              if (remove) {
                removeTable(s, range)
                return
              }
              const types = form.getAll('column').map(String) as TableColumn[]
              for (let c = g.c1; c <= g.c2; c++) for (let r = g.r1 + 1; r <= g.r2; r++) {
                const a = addr(r, c)
                if (typeError(types[c - g.c1], s.cells[a]?.v)) throw new Error(a + ' does not match the selected type. Choose Auto to keep mixed values.')
              }
              setTable(s, { range, name: get('name').trim(), types }, table)
              if (!s.autoFilter) s.autoFilter = range
              return
            }
            case 'filter': {
              if (s.autoFilter !== range) {
                delete s.filters
                delete s.nativeFilters
              }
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
          const colors = Object.fromEntries(chipItems.map((item, i) => [item, get('color' + i)]))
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
                delete cell.chips
              } else {
                delete cell.checkbox
                if (criteria === 'list' && colored) cell.chips = { colors, multiple }
                else delete cell.chips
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
        if (!apply(change, kind === 'unique' || kind === 'sort' || kind === 'chips' || kind === 'table' || kind === 'resizeTable')) {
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
        {kind === 'resizeTable' && <>
          <label>Range for {table?.name}<input name="ref" defaultValue={range} required onFocus={e => e.target.select()} /></label>
          <p>Include the header row. Cells outside the new range keep their values.</p>
        </>}
        {kind === 'table' && <>
          <label>Table name<input name="name" required disabled={remove} defaultValue={table?.name ?? 'Table ' + ((sheet.tables?.length ?? 0) + 1)} /></label>
          <p>The first row contains headers. New rows added directly below the table inherit its column types.</p>
          {Array.from({ length: g.c2 - g.c1 + 1 }, (_, i) => <label key={i}>{colName(g.c1 + i)} · {label(sheet.cells[addr(g.r1, g.c1 + i)]) || 'Column ' + (i + 1)}
            <select name="column" aria-label={colName(g.c1 + i) + " column type"} disabled={remove} defaultValue={table?.types[i] ?? 'Auto'}>{columnTypes.map(t => <option key={t}>{t}</option>)}</select>
          </label>)}
          {table && <label className="sd-check"><input type="checkbox" checked={remove} onChange={e => setRemove(e.target.checked)} />Convert to plain range</label>}
        </>}
        {kind === 'saveView' && <><label>View name<input name="name" required placeholder="Open orders" /></label>
          <p>Saves the current column filters. Apply the view again from Data.</p></>}
        {kind === 'chips' && listValues(current, sheet)?.map(value => <label key={value} className="sd-check">
          <input type="checkbox" name="pick" value={value} defaultChecked={String(current?.v ?? '').split(',').map(v => v.trim()).includes(value)} />
          <span className="sg-chip" style={{ backgroundColor: current?.chips?.colors[value] }}>{value}</span>
        </label>)}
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
          {criteria === 'list' ? <label>List values, separated by commas<textarea name="items" disabled={remove} required value={itemsText} onChange={e => setItemsText(e.target.value)} placeholder="Planned, In progress, Done" /></label> :
            ['Minimum', 'Maximum'].map((title, i) => <label key={title}>{title}<input type="number" name={i ? 'max' : 'min'} step={criteria === 'whole' ? 1 : 'any'}
              disabled={remove} required defaultValue={typeof initialRule?.formulae[i] === 'number' ? initialRule.formulae[i] : undefined} /></label>)}
          {criteria === 'list' && !remove && <>
            <label className="sd-check"><input type="checkbox" checked={colored} onChange={e => setColored(e.target.checked)} />Colored chips</label>
            {colored && <>
              <label className="sd-check"><input type="checkbox" checked={multiple} onChange={e => setMultiple(e.target.checked)} />Allow multiple selections</label>
              {chipItems.map((item, i) => <label key={item} className="sd-check">
                <input type="color" name={'color' + i} defaultValue={current?.chips?.colors[item] ?? chipColors[i % chipColors.length]} />{item}
              </label>)}
            </>}
          </>}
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
