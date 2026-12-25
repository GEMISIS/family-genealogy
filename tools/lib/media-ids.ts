/* Picture ids are made from the branch and the file name (tools/photos.ts), so the research can give two pictures
   one id: the same file listed twice in research/_raw-photos.json (two entries for one image, with different
   captions or people), or two files whose names make the same slug. The database keeps a picture by its id; it
   used to store the later one as `<id>--2` itself (services/api/src/db/importer.ts, still there as a guard).

   Here the build does the same, in the same way, so nothing already stored moves: the first picture with an id
   keeps it, the second becomes `<id>--2`, the third `<id>--3`, in the order of the manifest. Every other id is
   left exactly as it was. A made-up id that is itself taken is passed over (`<id>--3` when `<id>--2` exists). */

/** A function that gives each id it is shown once: the id itself the first time, `<id>--<n>` after. */
export function uniqueMediaIds(): (id: string) => string {
  const seen = new Map<string, number>();
  const taken = new Set<string>();
  return (id: string): string => {
    if (!taken.has(id)) {
      taken.add(id);
      seen.set(id, 1);
      return id;
    }
    let n = seen.get(id) ?? 1;
    let made: string;
    do made = `${id}--${++n}`; while (taken.has(made));
    seen.set(id, n);
    taken.add(made);
    return made;
  };
}
