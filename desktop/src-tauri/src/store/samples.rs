//! Deliberately separate from daily metrics. No sample lookup is exposed to the WebView.
use super::*;

pub(super) fn migrate(c: &Connection) -> rusqlite::Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS research_samples(
      id TEXT PRIMARY KEY, created INTEGER NOT NULL DEFAULT(unixepoch()),
      question TEXT NOT NULL, answer TEXT NOT NULL, outcome TEXT NOT NULL, version TEXT NOT NULL);",
    )
}
const EXPIRE: &str = "DELETE FROM research_samples WHERE created <= unixepoch() - 14*86400";
impl Store {
    pub fn sample_id(&self) -> Option<String> {
        let c = self.0.lock().ok()?;
        c.query_row("SELECT lower(hex(randomblob(16))) WHERE COALESCE((SELECT v FROM prefs WHERE k='metrics'),'1')='1'",[],|row|row.get(0)).ok()
    }
    pub fn store_sample(&self, id: &str, q: &str, a: &str, status: &str) -> Result<(), String> {
        let mut c = self.0.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        tx.execute(EXPIRE, []).map_err(sql)?;
        let active: bool = tx
            .query_row(
                "SELECT COALESCE((SELECT v FROM prefs WHERE k='metrics'),'1')='1'",
                [],
                |r| r.get(0),
            )
            .map_err(sql)?;
        if !active {
            return Err("本机统计已暂停".into());
        }
        tx.execute("INSERT OR IGNORE INTO research_samples(id,question,answer,outcome,version) VALUES (?,?,?,?,?)",params![id,q,a,status,env!("CARGO_PKG_VERSION")]).map_err(sql)?;
        tx.commit().map_err(sql)
    }
    pub fn expire_samples(&self) {
        let _ = self.0.lock().unwrap().execute(EXPIRE, []);
    }
    pub fn delete_samples(&self, id: Option<&str>) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute(
                "DELETE FROM research_samples WHERE ?1 IS NULL OR id=?1",
                [id],
            )
            .map_err(sql)?;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_only_with_independent_removal_expiry_and_pause() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        let count = || {
            db.0.lock()
                .unwrap()
                .query_row("SELECT count(*) FROM research_samples", [], |r| {
                    r.get::<_, usize>(0)
                })
                .unwrap()
        };
        let id = db.sample_id().unwrap();
        assert_eq!(count(), 0);
        for key in [&id[..], "extra", "extra"] {
            db.store_sample(key, "question", "answer", "partial")
                .unwrap();
        }
        assert_eq!(count(), 2);
        assert_eq!(db.stats(1).unwrap(), json!({}));
        db.delete_samples(Some(&id)).unwrap();
        assert_eq!(count(), 1);
        db.0.lock()
            .unwrap()
            .execute(
                "UPDATE research_samples SET created=unixepoch()-14*86400",
                [],
            )
            .unwrap();
        db.prune();
        assert_eq!(count(), 0);
        db.store_sample("user", "test", "a", "grounded").unwrap();
        db.set("metrics", "0").unwrap();
        assert!(db.sample_id().is_none());
        assert!(db.store_sample("paused", "q", "a", "partial").is_err());
        db.delete_samples(None).unwrap();
        assert_eq!(count(), 0);
    }
}
