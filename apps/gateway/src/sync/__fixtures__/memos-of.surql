-- $count memos of member $author in an organisation's database, each with a body of 1990
-- characters, at version 1.
FOR $at IN 0..$count {
  CREATE type::record('memo', 'mmo_' + <string> $at) CONTENT {
    author: type::record('member', $author),
    body: string::repeat('x', 1990),
    row_version: 1,
  };
};
