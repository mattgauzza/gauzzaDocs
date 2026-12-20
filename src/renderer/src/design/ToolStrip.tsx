import { ICONS as ICON_MARKUP } from '../../../shared/design/icons'
import { TOOLS, TOOL_LABELS, type Tool } from './tools'

/** The pen tool's nib: static markup from our own generated icon file. */
export const PEN_ICON: string = ICON_MARKUP['pen-tool']

/** The old pen glyph, kept for the pencil tool. */
export const PENCIL = <path d="M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19z M14 6.5l3.5 3.5" />

/** Tools that do something now (every one in the strip). */
export const READY: Tool[] = ['select', 'hand', 'rect', 'ellipse', 'polygon', 'star', 'line', 'pen', 'pencil', 'text', 'image', 'connector', 'eyedropper', 'markup']

const ICONS: Record<Tool, React.ReactNode> = {
  select: <path d="M6 3l12 8-5.2 1.2L16 19l-2.4 1-3-6.6L7 17.5z" fill="currentColor" stroke="none" />,
  hand: <path d="M8 13V6.5a1.5 1.5 0 013 0V11m0-5.5v-1a1.5 1.5 0 013 0V11m0-5a1.5 1.5 0 013 0v8a6 6 0 01-6 6h-.5a6 6 0 01-5-2.7L4 14.5a1.4 1.4 0 012.2-1.6L8 15" />,
  rect: <rect x="4" y="6" width="16" height="12" rx="1" />,
  ellipse: <ellipse cx="12" cy="12" rx="8" ry="6" />,
  polygon: <path d="M12 4l7.5 5.5-2.9 9H7.4l-2.9-9z" />,
  star: <path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z" />,
  line: <path d="M5 19L19 5" />,
  pen: null, // drawn from PEN_ICON markup below
  pencil: PENCIL,
  text: <path d="M6 6h12M12 6v13M9 19h6" />,
  image: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="1" />
      <circle cx="9" cy="10" r="1.5" />
      <path d="M4 17l5-4 4 3 3-2 4 3" />
    </>
  ),
  connector: (
    <>
      <rect x="3" y="4" width="6" height="6" rx="1" />
      <rect x="15" y="14" width="6" height="6" rx="1" />
      <path d="M9 7h3v10h3" />
    </>
  ),
  eyedropper: <path d="M15 5l4 4M13.5 6.5l4 4-8 8L5 20l.5-4.5zM16 4l1-1a2 2 0 013 3l-1 1" />,
  markup: <path d="M4 5h16v11h-8l-4 4v-4H4z M8 12c1.5-4 3-4 3.500-1.500s1.500 2 4.500-1.500" />
}

/** The tool strip: one button per tool, the one in hand pressed. A button's tooltip is its name and key. */
export function Tools({ tool, onTool }: { tool: Tool; onTool(t: Tool): void }) {
  return (
    <div className="de-tools" role="toolbar" aria-label="Tools">
      {TOOLS.map(t => {
        const ready = READY.includes(t)
        return (
          <button
            key={t}
            className={`tb${tool === t ? ' on' : ''}${ready ? '' : ' de-tool-off'}`}
            title={TOOL_LABELS[t]}
            aria-label={TOOL_LABELS[t]}
            aria-pressed={tool === t}
            aria-disabled={!ready}
            onClick={() => ready && onTool(t)}
          >
            {t === 'pen' ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden dangerouslySetInnerHTML={{ __html: PEN_ICON }} />
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                {ICONS[t]}
              </svg>
            )}
          </button>
        )
      })}
    </div>
  )
}
