/**
 * The shell's one dialog slot, shared by an editor's questions and close or quit. A question that opens while another
 * is still showing answers the old one no first, so no promise waiting on it is left unsettled.
 */
export function confirmSlot<Q>(set: (q: Q | null) => void): { open(q: Q, no: () => void): void; done(): void } {
  let pending: (() => void) | null = null
  return {
    /** Shows `q`; `no` answers it if another question replaces it before it's answered. */
    open(q, no) {
      const prev = pending
      pending = no
      prev?.()
      set(q)
    },
    /** Closes the dialog once the open question is answered. */
    done() {
      pending = null
      set(null)
    }
  }
}
