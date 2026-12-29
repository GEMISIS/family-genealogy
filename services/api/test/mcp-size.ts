/**
 * What an assistant is given to read each time it connects, in characters: the server's `instructions` and the
 * `tools/list` result, tool by tool. `npx tsx services/api/test/mcp-size.ts` prints it as a table (`--json`: as JSON);
 * test/mcp-help.test.ts holds it to a budget.
 */
import { pathToFileURL } from 'node:url';
import { INSTRUCTIONS } from '../src/mcp/protocol';
import { TOOLS, describeTool } from '../src/mcp/tools';

export interface ToolSize {
  name: string;
  admin: boolean;
  /** The whole entry, with its title and annotations. */
  all: number;
  description: number;
  schema: number;
}

export const toolSizes = (): ToolSize[] =>
  TOOLS.map((t) => ({ name: t.name, admin: t.adminOnly === true, all: JSON.stringify(describeTool(t)).length, description: t.description.length, schema: JSON.stringify(t.inputSchema).length }));

/** The `result` of `tools/list` for a member's assistant, or for one that may act as an administrator. */
export const listSize = (admin = false): number => JSON.stringify({ tools: TOOLS.filter((t) => admin || !t.adminOnly).map(describeTool) }).length;

export const instructionsSize = (): { characters: number; words: number } => ({ characters: INSTRUCTIONS.length, words: INSTRUCTIONS.split(/\s+/).length });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sizes = { instructions: instructionsSize(), member: listSize(), administrator: listSize(true), tools: toolSizes() };
  if (process.argv.includes('--json')) console.log(JSON.stringify(sizes));
  else {
    console.log(`instructions  ${sizes.instructions.characters} characters, ${sizes.instructions.words} words`);
    console.log(`tools/list    ${sizes.member} characters for a member's assistant, ${sizes.administrator} for an administrator's\n`);
    console.log(`${'tool'.padEnd(26)}${'all'.padStart(8)}${'description'.padStart(13)}${'schema'.padStart(8)}`);
    for (const t of sizes.tools) console.log(`${(t.name + (t.admin ? ' *' : '')).padEnd(26)}${String(t.all).padStart(8)}${String(t.description).padStart(13)}${String(t.schema).padStart(8)}`);
    console.log('\n* listed for an administrator\'s assistant only');
  }
}
