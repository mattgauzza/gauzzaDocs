import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pdfLines } from '../src/core/ops/pdf'

// One page with a line in Helvetica-Bold and one in a Type 3 font whose only glyph ("a") is an 8 x 8 bitmap.
const glyph = '1000 0 0 0 1000 1000 d1\n1000 0 0 1000 0 0 cm\nBI /W 8 /H 8 /IM true /BPC 1 /D [1 0] /F /AHx ID 183C66667E666600> EI'
const page = 'BT /F2 18 Tf 50 200 Td (a) Tj ET BT /F1 18 Tf 50 150 Td (Heading) Tj ET'
const pdf = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R/F2 6 0 R>>>>>>endobj
4 0 obj<</Length ${page.length}>>stream
${page}
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold>>endobj
6 0 obj<</Type/Font/Subtype/Type3/FontBBox[0 0 1000 1000]/FontMatrix[0.001 0 0 0.001 0 0]/CharProcs<</a 7 0 R>>/Encoding<</Type/Encoding/Differences[97/a]>>/FirstChar 97/LastChar 97/Widths[1000]/Resources<<>>>>endobj
7 0 obj<</Length ${glyph.length}>>stream
${glyph}
endstream endobj
trailer<</Root 1 0 R>>
`

test('fonts are read on a page that also has a bitmap font, without the canvas package', async () => {
  const warned: unknown[] = []
  const { warn } = console
  console.warn = (...a: unknown[]) => warned.push(a[0])
  try {
    const [lines] = await pdfLines(new TextEncoder().encode(pdf))
    // pdf.js turns the bitmap into a path with the stand-in: 8 x 8 pixels onto a 1 x 1 square, rows from the top
    const { prototype } = (globalThis as any).DOMMatrix
    const { translateSelf } = prototype
    const made: number[][] = []
    prototype.translateSelf = function (x: number, y: number) {
      const m = translateSelf.call(this, x, y)
      made.push([m.a, m.b, m.c, m.d, m.e, m.f].map(n => n + 0))
      return m
    }
    await pdfLines(new TextEncoder().encode(pdf))
    prototype.translateSelf = translateSelf
    assert.deepEqual(made, [[0.125, 0, 0, -0.125, 0, 1]])
    assert.match(JSON.stringify(lines), /Heading/)
    assert.match(JSON.stringify(lines), /Helvetica-Bold/)
    assert.deepEqual(warned.filter(w => /DOMMatrix|canvas|Path2D/.test(String(w))), [])
  } finally {
    console.warn = warn
  }
})
