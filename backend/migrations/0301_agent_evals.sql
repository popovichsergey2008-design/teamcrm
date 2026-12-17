-- #5309, п. 7: наборы проверок для промптов — перед «Включить для всех» видно, что ничего не сломали.
CREATE TABLE IF NOT EXISTS agent_evals (
    id          BIGSERIAL PRIMARY KEY,
    key         VARCHAR(80)  NOT NULL,
    name        VARCHAR(200) NOT NULL,
    cases       JSONB        NOT NULL,
    created_by  VARCHAR(200),
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_eval_runs (
    id          BIGSERIAL PRIMARY KEY,
    eval_id     BIGINT       NOT NULL REFERENCES agent_evals(id) ON DELETE CASCADE,
    label       VARCHAR(120) NOT NULL,
    passed      INT          NOT NULL,
    total       INT          NOT NULL,
    results     JSONB        NOT NULL,
    created_by  VARCHAR(200),
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_eval_runs_eval ON agent_eval_runs (eval_id, created_at DESC);
