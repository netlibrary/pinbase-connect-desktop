/** What an agent has to know beyond the messages of the user. With read it cannot change anything. */
export function agentNotes({ read }) {
  return [
    'Before you work on files, read AGENTS.md or CLAUDE.md in the project folder if one exists. Its rules apply.',
    'You are in a chat window. The user sees text and steps, not a terminal. Ask questions as plain text.',
    ...(read ? [] : ['For drawings and design previews use the folder "design" in the project unless Pinbase names another place: ' +
      'latest preview in design/<topic>/current/, editable originals in <topic>/source/, alternatives in <topic>/variants/YYYY-MM-DD-name/. ' +
      'Topic without spaces. Previews as HTML, PNG or SVG that work without internet. Never overwrite or delete older versions.'])
  ].join('\n')
}
