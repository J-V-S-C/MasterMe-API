export interface VisibilityConcept {
  id: string;
  name: string;
  sourceOffset: number | null;
  visibilityKey?: string | null;
}

export interface VisibilitySection {
  title: string | null;
  originalTitle: string | null;
  level: number;
  startOffset: number;
}

const normalize = (value: string): string => value.normalize('NFKC').trim().toLocaleLowerCase('en-US').replace(/\s+/g, ' ');

/**
 * Material-scoped identity independent of extraction IDs, unit IDs and shifted
 * text offsets. Original editorial titles survive outline renaming. Repeated
 * sibling headings are distinct; unknown positions use an unstructured scope.
 */
function sectionScopes(sections: VisibilitySection[]): Array<{ startOffset: number; path: Array<[string, number]> }> {
  const path: Array<{ level: number; title: string; occurrence: number }> = [];
  const occurrences = new Map<string, number>();
  const result: Array<{ startOffset: number; path: Array<[string, number]> }> = [];
  for (const section of [...sections].sort((left, right) => left.startOffset - right.startOffset || left.level - right.level)) {
    while (path.length && path[path.length - 1]!.level >= section.level) path.pop();
    const title = normalize(section.originalTitle ?? section.title ?? '');
    if (title) {
      const parent = path.map((entry) => [entry.title, entry.occurrence]);
      const siblingKey = JSON.stringify([parent, title]);
      const occurrence = (occurrences.get(siblingKey) ?? 0) + 1;
      occurrences.set(siblingKey, occurrence);
      path.push({ level: section.level, title, occurrence });
    }
    result.push({ startOffset: section.startOffset, path: path.map((entry) => [entry.title, entry.occurrence]) });
  }
  return result;
}

function keyWithinScopes(concept: Pick<VisibilityConcept, 'name' | 'sourceOffset' | 'visibilityKey'>, scopes: ReturnType<typeof sectionScopes>): string {
  if (concept.visibilityKey) return concept.visibilityKey;
  let previous = -1;
  if (concept.sourceOffset !== null) {
    let left = 0;
    let right = scopes.length - 1;
    while (left <= right) {
      const middle = Math.floor((left + right) / 2);
      if (scopes[middle]!.startOffset <= concept.sourceOffset) { previous = middle; left = middle + 1; }
      else right = middle - 1;
    }
  }
  const path = scopes[previous]?.path;
  return JSON.stringify(['concept-visibility-v1', normalize(concept.name), path?.length ? path : 'unstructured']);
}

export function conceptVisibilityKey(concept: Pick<VisibilityConcept, 'name' | 'sourceOffset' | 'visibilityKey'>, sections: VisibilitySection[]): string {
  return keyWithinScopes(concept, sectionScopes(sections));
}

export function hiddenConceptIds(concepts: VisibilityConcept[], sections: VisibilitySection[], hiddenKeys: ReadonlySet<string>): string[] {
  const scopes = sectionScopes(sections);
  return concepts.filter((concept) => hiddenKeys.has(keyWithinScopes(concept, scopes))).map((concept) => concept.id);
}
