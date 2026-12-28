/** Asks for a passphrase at the terminal, without showing it. */

/** One line, read key by key: what is typed appears nowhere, neither on the screen nor in the history of the shell. */
function ask(question: string): Promise<string> {
  const { stdin, stderr } = process;
  return new Promise((resolve) => {
    let typed = '';
    const end = (): void => {
      stdin.off('data', read);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write('\n');
    };
    const read = (keys: string): void => {
      for (const key of keys) {
        if (key === '\r' || key === '\n') {
          end();
          resolve(typed.trim());
          return;
        }
        if (key === '\u0003' || key === '\u0004') {
          // Ctrl-C, Ctrl-D: nothing has been done yet
          end();
          process.exit(130);
        }
        if (key === '\u007f' || key === '\b') typed = Array.from(typed).slice(0, -1).join('');
        else if (key === '\u0015') typed = '';
        else if (key >= ' ') typed += key;
      }
    };
    stdin.setEncoding('utf8');
    // (listening before the question is there: what is typed at once is not lost, nor shown)
    stdin.setRawMode(true);
    stdin.on('data', read);
    stdin.resume();
    stderr.write(question);
  });
}

/** `anew`: one that is being chosen is typed twice. */
export async function askPassphrase(anew: boolean): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('This needs the passphrase of the backup. Run it in a terminal, or name a file that has it: --passphrase-file <file>.');
  const first = await ask(anew ? 'A passphrase for this backup (without it nobody can read it, you neither): ' : 'The passphrase of the backup: ');
  if (anew && (await ask('The same once more: ')) !== first) throw new Error('Those were two different passphrases.');
  return first;
}
