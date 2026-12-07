import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inRanges, locationHost, pagesIn, parsePages, windowsCaps, windowsProblem } from '../src/shared/printing'

test('page ranges read like a print dialog: all, lists, open ends, merged', () => {
  assert.deepEqual(parsePages('', 4), [{ from: 0, to: 3 }])
  assert.deepEqual(parsePages('2', 4), [{ from: 1, to: 1 }])
  assert.deepEqual(parsePages('1-2, 4', 4), [{ from: 0, to: 1 }, { from: 3, to: 3 }])
  assert.deepEqual(parsePages('3-', 5), [{ from: 2, to: 4 }])
  assert.deepEqual(parsePages('-2', 5), [{ from: 0, to: 1 }])
  assert.deepEqual(parsePages('3-1', 5), [{ from: 0, to: 2 }], 'a backwards range still prints')
  assert.deepEqual(parsePages('1-3, 2-4, 5', 6), [{ from: 0, to: 4 }])
  assert.equal(pagesIn(parsePages('1-2, 4', 4)), 3)
  assert.ok(inRanges(parsePages('1-2, 4', 4), 3))
  assert.ok(!inRanges(parsePages('1-2, 4', 4), 2))
})

test('page ranges that cannot print say why', () => {
  assert.throws(() => parsePages('abc', 3), /Can't read "abc"/)
  assert.throws(() => parsePages('2-9', 3), /only 3 pages/)
  assert.throws(() => parsePages('2', 1), /only 1 page\./)
  assert.throws(() => parsePages('0', 3), /start at 1/)
})

test('a printer Windows reports offline, jammed or out of paper has a reason; a ready one has none', () => {
  assert.equal(windowsProblem({ PrinterStatus: 3, ExtendedPrinterStatus: 2, WorkOffline: false, DetectedErrorState: 0 }), null)
  assert.equal(windowsProblem({ PrinterStatus: 7 }), 'is offline')
  assert.equal(windowsProblem({ ExtendedPrinterStatus: 7 }), 'is offline')
  assert.equal(windowsProblem({ DetectedErrorState: 9 }), 'is offline')
  assert.equal(windowsProblem({ DetectedErrorState: 4 }), 'is out of paper')
  assert.equal(windowsProblem({ DetectedErrorState: 8 }), 'has a paper jam')
  assert.match(windowsProblem({ WorkOffline: true })!, /Use printer offline/)
  assert.equal(windowsProblem({ ExtendedPrinterStatus: 8 }), 'is paused')
})

test("a network printer's location gives the address to check", () => {
  assert.deepEqual(locationHost('http://192.168.0.221:80/WebServices/Device'), { host: '192.168.0.221', port: 80 })
  assert.deepEqual(locationHost('ipp://printer.local/ipp/print'), { host: 'printer.local', port: 631 })
  assert.equal(locationHost('Front office'), null)
  assert.equal(locationHost(undefined), null)
})

test("a printer's color and two-sided printing come from what Windows lists it can do", () => {
  assert.deepEqual(windowsCaps(['Copies', 'Duplex', 'Collate']), { color: false, duplex: true })
  assert.deepEqual(windowsCaps(['Copies', 'Color']), { color: true, duplex: false })
  assert.deepEqual(windowsCaps(null), {}, 'unknown: both offered')
})
