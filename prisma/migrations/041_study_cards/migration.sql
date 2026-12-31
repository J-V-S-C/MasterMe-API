-- Optional source-grounded memory cards. Ratings remain self-report and never
-- write learning_evidence or change the existing objective review schedules.
ALTER TABLE public.review_schedules
  ADD COLUMN objective_id uuid REFERENCES public.learning_objectives(id) ON DELETE SET NULL,
  ADD COLUMN policy_version text NOT NULL DEFAULT 'objective-review-v1';
UPDATE public.review_schedules r SET objective_id=o.id FROM public.learning_objectives o WHERE o.concept_id=r.concept_id AND o.material_id=r.material_id;
CREATE UNIQUE INDEX review_schedules_owner_objective_key ON public.review_schedules(owner_id,objective_id,activity_type) WHERE objective_id IS NOT NULL;
CREATE TABLE public.study_cards (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  material_id uuid NOT NULL,
  unit_id uuid REFERENCES public.material_units(id) ON DELETE SET NULL,
  unit_required boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN ('DRAFT','ACTIVE','ARCHIVED','DELETED')),
  version integer NOT NULL CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,owner_id,material_id),
  FOREIGN KEY(material_id,owner_id) REFERENCES public.study_materials(id,owner_id) ON DELETE CASCADE
);
CREATE INDEX study_cards_owner_material_idx ON public.study_cards(owner_id,material_id,state);

CREATE TABLE public.study_card_versions (
  card_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  material_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  state text NOT NULL CHECK (state IN ('DRAFT','ACTIVE','ARCHIVED','DELETED')),
  type text NOT NULL CHECK (type IN ('BASIC','CLOZE')),
  prompt text NOT NULL CHECK (length(prompt) BETWEEN 1 AND 1000),
  answer text NOT NULL CHECK (length(answer) BETWEEN 1 AND 1000),
  source_excerpt text NOT NULL CHECK (length(source_excerpt) BETWEEN 1 AND 3000),
  source_offset integer NOT NULL CHECK (source_offset >= 0),
  source_version uuid,
  content_hash char(64) NOT NULL,
  generator_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(card_id,version),
  FOREIGN KEY(card_id,owner_id,material_id) REFERENCES public.study_cards(id,owner_id,material_id) ON DELETE CASCADE
);
ALTER TABLE public.study_cards ADD CONSTRAINT study_cards_current_version_fkey
  FOREIGN KEY(id,version) REFERENCES public.study_card_versions(card_id,version)
  DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX study_card_versions_material_hash_idx ON public.study_card_versions(material_id,content_hash);

CREATE TABLE public.study_card_schedules (
  card_id uuid PRIMARY KEY REFERENCES public.study_cards(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  due_at timestamptz NOT NULL,
  interval_days integer NOT NULL DEFAULT 1 CHECK(interval_days BETWEEN 1 AND 365),
  review_count integer NOT NULL DEFAULT 0 CHECK(review_count >= 0),
  status text NOT NULL CHECK(status IN ('SCHEDULED','CANCELLED')),
  policy_version text NOT NULL DEFAULT 'card-self-rating-v1',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX study_card_schedules_due_idx ON public.study_card_schedules(owner_id,status,due_at);

CREATE TABLE public.study_card_reveals (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.study_cards(id) ON DELETE CASCADE,
  card_version integer NOT NULL,
  request_id uuid NOT NULL,
  typed_answer text CHECK(typed_answer IS NULL OR length(typed_answer) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,request_id),
  FOREIGN KEY(card_id,card_version) REFERENCES public.study_card_versions(card_id,version) ON DELETE CASCADE
);
CREATE INDEX study_card_reveals_card_idx ON public.study_card_reveals(card_id,created_at);

CREATE TABLE public.study_card_reviews (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.study_cards(id) ON DELETE CASCADE,
  card_version integer NOT NULL,
  reveal_id uuid NOT NULL UNIQUE REFERENCES public.study_card_reveals(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  rating text NOT NULL CHECK(rating IN ('AGAIN','HARD','GOOD','EASY')),
  interval_days integer NOT NULL CHECK(interval_days BETWEEN 1 AND 365),
  due_at timestamptz NOT NULL,
  policy_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,request_id),
  FOREIGN KEY(card_id,card_version) REFERENCES public.study_card_versions(card_id,version) ON DELETE CASCADE
);
CREATE INDEX study_card_reviews_owner_created_idx ON public.study_card_reviews(owner_id,created_at);

CREATE TABLE public.study_card_generations (
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  input_hash char(64) NOT NULL,
  status text NOT NULL CHECK(status IN ('PENDING','DONE')),
  lease_token uuid NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  card_ids uuid[] NOT NULL DEFAULT '{}',
  material_id uuid REFERENCES public.study_materials(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,request_id)
);

ALTER TABLE public.study_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_card_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_card_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_card_reveals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_card_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_card_generations ENABLE ROW LEVEL SECURITY;
