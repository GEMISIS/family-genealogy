-- People who use the site, and what they send in.

-- One per signed-in relative. id is the Cognito user id. An account belongs to one person in the
-- tree and a person has at most one account. The one exception is an account made directly in the
-- user pool (the console, or scripts/create-account.ts) without saying who it is: it is 'unlinked',
-- with no person, until an administrator links it, and an unlinked account sees no family data.
CREATE TABLE IF NOT EXISTS fh.account (
  id                   text PRIMARY KEY,
  -- required, except while the account is unlinked; unique among the accounts that have one
  person_id            text UNIQUE REFERENCES fh.person (id),
  email                text NOT NULL,
  -- a copy for display: the `admins` group of the user pool decides, on every request
  role                 text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  -- pending: registered with an invite, the emailed code not entered yet
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled', 'unlinked')),
  given_name           text,
  family_name          text,
  birth_surname        text,
  research_consent     boolean NOT NULL DEFAULT false,
  research_consent_at  timestamptz,
  invited_by           text,
  -- confirmed: an administrator made or confirmed the link (an invite, the user pool, the Users
  -- page). self-confirmed: the member found themselves at first sign-in; it lets them use the
  -- site, but opens no branch for research until an administrator confirms it.
  link_state           text CHECK (link_state IN ('confirmed', 'self-confirmed')),
  link_decided_at      timestamptz,
  link_decided_by      text,
  -- "Is this you?": set once the member has said yes. Until then the account gets no family data.
  identity_settled_at  timestamptz,
  -- the first-sign-in setup: confirm-identity, details, picture, life, done
  setup_state          text NOT NULL DEFAULT 'confirm-identity' CHECK (setup_state IN ('confirm-identity', 'details', 'picture', 'life', 'done')),
  -- steps the member chose to skip (a list of step names): skipped is not done
  setup_skipped        jsonb,
  -- ID tokens issued before this instant (epoch seconds) must be refreshed: a role change, a reset
  valid_after          bigint,
  mfa                  text,
  mfa_set_at           timestamptz,
  mfa_reset_at         timestamptz,
  mfa_reset_by         text,
  last_seen_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK ((person_id IS NULL) = (status = 'unlinked'))
);

CREATE INDEX ASYNC IF NOT EXISTS account_email_idx ON fh.account (email);

-- The only way in: made by an administrator for one named person, single use, always expiring.
-- Only the hash of the code is stored. id is the first 16 hex digits of the hash (what the admin
-- pages call an invite by).
CREATE TABLE IF NOT EXISTS fh.invite (
  code_hash   text PRIMARY KEY,
  id          text NOT NULL UNIQUE,
  person_id   text NOT NULL REFERENCES fh.person (id),
  label       text,
  created_by  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  used_by     text,
  revoked_at  timestamptz,
  revoked_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS invite_person_idx ON fh.invite (person_id);
CREATE INDEX ASYNC IF NOT EXISTS invite_used_by_idx ON fh.invite (used_by);

CREATE TABLE IF NOT EXISTS fh.suggestion (
  id                   text PRIMARY KEY,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  kind                 text NOT NULL,
  -- the anchor person (not a foreign key: a suggestion outlives a person's removal, without the link)
  person_id            text,
  person_name          text,
  summary              text NOT NULL,
  details              text NOT NULL DEFAULT '',
  proposed             jsonb,
  sources              jsonb NOT NULL,
  via                  text NOT NULL DEFAULT 'web',
  author_id            text NOT NULL,
  author_name          text NOT NULL DEFAULT '',
  author_email         text NOT NULL DEFAULT '',
  decided_at           timestamptz,
  decided_by           text,
  note                 text,
  patch                jsonb,
  -- a report on a task, or a re-check of an end of line
  action_id            text,
  wall_id              text,
  report               jsonb,
  attachments_removed  integer NOT NULL DEFAULT 0,
  hidden_at            timestamptz,
  hidden_by            text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS suggestion_status_idx ON fh.suggestion (status, created_at);
CREATE INDEX ASYNC IF NOT EXISTS suggestion_author_idx ON fh.suggestion (author_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS suggestion_action_idx ON fh.suggestion (action_id);
CREATE INDEX ASYNC IF NOT EXISTS suggestion_wall_idx ON fh.suggestion (wall_id);

-- An uploaded scan or photograph. The file is in the data bucket under uploads/.
CREATE TABLE IF NOT EXISTS fh.attachment (
  id               text PRIMARY KEY,
  s3_key           text NOT NULL,
  approved_s3_key  text,
  name             text NOT NULL,
  content_type     text NOT NULL,
  bytes            bigint NOT NULL,
  uploaded_by      text NOT NULL,
  status           text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'attached', 'approved', 'rejected')),
  suggestion_id    text REFERENCES fh.suggestion (id),
  position         integer NOT NULL DEFAULT 0,
  -- an upload attached to nothing is forgotten after this
  expires_at       timestamptz,
  hidden_at        timestamptz,
  hidden_by        text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS attachment_suggestion_idx ON fh.attachment (suggestion_id);

-- Every write to the tree, by anyone, imports included: the audit trail and the undo.
-- A removal for good keeps who, when and why, and leaves before/after empty.
CREATE TABLE IF NOT EXISTS fh.change_log (
  id             text PRIMARY KEY,
  at             timestamptz NOT NULL,
  account_id     text,
  -- 'account' | 'import' | 'script'
  actor          text NOT NULL DEFAULT 'account',
  table_name     text NOT NULL,
  row_id         text NOT NULL,
  action         text NOT NULL,
  before         jsonb,
  after          jsonb,
  suggestion_id  text,
  reason         text,
  -- counts and flags only, never content
  detail         jsonb,
  undone_at      timestamptz,
  undone_by      text,
  undoes         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS change_log_at_idx ON fh.change_log (at);
CREATE INDEX ASYNC IF NOT EXISTS change_log_row_idx ON fh.change_log (table_name, row_id);

-- Someone who signed in and is not in the tree (or could not find themselves): what they told us,
-- for an administrator to decide. Approving creates the person row and links the account.
CREATE TABLE IF NOT EXISTS fh.identity_request (
  id          text PRIMARY KEY,
  account_id  text NOT NULL REFERENCES fh.account (id),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  -- name, birth surname, birth date, parents' and spouse's names, how they are related: as typed
  details     jsonb NOT NULL,
  note        text,
  person_id   text,
  decided_at  timestamptz,
  decided_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS identity_request_account_idx ON fh.identity_request (account_id);

-- What a member added about themselves (their own events, homes and pictures), as one item of the
-- administrators' queue: everything a member adds while a contribution is pending joins it.
CREATE TABLE IF NOT EXISTS fh.contribution (
  id          text PRIMARY KEY,
  account_id  text NOT NULL REFERENCES fh.account (id),
  person_id   text NOT NULL REFERENCES fh.person (id),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  note        text,
  decided_at  timestamptz,
  decided_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS contribution_status_idx ON fh.contribution (status, created_at);
CREATE INDEX ASYNC IF NOT EXISTS contribution_account_idx ON fh.contribution (account_id);
