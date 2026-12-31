export interface TaskReferenceIds {
  materialId: string | null;
  conceptId: string | null;
  unitId: string | null;
  reviewId: string | null;
  projectId: string | null;
}

export type TaskDestinationReason = 'CURRENT' | 'SOURCE_REPLACED' | 'MATERIAL_REMOVED' | 'CONCEPT_REMOVED' | 'UNIT_REMOVED' | 'REVIEW_CANCELLED' | 'REVIEW_REMOVED' | 'PROJECT_REMOVED' | 'PROCESSING_INCOMPLETE' | 'NO_REFERENCE' | 'REFERENCE_MISMATCH';
export interface TaskDestination {
  status: 'AVAILABLE' | 'HISTORICAL' | 'UNAVAILABLE';
  reason: TaskDestinationReason;
  href: string | null;
}

/** Resolves navigation without changing the task or any learning evidence. */
export function taskDestination(input: {
  activityType: string;
  references: TaskReferenceIds;
  originalReferences: TaskReferenceIds;
  materialAvailable: boolean;
  referencesConsistent: boolean;
  conceptAvailable: boolean;
  unitAvailable: boolean;
  reviewAvailable: boolean;
  reviewCancelled: boolean;
  projectAvailable: boolean;
  conceptRetired: boolean;
  processingIncomplete: boolean;
}): TaskDestination {
  const refs = input.references;
  const original = input.originalReferences;
  const sourceHref = refs.materialId && input.materialAvailable ? `/study?material=${encodeURIComponent(refs.materialId)}&source=1` : null;
  const historyHref = refs.materialId && input.materialAvailable ? `/study?material=${encodeURIComponent(refs.materialId)}&record=1${refs.conceptId ? `&concept=${encodeURIComponent(refs.conceptId)}` : ''}` : null;
  const unavailable = (reason: TaskDestinationReason, href = sourceHref): TaskDestination => ({ status: 'UNAVAILABLE', reason, href });
  if (!input.referencesConsistent) return unavailable('REFERENCE_MISMATCH');
  if (!refs.materialId) return unavailable(original.materialId ? 'MATERIAL_REMOVED' : 'NO_REFERENCE', null);
  if (!input.materialAvailable) return unavailable('MATERIAL_REMOVED', null);
  if ((original.projectId && !refs.projectId) || (refs.projectId && !input.projectAvailable)) return unavailable('PROJECT_REMOVED');
  if ((original.conceptId && !refs.conceptId) || (refs.conceptId && !input.conceptAvailable)) return unavailable('CONCEPT_REMOVED', historyHref);
  if ((original.unitId && !refs.unitId) || (refs.unitId && !input.unitAvailable)) return unavailable('UNIT_REMOVED');
  if ((original.reviewId && !refs.reviewId) || (refs.reviewId && !input.reviewAvailable)) return unavailable('REVIEW_REMOVED', historyHref);
  if (refs.reviewId && input.reviewCancelled) return unavailable('REVIEW_CANCELLED', historyHref);
  if (input.processingIncomplete && !refs.conceptId && !refs.projectId && input.activityType !== 'READ') return unavailable('PROCESSING_INCOMPLETE');
  if (input.conceptRetired && !refs.projectId) return { status: 'HISTORICAL', reason: 'SOURCE_REPLACED', href: historyHref };
  const destination = input.activityType === 'PRACTICE' ? '/practice' : '/study';
  const params = [`material=${encodeURIComponent(refs.materialId)}`];
  if (refs.projectId) params.push(`project=${encodeURIComponent(refs.projectId)}`);
  else if (refs.conceptId) params.push(`concept=${encodeURIComponent(refs.conceptId)}`);
  if (refs.unitId && !refs.projectId) params.push(`unit=${encodeURIComponent(refs.unitId)}`);
  if (refs.reviewId && input.activityType !== 'PRACTICE') params.push(`review=${encodeURIComponent(refs.reviewId)}`);
  if (input.activityType === 'READ') params.push('source=1');
  return { status: 'AVAILABLE', reason: 'CURRENT', href: `${destination}?${params.join('&')}` };
}
