// An entry in the notification bell (kept by core/activity, shown by the window).

export type ActivityKind = 'ask' | 'comment' | 'reply' | 'printed' | 'exported'

export interface Activity {
  id: string
  at: number
  kind: ActivityKind
  /** The file it happened in (opening the entry opens it). */
  file: string
  /** The comment thread, for comments, replies and questions (opening the entry shows it). */
  thread?: string
  /** Who did it: an agent's or person's name, or '' for the person themself. */
  by: string
  text: string
  /** Something someone else did that the person hasn't seen in the bell yet. Their own history is never unread. */
  unread: boolean
}
