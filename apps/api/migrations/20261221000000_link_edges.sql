-- Free linking: a user node can take any number of `link` edges from other nodes on the
-- canvas (its context), so only reply/branch edges keep the one-parent rule.
ALTER TABLE edges DROP CONSTRAINT edges_type_check;
ALTER TABLE edges ADD CONSTRAINT edges_type_check CHECK (type IN ('reply', 'branch', 'link'));
ALTER TABLE edges DROP CONSTRAINT edges_target_id_key;
CREATE UNIQUE INDEX edges_one_parent_per_target ON edges (target_id) WHERE type <> 'link';
CREATE UNIQUE INDEX edges_one_link_per_pair ON edges (source_id, target_id) WHERE type = 'link';
CREATE INDEX edges_target_id_idx ON edges (target_id);
