// The .gdesign format: layered vector images. This is the full format, including fields later releases use,
// so files never need converting.
import type { PaintStroke } from './paint'

export type Paint =
  // #rrggbb or #rrggbbaa. `unknown` is a paint of a type a newer release wrote, as written: this is how it draws, and
  // saving writes `unknown` in its place. Reading sets it; a new paint never has it.
  | { type: 'color'; color: string; unknown?: object }
  | { type: 'linear' | 'radial'; stops: { offset: number; color: string }[]; angle?: number }
  // color that changes along a stroke, from its start (offset 0) to its end (offset 1); only strokes take it
  | { type: 'along'; stops: { offset: number; color: string }[] }
  | { type: 'style'; ref: string } // a named color in styles, or kit/<name> (release 2)
export type BlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'color-dodge' | 'color-burn'
  | 'hard-light' | 'soft-light' | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity'
export interface FontRef { family: string; weight: number; style: 'normal' | 'italic'; postscript?: string; asset?: string }
export interface TextRun { text: string; font: FontRef; size: number; color?: Paint; letterSpacing?: number; lineHeight?: number; underline?: boolean; strike?: boolean; caps?: boolean }
/** A shadow: `inner` draws it inside the layer, over it; `spread` (px) grows it, or shrinks it when negative (R17). */
export interface Shadow { x: number; y: number; blur: number; color: string; inner?: boolean; spread?: number }
export type Ease = 'linear' | 'in' | 'out' | 'in-out' | 'step'
export type TrackProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'fill'
export interface Keyframe { at: number; value: number | string; ease?: Ease }
export interface Track { prop: TrackProp; keys: Keyframe[] }
export type LayerEffect = 'fade' | 'rise' | 'drop' | 'slide-left' | 'slide-right' | 'pop'
export interface TextEffect {
  by: 'word' | 'letter' | 'line'; effect: 'typewriter' | 'fade' | 'rise' | 'pop' | 'word-swap'
  stagger?: number; length?: number; hold?: number
}
/** A paint layer's pass: strokes painted together (a block-in, the details), shown or hidden as one. */
export interface PaintPass { id: string; name: string; visible?: boolean; strokes: PaintStroke[] }
export interface Timing {
  start?: number; end?: number; in?: string; out?: string; inLength?: number; outLength?: number
  tracks?: Track[]; text?: TextEffect
}
interface Base {
  id: string; name: string; visible: boolean; locked: boolean; opacity: number; blend: BlendMode
  x: number; y: number; width: number; height: number; rotation: number; scaleX: number; scaleY: number
  fill?: Paint | null; stroke?: Paint | null; strokeWidth?: number; dash?: number[]; radius?: number
  /** a rect's corners when they differ: top left, top right, bottom right, bottom left; wins over radius (R16) */
  radii?: [number, number, number, number]
  /** where a rect's, ellipse's or path's border sits on its outline; left out is center (R18) */
  strokeAlign?: 'center' | 'inside' | 'outside'
  /** line caps and joins on any stroke; left out are SVG's defaults, butt and miter (R20) */
  cap?: 'butt' | 'round' | 'square'
  join?: 'miter' | 'round' | 'bevel'
  shadow?: Shadow; blur?: number; timing?: Timing
  /**
   * Several shadows, or one that's inner or spread, in paint order (the first drawn lowest), at most 8; never beside
   * `shadow`, which holds one plain drop shadow as 1a wrote it (R17). Read both through shadowsOf (effects.ts).
   */
  shadows?: Shadow[]
}
/** A polygon's or star's maker: `count` sides or points, and a star's inner radius over its outer (R22). `d` is made from it. */
export interface ShapeSpec { kind: 'polygon' | 'star'; count: number; ratio?: number }
/** The path a text layer runs along (R28): path data in the layer box's coordinates, and where left text starts on it. */
export interface TextOnPath { d: string; offset?: number }
/** Where an arrowhead sits on a line or path: its start, its end, both or neither (R21). */
export type Arrow = 'none' | 'start' | 'end' | 'both'
export interface BrushDef {
  id: string; name: string; kind: 'taper' | 'calligraphic' | 'art' | 'pattern' | 'bristle' | 'bristle-curve' | 'soft-edge'
  taper?: { start: number; end: number; min: number }
  nib?: { angle: number; roundness: number }
  /**
   * Pattern brushes pick from `variants` too. `variants` are more shapes of the same brush (at most 8). The art above is variant 0; each layer draws with the one its
   * id picks (artVariant, brush.ts), so strokes of one brush differ from each other.
   */
  art?: { d: string; width: number; height: number; variants?: { d: string; width: number; height: number }[] }
  pressure?: boolean
  /**
   * A bristle-curve brush's settings, each left out at its default: `density` marks per px of width (0.1 to 2, 0.5),
   * `length` how far marks run (0 to 1, 0.6), `coverage` how wide the solid core under them is (0 to 1, 0.6) and `edge`
   * how much the outer marks wander and end early (0 to 1, 0.3). Only a bristle-curve brush has them.
   */
  bristle?: { density?: number; length?: number; coverage?: number; edge?: number }
  /**
   * A loaded brush: bristle marks over its body in the stroke's own color, half lighter ridges and half darker grooves.
   * Each amount runs 0 to 1. Taper, calligraphic, art, pattern and bristle-curve brushes can have it.
   */
  load?: { ridges: number; grooves: number }
  /**
   * A brush of a kind a newer release wrote (`kind` is then that kind, whatever it is), kept as written: drawn as an
   * ordinary stroke, and saved without this flag. Reading sets it.
   */
  unknownKind?: true
}
export type Layer =
  | (Base & { type: 'rect' | 'ellipse' })
  | (Base & { type: 'line'; arrow?: Arrow })
  // path data in the layer box's coordinates; `shape` is what made it, while it's still just that (R22)
  | (Base & { type: 'path'; d: string; arrow?: Arrow; shape?: ShapeSpec; brush?: string; pressure?: number[] })
  | (Base & {
      type: 'text'; runs: TextRun[]; mode: 'box' | 'point'; align: 'left' | 'center' | 'right' | 'justify'
      valign: 'top' | 'middle' | 'bottom'; outlines?: boolean; glyphs?: string; missingFont?: boolean
      /**
       * Text along a path (R28): `d` in the layer box's coordinates, as a path layer keeps it, and the box is the path's.
       * Point text only, one line, along the first subpath; `offset` (px) is where left text starts.
       */
      onPath?: TextOnPath
    })
  | (Base & { type: 'image'; asset: string; fit?: 'fill' | 'contain' | 'cover' })
  /**
   * Oil paint (design/paint.ts): `asset` is the painted picture; `passes` keep every stroke that made it, in the canvas's
   * pixels, so a pass can be hidden or deleted and the picture painted again from the rest. `ground` is the toned canvas.
   */
  | (Base & { type: 'paint'; asset: string; fit?: 'fill' | 'contain' | 'cover'; ground?: string; passes?: PaintPass[] })
  // clip: the first child masks the rest. With no mode it clips to the child's geometry.
  | (Base & { type: 'group'; children: Layer[]; clip?: boolean; maskMode?: 'luminance' | 'alpha'; maskInvert?: boolean })
  | (Base & { type: 'instance'; component: string; overrides: Record<string, Override> })
  | (Base & {
      type: 'connector'; from: End; to: End; label?: string; route: 'straight' | 'orthogonal'
      points?: [number, number][]; arrow: 'end' | 'both' | 'none'
    })
  | (Base & { type: 'svg'; svg: string }) // cleaned SVG the converter couldn't map
export interface End { layer: string; side?: 'auto' | 'top' | 'right' | 'bottom' | 'left' }
/** What an instance changes on one of its component's layers. `d` is a path layer's data (a diagram node's icon, R9). */
export interface Override { text?: string; fill?: Paint; stroke?: Paint; visible?: boolean; asset?: string; d?: string }
export interface Component { id: string; name: string; root: Layer & { type: 'group' } }
export interface Styles {
  colors: { id?: string; name: string; color: string }[]
  text: { id?: string; name: string; run: Omit<TextRun, 'text'> }[]
}
export interface KitItem {
  itemId: string
  /** True if linked before the source color had an ID. False distinguishes a stable ID equal to its name. */
  byName?: boolean
  name: string
  kind: 'color' | 'component'
  /** Local component id, or the saved color style name when its usual kit/<name> is occupied. */
  local?: string
  ids?: Record<string, string>
}
export interface Diagram {
  name: string; direction: 'right' | 'down' | 'left' | 'up'; spacing: number; nodeComponent: string
  /** the component its nodes with an icon draw (Ruling 29), while it has any: a key 0.2.0 keeps as unknown */
  iconComponent?: string
  /** the group holding the diagram's layers */
  layer?: string
  nodes: { id: string; layer: string; container?: string; pinned?: boolean; icon?: string }[]
  links: { from: string; to: string; layer: string; label?: string }[]
  containers: { id: string; layer: string; in?: string }[]
}
/** A ruler guide (R25): `axis: 'x'` is a vertical line at x = `at`, in artboard coordinates. An editor aid, never drawn. */
export interface RulerGuide { axis: 'x' | 'y'; at: number }
/** Columns or rows of a layout grid: `count` of them between `margin`s, `gutter` apart, sharing what's left equally. */
export interface GridTrack { count: number; gutter: number; margin: number }
/** A layout grid (R25): square lines every `size` px, columns and rows, tinted `color` (#ff00001a when left out). */
export interface LayoutGrid { size?: number; columns?: GridTrack; rows?: GridTrack; color?: string }
export interface Artboard {
  id: string; name: string; width: number; height: number; background: Paint | null
  layers: Layer[]; animation?: { duration: number; fps: number; loop: boolean }; diagrams?: Diagram[]
  /** ruler guides, at most 1,000 (R25): keys 0.2.0 keeps as unknown; only the canvas overlay draws them */
  guides?: RulerGuide[]
  grid?: LayoutGrid
  /** A locked painting aid. Only the editor displays it. */
  reference?: { asset: string; placement: 'beside' | 'beneath'; opacity: number }
  /** The artboard of another design this one is kept the same as, both ways (ops/designLink.ts). */
  link?: BoardLink
  /** The component whose contents are this artboard's layers: its instances follow what's drawn here. */
  feeds?: string
}
/**
 * `path` from this design's folder (or the whole path), the artboard's id there and its name when last seen; `here` and
 * `there` are what this artboard and that one showed (boardHash) when they last matched.
 */
export interface BoardLink { path: string; artboard: string; name: string; here: string; there: string }
export interface Design {
  format: 1; id: string; artboards: Artboard[]; components: Component[]; styles: Styles
  kit?: { kitId: string; items: KitItem[] }
  brushes?: BrushDef[]
  thumbnailStale?: boolean
  /**
   * SVG exports draw text as outlines unless asked for live text (inserts into documents always do, and a PDF embeds
   * its fonts either way): designs made from the logo preset start with it on, and op `settings` changes it. A key
   * 0.2.0 keeps as unknown.
   */
  textAsOutlines?: boolean
  /** How many artboards each row of the canvas holds (boardRows.ts); left out, the window decides. Only the editor's view. */
  boardRows?: number[]
}
export interface DesignFile { design: Design; assets: Record<string, Uint8Array>; thumbnail?: Uint8Array }
export type TextLayer = Extract<Layer, { type: 'text' }>
export interface ElkGraph {
  id: string; layoutOptions?: Record<string, string>; x?: number; y?: number; width?: number
  height?: number; children?: ElkGraph[]
  edges?: {
    id: string; sources: string[]; targets: string[]
    /** a label's size, so the layout leaves room for it */
    labels?: { text?: string; width: number; height: number; x?: number; y?: number }[]
    sections?: { startPoint: { x: number; y: number }; endPoint: { x: number; y: number }; bendPoints?: { x: number; y: number }[] }[]
  }[]
}
