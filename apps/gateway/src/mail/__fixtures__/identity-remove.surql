-- Removes account $identity (its key), as its teardown ends.
DELETE type::record('identity', $identity);
