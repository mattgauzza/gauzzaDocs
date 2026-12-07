/**
 * The red count Windows lays over the taskbar icon (setOverlayIcon), drawn here because Windows takes a picture, not a
 * number. Drawn at 32 px for sharp high-DPI taskbars; past 9 it reads "9+".
 */
export function badgePicture(count: number): string {
  const size = 32
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')!
  g.fillStyle = '#e5352b'
  g.beginPath()
  g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2)
  g.fill()
  const text = count > 9 ? '9+' : String(count)
  g.fillStyle = '#ffffff'
  g.font = `bold ${text.length > 1 ? 17 : 21}px "Segoe UI", Arial, sans-serif`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(text, size / 2, size / 2 + 1)
  return c.toDataURL('image/png')
}
