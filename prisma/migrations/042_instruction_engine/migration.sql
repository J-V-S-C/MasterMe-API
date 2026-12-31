-- Typed instructional questions retain their original source/rubric and help use.
CREATE TABLE public.instruction_questions (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  material_id uuid NOT NULL,
  concept_id uuid NOT NULL,
  request_id uuid NOT NULL,
  input_hash char(64) NOT NULL,
  context jsonb NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('RECALL','EXPLAIN','PREDICT','COMPARE','APPLY','EDGE_CASE','PREQUESTION','FREE_RECALL','ELABORATE','TEACH_BACK','FADED_EXAMPLE','MNEMONIC','DIAGRAM')),
  difficulty text NOT NULL CHECK (difficulty IN ('FOUNDATION','INTERMEDIATE','ADVANCED')),
  prompt_version text NOT NULL DEFAULT 'instruction-v1',
  content jsonb,
  guidance_level smallint NOT NULL DEFAULT 0 CHECK (guidance_level BETWEEN 0 AND 4),
  generation_token uuid,
  generation_expires_at timestamptz,
  answer_token uuid,
  answer_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, request_id),
  UNIQUE (id, owner_id),
  FOREIGN KEY (material_id, owner_id) REFERENCES public.study_materials(id, owner_id) ON DELETE CASCADE,
  FOREIGN KEY (concept_id, material_id) REFERENCES public.concepts(id, material_id) ON DELETE CASCADE
);
CREATE INDEX instruction_questions_concept_idx ON public.instruction_questions(owner_id, concept_id, created_at DESC);

CREATE TABLE public.instruction_answer_metadata (
  evidence_id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  material_id uuid NOT NULL,
  question_id uuid NOT NULL,
  confidence smallint CHECK (confidence BETWEEN 1 AND 5),
  FOREIGN KEY (evidence_id, owner_id, material_id) REFERENCES public.learning_evidence(id, owner_id, material_id) ON DELETE CASCADE,
  FOREIGN KEY (question_id, owner_id) REFERENCES public.instruction_questions(id, owner_id) ON DELETE CASCADE
);

CREATE TABLE public.assessment_revisions (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  material_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  request_id uuid NOT NULL,
  input_hash char(64) NOT NULL,
  reason text NOT NULL,
  evaluator_version text NOT NULL DEFAULT 'instruction-reassessment-v1',
  evaluation jsonb,
  lease_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, request_id),
  FOREIGN KEY (evidence_id, owner_id, material_id) REFERENCES public.learning_evidence(id, owner_id, material_id) ON DELETE CASCADE
);
CREATE INDEX assessment_revisions_evidence_idx ON public.assessment_revisions(owner_id, evidence_id, created_at);
ALTER TABLE public.instruction_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instruction_answer_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assessment_revisions ENABLE ROW LEVEL SECURITY;
