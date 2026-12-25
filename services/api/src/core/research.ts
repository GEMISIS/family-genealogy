/**
 * Research scope: which people suggestions may be anchored on (docs/spec.md, "Research scope and
 * consent"). The rule itself is the pure `researchScope` in core/tree.ts; this adds the consent
 * list from the table. There is no bypass for any role.
 *
 * Reads for display may use a consent list up to 30 s old. The check that guards a submission
 * always reads the list fresh, so switching consent off closes a branch immediately.
 */
import type { ProfileService } from './profile';
import type { TreeService } from './snapshot';
import type { ConsentLink, OpenBranch, ResearchScope } from './tree';
import { openBranches, researchScope } from './tree';

export const BRANCH_CLOSED_MESSAGE =
  'No one in this branch of the family has approved research yet. A relative in this branch can register, link themselves in the tree and switch on research consent on their account page.';

export interface OpenResearch {
  /** The direct lines are always open. */
  directLine: true;
  /** The linked people whose consent has opened their branch. */
  branches: OpenBranch[];
}

export interface ResearchService {
  /** Scope of one person; null when the id is not in the record. `fresh` re-reads the consent list. */
  scope(personId: string, opts?: { fresh?: boolean }): Promise<ResearchScope | null>;
  /** What is open for submissions right now. */
  open(opts?: { fresh?: boolean }): Promise<OpenResearch>;
  /** Drops the cached consent list (after a consent change in this process). */
  invalidate(): void;
}

const CACHE_MS = 30_000;

export function createResearchService(deps: { tree: TreeService; profiles: ProfileService; now: () => number }): ResearchService {
  let cached: { at: number; consents: ConsentLink[] } | null = null;

  const consents = async (fresh?: boolean): Promise<ConsentLink[]> => {
    if (cached && !fresh && deps.now() - cached.at < CACHE_MS) return cached.consents;
    const list = await deps.profiles.consents();
    cached = { at: deps.now(), consents: list };
    return list;
  };

  return {
    async scope(personId, opts) {
      const [snap, list] = await Promise.all([deps.tree.get(), consents(opts?.fresh)]);
      return researchScope(snap.index, list, personId);
    },
    async open(opts) {
      const [snap, list] = await Promise.all([deps.tree.get(), consents(opts?.fresh)]);
      return { directLine: true, branches: openBranches(snap.index, list) };
    },
    invalidate() {
      cached = null;
    },
  };
}
