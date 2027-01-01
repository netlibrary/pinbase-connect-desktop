/** Sizes in bytes for files and lines, in characters for texts, times in milliseconds */
export const limits = Object.freeze({
  /** One message of the page */
  line: 1024 * 1024,
  /** One message of the user */
  text: 100_000,
  /** Attachments per message */
  files: 10,
  image: 5 * 1024 * 1024,
  textFile: 200 * 1024,
  /** All attached texts of a message together */
  textFiles: 400 * 1024,
  /** Command or input of a question */
  ask: 100_000,
  /** One piece of an answer */
  answer: 200_000,
  /** What stays of a long output, from its start and its end */
  outHead: 20_000,
  outTail: 60_000,
  /** Lines per changed file and characters per line */
  diffLines: 400,
  diffWidth: 500,
  /** Text of a file an agent has read */
  read: 8000,
  /** Entries of a chat per request */
  items: 200,
  drawing: 20 * 1024 * 1024,
  drawingThemes: 40,
  drawingVersions: 30,
  /** Files of a version whose changes are noticed */
  drawingFiles: 2000,
  /** Files for the drawings that are read at the same time, and requests that may wait for that */
  drawingReads: 4,
  drawingQueue: 500,
  /** An agent without work ends after this time */
  idle: 600_000
})
