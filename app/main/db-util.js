// Small SQLite checks shared by the index's readers and writers.

/** Whether the database has this table: older indexes lack some. */
function hasTable(db, name) {
  const sql = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?";
  return !!db.prepare(sql).get(name);
}

module.exports = { hasTable };
