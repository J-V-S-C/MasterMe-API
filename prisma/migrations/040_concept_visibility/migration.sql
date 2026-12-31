-- A preference survives replacement concept IDs without rewriting study history.
ALTER TABLE public.concepts ADD COLUMN visibility_key text;
CREATE TABLE public.concept_visibility_preferences (
  owner_id uuid NOT NULL,
  material_id uuid NOT NULL,
  visibility_key text NOT NULL,
  hidden boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, material_id, visibility_key),
  CONSTRAINT concept_visibility_material_owner_fkey
    FOREIGN KEY (material_id, owner_id)
    REFERENCES public.study_materials(id, owner_id) ON DELETE CASCADE,
  CONSTRAINT concept_visibility_key_check CHECK (length(visibility_key) BETWEEN 1 AND 12000)
);
ALTER TABLE public.concept_visibility_preferences ENABLE ROW LEVEL SECURITY;
