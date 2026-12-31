-- Retain the intended destination when a related unit/review/project is removed.
-- Existing material deletion continues to cascade linked tasks by design.
ALTER TABLE public.study_tasks ADD COLUMN link_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.study_tasks ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision>0);
UPDATE public.study_tasks SET link_snapshot=jsonb_build_object(
  'version',1,'materialId',material_id,'conceptId',concept_id,
  'unitId',unit_id,'reviewId',review_id,'projectId',project_id
);
