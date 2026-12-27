/* What the change log says of a file the site asked for from the web, or of a page it is to copy: the site's name is
   the entry's own title, and beside it stand how it went and, where the address led on to another site, which one
   answered. Text, not markup: a host is somebody else's word. */
export interface Fetched {
  /** 'fetched', the code of the fault, 'asked' (never heard of again); of a cited page 'to-copy' or 'over-allowance'. */
  outcome: string;
  via: string;
  /** The host that answered, when it is another than the one that was asked. */
  from?: string;
}

const WORDS: Record<string, string> = {
  fetched: 'The file came.', asked: 'It is not known how it went.', wrong_file_type: 'What came was not a picture or a scan.', too_large: 'The picture was too large.', not_an_image: 'The picture could not be read.', unavailable: 'The file could not be stored.',
  fetch_not_public: 'The address was not on the public internet.', fetch_unreachable: 'The site could not be reached.', fetch_timeout: 'The site did not answer in time.', fetch_too_large: 'The file was too large.', fetch_status: 'The site had no such file, or refused it.', fetch_redirects: 'The address led on too many times.',
};
const LISTED = 'listed under Sources, “Web pages without a saved copy”.';

function went(f: Fetched): string {
  if (f.from && f.outcome === 'fetched') return 'The address led on to ' + f.from + ', and the file came from there.';
  return (f.from ? 'The address led on to ' + f.from + '. ' : '') + (WORDS[f.outcome] || 'It could not be had.');
}
export function fetchWords(f: Fetched): string {
  const said = f.outcome === 'over-allowance' ? 'A page there was cited as a source, and the site did not ask for a copy of it, for this account had cited as many that day as are copied by themselves. It is ' + LISTED
    : f.outcome === 'to-copy' ? 'A page there was cited as a source' + (f.via === 'assistant' ? ' by this member’s assistant' : '') + ', and the site asks for a copy of it. A copy that could not be had is ' + LISTED
    : (f.via === 'assistant' ? 'The site asked for a file there because this member’s assistant named its address. ' : '') + went(f);
  return said + ' Only the name of the site is kept here.';
}
