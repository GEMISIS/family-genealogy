-- Group invites: one link for several relatives, and a record of who joined with which.
--
-- A person invite (fh.invite, 002) is for one named person and admits one registration. A group
-- invite is for nobody in particular: an administrator gives it a label ("Alder cousins"), an expiry
-- (1 to 30 days, as for every invite: nothing is permanent) and a number of places (1 to 50). Each
-- registration with it takes one place, until it expires, is revoked or is full. An account made
-- with it is tied to nobody, and when its member picks themselves in the tree the link waits for an
-- administrator (core/setup.ts): a group link can be forwarded, so picking yourself opens nothing.
--
-- Its own table rather than fh.invite with an optional person: fh.invite.person_id is NOT NULL, and
-- dropping that rule is an ALTER that no earlier migration uses on Aurora DSQL. Both tables hold
-- only the SHA-256 of a code, and the registration route looks a code up in both.
--
-- A place is taken by one conditional UPDATE (`uses < max_uses`, not revoked, not expired) in the
-- transaction that makes the account and its fh.invite_use row, so two registrations racing for the
-- last place cannot both have it; the CHECK below says the same again.

CREATE TABLE IF NOT EXISTS fh.group_invite (
  code_hash   text PRIMARY KEY,
  -- the first 16 hex digits of the hash: what the admin pages call it by
  id          text NOT NULL UNIQUE,
  label       text NOT NULL,
  max_uses    integer NOT NULL CHECK (max_uses BETWEEN 1 AND 50),
  uses        integer NOT NULL DEFAULT 0,
  created_by  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  revoked_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (uses >= 0 AND uses <= max_uses)
);

-- Who joined with which group invite, and when. One row per account (an account joins once). Not a
-- foreign key to fh.account: the row stays when an account is removed, so the admin page can still
-- say a place was taken. confirmed_at: the emailed registration code was entered (until then the
-- registration may be started again, and an abandoned one gives its place back).
CREATE TABLE IF NOT EXISTS fh.invite_use (
  account_id    text PRIMARY KEY,
  invite_id     text NOT NULL REFERENCES fh.group_invite (id),
  used_at       timestamptz NOT NULL,
  confirmed_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS invite_use_invite_idx ON fh.invite_use (invite_id);
