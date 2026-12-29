/* Whom and which pictures the entries of the change log name by id, so that the log asks for them before it draws
   them (admin-log.ts `rowName`, which reads the same columns); and the words for the kinds of record. Pure: log-refs.test.ts. */

/* the kinds of record the log names (its `table`), in words: every one the server writes has one */
export const TABLE_WORD: Record<string, string> = {
  person: 'Person', 'person-names': 'Names of a person', 'person-profile': 'Details of a person', person_name: 'Name', parent_link: 'Parent link', partnership: 'Partnership', source: 'Source', source_file: 'File of a source', citation: 'Citation', media: 'Picture', media_person: 'Who is in a picture', story: 'Chapter', event: 'Life entry', occupation: 'Work', journey: 'Journey', organization: 'Organisation', service_record: 'Service record', place_to_visit: 'Place to visit',
  service_battle: 'Battle of a service record', battle: 'Battle', conflict: 'War', conflict_side: 'Side in a war', repository: 'Archive', association: 'Connection between people', alternate_fact: 'Differing account', enslaved_record: 'Record of an enslaved person', document: 'Research page', record_search: 'Search that found nothing',
  field: 'Part of a person’s page', 'source-file': 'File of a source (hidden or removed)', upload: 'Attached file', attachment: 'Attached file (removed)', suggestion: 'Suggestion', contribution: 'Contribution', account: 'Account', invite: 'Invite', share: 'Share link', 'web-file': 'File from the web', record: 'Record',
};

/** What of an entry is read here (admin-api.ts `Change`). */
export interface LogEntry { table: string; rowId: string; before: unknown; after: unknown; invited?: { personId: string } }

const record = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});

export function logRefs(changes: readonly LogEntry[]): { people: string[]; pictures: string[] } {
  const people = new Set<string>(), pictures = new Set<string>();
  for (const c of changes) {
    const row = record(c.after ?? c.before);
    const str = (...keys: string[]): string => { for (const k of keys) { const x = row[k]; if (typeof x === 'string' && x) return x; } return ''; };
    const who = (...ids: string[]): void => { ids.forEach((id) => { if (id) people.add(id); }); };
    const couple = (id: string): void => { const two = id.split('~'); if (two.length === 2) who(...two); };
    if (c.invited) who(c.invited.personId);
    if (c.table === 'person' || c.table === 'person-names') who(c.rowId);
    else if (c.table === 'field') who(c.rowId.slice(0, c.rowId.lastIndexOf('/')));
    else if (c.table === 'parent_link') who(...c.rowId.split('|'));
    else if (c.table === 'partnership') { if (str('person_a_id') && str('person_b_id')) who(str('person_a_id'), str('person_b_id')); else couple(c.rowId); }
    else if (c.table === 'citation') { who(str('person_id', 'personId'), str('child_id', 'childId'), str('parent_id', 'parentId')); couple(str('partnership_id', 'partnershipId')); }
    else if (c.table === 'media_person') { const ids = c.rowId.split('~'), mid = str('media_id') || ids[0] || ''; who(str('person_id') || ids[1] || ''); if (mid) pictures.add(mid); }
    else if (c.table === 'media') pictures.add(c.rowId);
    else if (c.table !== 'account') who(str('person_id', 'personId', 'person'));
  }
  return { people: [...people], pictures: [...pictures] };
}
