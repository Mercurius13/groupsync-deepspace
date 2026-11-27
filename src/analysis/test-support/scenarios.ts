/**
 * The "group essay" scenario used by the report and replay tests.
 *
 * Group: bob, dave, carol. Teacher: alice. Due Thu 18:00, submitted Wed 12:00.
 *
 *   Mon 10:00  bob    adds a heading, types "Climate Policy" (14), adds a
 *                     paragraph, types "Bob intro." (10)
 *   Mon 11:00  alice  (legacy row, as if from before P2) adds "[T]" (3)
 *   Tue 14:00  dave   types "Dave writes evidence." (21), then pastes 250
 *   Tue 16:00  carol  adds a bullet list, types "Carol point" (11)
 *   Wed 09:00  bob    backspaces "intro" (5 of his own)
 *   Wed 10:00  mallory (not a member) adds a paragraph "zz" (2)
 *   Wed 12:00  — submitted —
 *   Wed 13:00  alice  (teacher, view-only) tries to type: dropped, no row
 *   Wed 14:00  dave   cuts "Carol" (5 of Carol's) — after submission
 *
 * Final text blocks, in order: "Climate Policy" | "Bob ." | "[T]" |
 * "Dave writes evidence." | <250 pasted> | " point" | "zz"
 */

import { bulletList, DAY, heading, HOUR, MONDAY_10AM, paragraph, Room } from './group-sim'

export const PASTED = 'Paris Agreement context. '.repeat(10) // 250 chars
export const MEMBERS = ['bob', 'dave', 'carol'] as const
export const INSTRUCTORS = ['alice'] as const
export const SUBMITTED_AT = MONDAY_10AM + 2 * DAY + 2 * HOUR // Wed 12:00
export const DUE_AT = MONDAY_10AM + 3 * DAY + 8 * HOUR // Thu 18:00

export function groupEssay() {
  const room = new Room()
  const bob = room.join('bob', 101)
  const dave = room.join('dave', 102)
  const carol = room.join('carol', 103)
  const aliceLegacy = room.join('alice', 201)
  const aliceViewer = room.join('alice', 202, { canWrite: false })
  const mallory = room.join('mallory', 301)

  room.at(MONDAY_10AM)
  bob.addBlock(heading(''))
  bob.type(0, 'Climate Policy')
  bob.addBlock(paragraph())
  bob.type(1, 'Bob intro.')

  room.at(MONDAY_10AM + HOUR)
  aliceLegacy.addBlock(paragraph('[T]'))

  room.at(MONDAY_10AM + DAY + 4 * HOUR)
  dave.addBlock(paragraph())
  dave.type(3, 'Dave writes evidence.')
  dave.addBlock(paragraph())
  dave.paste(4, PASTED)

  room.at(MONDAY_10AM + DAY + 6 * HOUR)
  carol.addBlock(bulletList(''))
  carol.type(5, 'Carol point')

  room.at(MONDAY_10AM + 2 * DAY - HOUR)
  bob.backspace(1, 4, 9)

  room.at(MONDAY_10AM + 2 * DAY)
  mallory.addBlock(paragraph('zz'))

  room.at(SUBMITTED_AT + HOUR)
  aliceViewer.type(0, ' (teacher note)')

  room.at(SUBMITTED_AT + 2 * HOUR)
  dave.cut(5, 0, 5)

  return { room, bob, dave, carol, aliceViewer, mallory }
}

/** Text blocks after the scenario, in document order. */
export const FINAL_BLOCKS = ['Climate Policy', 'Bob .', '[T]', 'Dave writes evidence.', PASTED, ' point', 'zz']
